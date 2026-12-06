import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUDGET_CAP_USD, costOf, createCerebrasAgent, describeCerebrasError, tokensPerSecond } from '../src/cerebras-agent.js';

function fakeSession({ failOn } = {}) {
  const calls = [];
  return {
    calls,
    lastScreenshotSize: () => null,
    async run(name, input) {
      calls.push([name, input]);
      if (name === failOn) throw new Error(`${name} broke`);
      if (name === 'list_tabs') return [{ type: 'browser_state', tabs: [{ tab_id: 'tab-1', title: 'Shop', url: 'https://shop.test/', active: true }] }];
      if (name === 'read_page') return [{ type: 'text', text: 'textbox "Search" [ref_1]' }, { type: 'browser_state', tabs: [] }];
      return [{ type: 'text', text: `did ${name}` }, { type: 'browser_state', tabs: [] }];
    },
  };
}

const USAGE = { prompt_tokens: 1000, completion_tokens: 100 };
const reply = (message, extra = {}) => ({ status: 200, body: { choices: [{ message, finish_reason: 'stop' }], usage: USAGE, time_info: { completion_time: 0.05 }, ...extra } });
const toolCall = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

function fakeFetch(responses) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body), headers: init.headers });
    const { status, body, headers = {} } = responses.shift();
    return { ok: status < 300, status, statusText: 'x', headers: new Headers(headers), json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { requests, fetchImpl };
}

function memoryBudget(start = 0) {
  let total = start;
  return { spent: async () => total, add: async (usd) => { total += usd; } };
}

const actionsOnly = (calls) => calls.filter(([name, input]) => name !== 'list_tabs' && !(name === 'read_page' && Object.keys(input).length === 0));
const newAgent = (overrides) => {
  const events = [];
  const agent = createCerebrasAgent({ apiKey: 'csk-test', model: 'gpt-oss-120b', session: fakeSession(), onEvent: (e) => events.push(e), budget: memoryBudget(), retryDelayMs: 0, rateLimitWaitMs: 0, ...overrides });
  return { agent, events };
};

test('maps tool calls to the executor, shows speed, and ends on the text answer', async () => {
  const session = fakeSession();
  const budget = memoryBudget();
  const { requests, fetchImpl } = fakeFetch([
    reply({ content: null, tool_calls: [toolCall('c1', 'type_text', { ref: 'ref_1', text: 'shoes', press_enter: true })] }),
    reply({ content: 'Shoes cost 499.' }),
  ]);
  const { agent, events } = newAgent({ session, fetchImpl, budget });

  await agent.run('find shoe prices', new AbortController().signal);

  assert.deepEqual(actionsOnly(session.calls), [
    ['left_click', { target: { type: 'ref', ref: 'ref_1' } }],
    ['type', { text: 'shoes' }],
    ['key', { text: 'Enter' }],
  ]);
  assert.deepEqual(events.at(-1), { type: 'text', text: 'Shoes cost 499.' });
  assert.ok(events.some((e) => e.type === 'progress' && e.text.includes('2,000 tok/s')));
  assert.equal(await budget.spent(), 2 * costOf(USAGE));

  const [first, second] = requests;
  assert.equal(requests[0].url, 'https://api.cerebras.ai/v1/chat/completions');
  assert.equal(first.headers.Authorization, 'Bearer csk-test');
  assert.equal(first.body.model, 'gpt-oss-120b');
  assert.match(first.body.messages[1].content, /find shoe prices[\s\S]*ref_1/);
  const toolNames = first.body.tools.map((t) => t.function.name);
  assert.ok(!toolNames.includes('screenshot'), 'text-only model gets no screenshot tool');
  const click = first.body.tools.find((t) => t.function.name === 'click').function;
  assert.deepEqual(click.parameters.required, ['ref']);
  assert.ok(!('x' in click.parameters.properties));
  const toolMessage = second.body.messages.find((m) => m.role === 'tool');
  assert.equal(toolMessage.tool_call_id, 'c1');
  assert.match(toolMessage.content, /did type[\s\S]*Current URL: https:\/\/shop\.test\/[\s\S]*Page elements now/);
});

test('halts the rest of a turn after a failure and reports it', async () => {
  const session = fakeSession({ failOn: 'left_click' });
  const { requests, fetchImpl } = fakeFetch([
    reply({ content: null, tool_calls: [toolCall('c1', 'click', { ref: 'ref_1' }), toolCall('c2', 'press_key', { keys: 'Enter' })] }),
    reply({ content: 'Could not click.' }),
  ]);
  const { agent, events } = newAgent({ session, fetchImpl });

  await agent.run('click it', new AbortController().signal);

  assert.ok(!session.calls.some(([name]) => name === 'key'), 'second call must not run');
  const tools = requests[1].body.messages.filter((m) => m.role === 'tool');
  assert.match(tools[0].content, /Error: left_click broke/);
  assert.match(tools[1].content, /Not executed/);
  assert.ok(events.some((e) => e.type === 'notice' && e.text.includes('click failed')));
});

test('refuses x/y clicks because the model cannot see the page', async () => {
  const { requests, fetchImpl } = fakeFetch([
    reply({ content: null, tool_calls: [toolCall('c1', 'click', { x: 10, y: 10 })] }),
    reply({ content: 'ok' }),
  ]);
  const { agent } = newAgent({ fetchImpl });
  await agent.run('click', new AbortController().signal);
  const tool = requests[1].body.messages.find((m) => m.role === 'tool');
  assert.match(tool.content, /Error: .*ref/);
});

test('stops before calling the API once the budget cap is reached', async () => {
  const { requests, fetchImpl } = fakeFetch([]);
  const { agent, events } = newAgent({ fetchImpl, budget: memoryBudget(BUDGET_CAP_USD - 0.01) });
  await agent.run('anything', new AbortController().signal);
  assert.equal(requests.length, 0, 'no request when a worst-case step could pass the cap');
  assert.match(events.at(-1).text, /Spending cap of \$5 reached/);
});

test('still runs when well under the cap', async () => {
  const { requests, fetchImpl } = fakeFetch([reply({ content: 'ok' })]);
  const { agent } = newAgent({ fetchImpl, budget: memoryBudget(BUDGET_CAP_USD - 1) });
  await agent.run('anything', new AbortController().signal);
  assert.equal(requests.length, 1);
});

test('sends only the latest page snapshot to keep requests cheap', async () => {
  const { requests, fetchImpl } = fakeFetch([
    reply({ content: null, tool_calls: [toolCall('c1', 'press_key', { keys: 'Tab' })] }),
    reply({ content: null, tool_calls: [toolCall('c2', 'press_key', { keys: 'Tab' })] }),
    reply({ content: 'done' }),
  ]);
  const { agent } = newAgent({ fetchImpl });
  await agent.run('tab twice', new AbortController().signal);
  const sent = requests[2].body.messages.map((m) => m.content ?? '').join('\n');
  assert.equal(sent.match(/textbox "Search"/g).length, 1);
  assert.match(sent, /older snapshot removed/);
});

test('retries a 503 once, then succeeds', async () => {
  const { requests, fetchImpl } = fakeFetch([{ status: 503, body: { message: 'busy' } }, reply({ content: 'hi' })]);
  const { agent, events } = newAgent({ fetchImpl });
  await agent.run('hello', new AbortController().signal);
  assert.equal(requests.length, 2);
  assert.deepEqual(events.at(-1), { type: 'text', text: 'hi' });
});

test('waits out a 429 rate limit, tells the user, then carries on', async () => {
  const limited = { status: 429, body: { message: 'Too many requests' }, headers: { 'retry-after': '0' } };
  const { requests, fetchImpl } = fakeFetch([limited, limited, reply({ content: 'hi' })]);
  const { agent, events } = newAgent({ fetchImpl });
  await agent.run('hello', new AbortController().signal);
  assert.equal(requests.length, 3);
  assert.equal(events.filter((e) => e.type === 'notice' && /rate limit/i.test(e.text)).length, 2);
  assert.deepEqual(events.at(-1), { type: 'text', text: 'hi' });
});

test('gives up on a 429 after the waits run out, with the API message', async () => {
  const limited = { status: 429, body: { message: 'Requests per minute limit exceeded' } };
  const { fetchImpl } = fakeFetch(Array.from({ length: 10 }, () => limited));
  const { agent } = newAgent({ fetchImpl });
  await assert.rejects(agent.run('hello', new AbortController().signal), (error) => error.status === 429 && /per minute/.test(error.message));
});

test('Stop during a rate-limit wait ends the task at once', async () => {
  const limited = { status: 429, body: { message: 'slow down' } };
  const { fetchImpl } = fakeFetch([limited, reply({ content: 'never' })]);
  const controller = new AbortController();
  const { agent } = newAgent({ fetchImpl, rateLimitWaitMs: 60000, onEvent: () => controller.abort() });
  const started = Date.now();
  await assert.rejects(agent.run('hello', controller.signal), (error) => error.name === 'AbortError');
  assert.ok(Date.now() - started < 1000);
});

test('sends the model reasoning back with its tool calls, as the Cerebras docs ask', async () => {
  const { requests, fetchImpl } = fakeFetch([
    reply({ content: null, reasoning: 'Search box is ref_1.', tool_calls: [toolCall('c1', 'press_key', { keys: 'Tab' })] }),
    reply({ content: 'done' }),
  ]);
  const { agent, events } = newAgent({ fetchImpl });
  await agent.run('tab', new AbortController().signal);
  const assistant = requests[1].body.messages.find((m) => m.role === 'assistant');
  assert.equal(assistant.reasoning, 'Search box is ref_1.');
  assert.equal(assistant.content, null);
  assert.ok(events.some((e) => e.type === 'progress' && e.text === 'Search box is ref_1.'));
});

test('describeCerebrasError and the pure helpers', () => {
  assert.match(describeCerebrasError(Object.assign(new Error('no'), { status: 401 })), /refused the key/);
  assert.match(describeCerebrasError(Object.assign(new Error('slow'), { status: 429 })), /rate limit/);
  assert.equal(describeCerebrasError(Object.assign(new Error('x'), { name: 'AbortError' })), 'Stopped.');
  assert.equal(costOf({ prompt_tokens: 1e6, completion_tokens: 1e6 }).toFixed(2), '1.10');
  assert.equal(costOf(undefined), 0);
  assert.equal(tokensPerSecond({ completion_tokens: 300 }, { completion_time: 0.1 }, 900), 3000);
  assert.equal(tokensPerSecond({ completion_tokens: 300 }, undefined, 1000), 300);
});
