import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiAgent, describeGeminiError } from '../src/gemini-agent.js';

const SHOT = { width: 1000, height: 500, scale: 1 };

function fakeSession({ failOn } = {}) {
  const calls = [];
  return {
    calls,
    lastScreenshotSize: () => SHOT,
    async run(name, input) {
      calls.push([name, input]);
      if (name === failOn) throw new Error(`${name} broke`);
      if (name === 'list_tabs') return [{ type: 'browser_state', tabs: [{ tab_id: 'tab-1', title: 'Shop', url: 'https://shop.test/', active: true }] }];
      if (name === 'screenshot') return [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'SHOT' } }];
      if (name === 'read_page') return [{ type: 'text', text: 'textbox "Search" [ref_1]' }, { type: 'browser_state', tabs: [] }];
      return [{ type: 'text', text: `did ${name}` }, { type: 'browser_state', tabs: [] }];
    },
  };
}

function fakeClient(responses) {
  const requests = [];
  return {
    requests,
    interactions: {
      create: async (params, options) => {
        requests.push({ params, options });
        return responses.shift();
      },
    },
  };
}

const call = (id, name, args) => ({ type: 'function_call', id, name, arguments: args });
const blocked = () => Object.assign(new Error('400 Request blocked due to safety violations (harmful content).'), { status: 400 });
// Leave out the agent's own bookkeeping: URL lookups, screenshots and automatic page snapshots (read_page with no options).
const actionsOnly = (calls) => calls.filter(([name, input]) => !['list_tabs', 'screenshot'].includes(name) && !(name === 'read_page' && Object.keys(input).length === 0));
const newAgent = (overrides) => createGeminiAgent({ apiKey: 'k', model: 'm', session: fakeSession(), onEvent: () => {}, ...overrides });

test('maps browser functions to the executor and chains interactions', async () => {
  const session = fakeSession();
  const client = fakeClient([
    {
      id: 'int_1',
      status: 'requires_action',
      steps: [
        { type: 'thought', summary: [{ type: 'text', text: 'Looking for the search box' }] },
        call('c1', 'read_page', { filter: 'interactive' }),
        call('c2', 'type_text', { ref: 'ref_1', text: 'shoes', press_enter: true }),
        call('c3', 'click', { x: 500, y: 500 }),
        call('c4', 'set_value', { ref: 'ref_2', value: 'Blue' }),
        call('c5', 'scroll', { direction: 'down', amount: 5 }),
        call('c6', 'press_key', { keys: 'ctrl+a' }),
        call('c7', 'screenshot', {}),
      ],
    },
    { id: 'int_2', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Shoes cost 499.' }] }] },
  ]);
  const events = [];
  const agent = createGeminiAgent({ apiKey: 'k', model: 'gemini-3.5-flash-lite', session, onEvent: (e) => events.push(e), client });

  await agent.run('Find the price of shoes', new AbortController().signal);

  assert.deepEqual(actionsOnly(session.calls), [
    ['read_page', { filter: 'interactive' }],
    ['left_click', { target: { type: 'ref', ref: 'ref_1' } }],
    ['type', { text: 'shoes' }],
    ['key', { text: 'Enter' }],
    ['left_click', { target: { type: 'coordinate', x: 500, y: 250 } }],
    ['form_input', { target: { type: 'ref', ref: 'ref_2' }, value: 'Blue' }],
    ['scroll', { target: { type: 'coordinate', x: 500, y: 250 }, scroll_direction: 'down', scroll_amount: 5 }],
    ['key', { text: 'ctrl+a' }],
  ]);

  const [first, second] = client.requests.map((r) => r.params);
  assert.equal(first.model, 'gemini-3.5-flash-lite');
  assert.ok(first.tools.every((t) => t.type === 'function'), 'plain functions only, no computer_use tool');
  assert.ok(first.tools.some((t) => t.name === 'read_page'));
  const [userInput] = first.input;
  assert.match(userInput.content[0].text, /Find the price of shoes[\s\S]*https:\/\/shop\.test\/[\s\S]*Page elements:\ntextbox "Search" \[ref_1\]/, 'first message carries the page snapshot');
  assert.deepEqual(userInput.content[1], { type: 'image', data: 'SHOT', mime_type: 'image/jpeg' });

  assert.equal(second.previous_interaction_id, 'int_1');
  assert.deepEqual(second.input.map((r) => r.call_id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']);
  assert.ok(second.input.every((r) => r.type === 'function_result' && !r.is_error));
  assert.equal(second.input[0].result[0].text, 'textbox "Search" [ref_1]\nCurrent URL: https://shop.test/');
  assert.deepEqual(second.input[6].result[1], { type: 'image', data: 'SHOT', mime_type: 'image/jpeg' }, 'screenshot results carry the image');
  assert.deepEqual(second.input[6].result.at(-1), { type: 'text', text: 'Page elements now:\ntextbox "Search" [ref_1]' }, 'an action turn ends with a fresh page snapshot');

  assert.ok(client.requests.every((r) => r.options.fetchOptions.signal instanceof AbortSignal));
  assert.equal(client.requests[0].options.retries.maxRetries, 2, 'SDK retries are bounded');
  assert.deepEqual(events.find((e) => e.type === 'progress'), { type: 'progress', text: 'Looking for the search box' });
  assert.deepEqual(events.at(-1), { type: 'text', text: 'Shoes cost 499.' });
});

test('halts the batch after a failure and reports unknown functions', async () => {
  const session = fakeSession({ failOn: 'left_click' });
  const client = fakeClient([
    {
      id: 'int_1',
      status: 'requires_action',
      steps: [call('c1', 'teleport', {}), call('c2', 'click', { ref: 'ref_1' })],
    },
    { id: 'int_2', status: 'requires_action', steps: [call('c3', 'click', { ref: 'ref_1' }), call('c4', 'type_text', { text: 'never typed' })] },
    { id: 'int_3', status: 'completed', steps: [] },
  ]);
  const agent = newAgent({ session, client });

  await agent.run('Buy it', new AbortController().signal);

  const [firstResults, secondResults] = client.requests.slice(1).map((r) => r.params.input);
  assert.equal(firstResults[0].result, 'Error: Unknown function teleport');
  assert.match(firstResults[1].result, /^Not executed: an earlier action in this turn failed\./);
  assert.equal(secondResults[0].result, 'Error: left_click broke');
  assert.match(secondResults[1].result, /^Not executed: an earlier action in this turn failed\.\n\nPage elements now:/);
  assert.ok(!session.calls.some(([name]) => name === 'type'), 'actions after a failure never run');
});

test('results of a stopped turn are delivered with the next instruction', async () => {
  const controller = new AbortController();
  const session = fakeSession();
  const client = fakeClient([
    { id: 'int_1', status: 'requires_action', steps: [call('c1', 'find', { query: 'menu' }), call('c2', 'click', { ref: 'ref_1' })] },
    { id: 'int_2', status: 'completed', steps: [] },
  ]);
  const original = session.run;
  session.run = async (name, input) => {
    if (name === 'find') controller.abort(); // user hits Stop during the turn
    return original(name, input);
  };
  const agent = newAgent({ session, client });

  await agent.run('Look around', controller.signal);
  assert.equal(client.requests.length, 1);
  await agent.run('Never mind', new AbortController().signal);

  const next = client.requests[1].params;
  assert.equal(next.previous_interaction_id, 'int_1');
  assert.deepEqual(next.input.map((s) => s.type), ['function_result', 'function_result', 'user_input']);
  assert.equal(next.input[1].result, 'Not executed: the user stopped the task.');
});

test('a hung Gemini request fails with a clear message instead of freezing', async () => {
  const client = {
    interactions: {
      create: (params, options) => new Promise((_, reject) => {
        options.fetchOptions.signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    },
  };
  await assert.rejects(newAgent({ client, requestTimeoutMs: 50 }).run('Hi', new AbortController().signal), /didn't answer within 0.05 seconds/);
});

test('random safety-filter blocks are retried, persistent ones surface', async () => {
  let attempts = 0;
  const flaky = {
    interactions: {
      create: async () => {
        attempts += 1;
        if (attempts <= 2) throw blocked();
        return { id: 'int_1', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Done.' }] }] };
      },
    },
  };
  const events = [];
  await newAgent({ client: flaky, onEvent: (e) => events.push(e) }).run('Hi', new AbortController().signal);
  assert.equal(attempts, 3);
  assert.deepEqual(events.at(-1), { type: 'text', text: 'Done.' });

  const stuck = { interactions: { create: async () => { throw blocked(); } } };
  await assert.rejects(newAgent({ client: stuck }).run('Hi', new AbortController().signal), (error) => /kept blocking/.test(describeGeminiError(error)));
});

test('describeGeminiError explains free-tier limits and bad keys', () => {
  assert.match(describeGeminiError(Object.assign(new Error('busy'), { status: 503 })), /overloaded/);
  assert.match(describeGeminiError(Object.assign(new Error('quota'), { status: 429 })), /free-tier limit/);
  assert.match(describeGeminiError(Object.assign(new Error('nope'), { status: 403 })), /refused the key/);
  assert.equal(describeGeminiError(Object.assign(new Error('x'), { name: 'AbortError' })), 'Stopped.');
});
