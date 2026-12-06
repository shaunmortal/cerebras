import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// A fake Messages API that replays scripted SSE turns and records each request.
function sse(events) {
  return events.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

function turn(id, blocks, stopReason) {
  const events = [{ type: 'message_start', message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } }];
  blocks.forEach((block, index) => {
    if (block.type === 'tool_use') {
      events.push({ type: 'content_block_start', index, content_block: { ...block, input: {} } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    } else {
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push({ type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } });
  events.push({ type: 'message_stop' });
  return sse(events);
}

async function fakeApi(turns) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ headers: req.headers, body: JSON.parse(body) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(turns[requests.length - 1]);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  return { requests, close: () => server.close() };
}

// agent.js reads ANTHROPIC_BASE_URL through the SDK, so import it after the env var is set.
const loadAgent = () => import('../src/agent.js');

test('runs browser toolset calls, halts a batch after a failure, and echoes toolset_name', async () => {
  const api = await fakeApi([
    turn('msg_1', [
      { type: 'tool_use', id: 'toolu_1', name: 'read_page', toolset_name: 'browser', input: { filter: 'interactive' } },
      { type: 'tool_use', id: 'toolu_2', name: 'left_click', toolset_name: 'browser', input: { target: { type: 'ref', ref: 'ref_1' } } },
      { type: 'tool_use', id: 'toolu_3', name: 'screenshot', toolset_name: 'browser', input: {} },
    ], 'tool_use'),
    turn('msg_2', [{ type: 'text', text: 'All done.' }], 'end_turn'),
  ]);
  try {
    const { createAgent } = await loadAgent();
    const calls = [];
    const session = {
      async run(name, input) {
        calls.push(name);
        if (name === 'left_click') throw new Error('ref_1 is stale or not found on the current page.');
        return [{ type: 'text', text: `ran ${name} ${JSON.stringify(input)}` }];
      },
    };
    const events = [];
    const agent = createAgent({ apiKey: 'sk-ant-test', model: 'claude-opus-5-5', session, onEvent: (e) => events.push(e) });

    await agent.run('Click the first link', new AbortController().signal);

    assert.deepEqual(calls, ['read_page', 'left_click'], 'actions after a failure are not executed');
    assert.equal(api.requests.length, 2);

    const first = api.requests[0];
    assert.match(first.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
    assert.match(first.headers['anthropic-beta'], /context-management-2025-06-27/);
    assert.match(first.headers['anthropic-beta'], /thinking-display-updates-2026-08-18/);
    assert.deepEqual(first.body.tools, [{ type: 'browser_toolset_20260801' }]);
    assert.equal(first.body.model, 'claude-opus-5-5');
    assert.equal(first.body.fallbacks, 'default');
    assert.deepEqual(first.body.thinking, { type: 'adaptive', display: 'updates' });
    assert.equal(first.body.context_management.edits[0].type, 'clear_tool_uses_20250919');
    assert.equal(first.body.stream, true);

    const [userTurn, assistantTurn, resultsTurn] = api.requests[1].body.messages;
    assert.deepEqual(userTurn, { role: 'user', content: [{ type: 'text', text: 'Click the first link' }] });
    assert.equal(assistantTurn.role, 'assistant');
    assert.equal(assistantTurn.content[0].toolset_name, 'browser', 'assistant turn is replayed unchanged');
    const results = resultsTurn.content;
    assert.equal(results.length, 3, 'every tool_use gets a tool_result');
    assert.ok(results.every((r) => r.type === 'tool_result' && r.toolset_name === 'browser'));
    assert.deepEqual(results.map((r) => r.tool_use_id), ['toolu_1', 'toolu_2', 'toolu_3']);
    assert.equal(results[0].is_error, undefined);
    assert.equal(results[1].is_error, true);
    assert.match(results[1].content, /^Error: ref_1 is stale/);
    assert.equal(results[2].content, 'Not executed: an earlier action in this turn failed.');

    assert.deepEqual(events.filter((e) => e.type === 'action').map((e) => e.name), ['read_page', 'left_click']);
    assert.deepEqual(events.at(-1), { type: 'text', text: 'All done.' });
  } finally {
    api.close();
  }
});

test('a new instruction after a stopped task joins the pending user turn', async () => {
  const api = await fakeApi([
    turn('msg_1', [{ type: 'tool_use', id: 'toolu_1', name: 'screenshot', toolset_name: 'browser', input: {} }], 'tool_use'),
    turn('msg_2', [{ type: 'text', text: 'Okay.' }], 'end_turn'),
  ]);
  try {
    const { createAgent } = await loadAgent();
    const controller = new AbortController();
    const session = { run: async () => { controller.abort(); return [{ type: 'text', text: 'shot' }]; } };
    const agent = createAgent({ apiKey: 'sk-ant-test', model: 'claude-opus-5-5', session, onEvent: () => {} });

    await agent.run('Take a screenshot', controller.signal);
    await agent.run('Never mind, stop', new AbortController().signal);

    const messages = api.requests[1].body.messages;
    assert.equal(messages.length, 3, 'no back-to-back user turns');
    assert.deepEqual(messages[2].content.map((b) => b.type), ['tool_result', 'text']);
  } finally {
    api.close();
  }
});

test('describeError gives readable messages for SDK errors', async () => {
  const { describeError } = await loadAgent();
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  assert.equal(describeError(new Anthropic.APIUserAbortError()), 'Stopped.');
  assert.equal(describeError(new Error('boom')), 'boom');
});
