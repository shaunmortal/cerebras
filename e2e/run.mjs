// End-to-end check of the browser executor: loads the built extension into Chromium,
// opens a local test page and runs real toolset member calls against it. No API calls.
// Usage: npm run test:e2e
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { buildExtension } from '../build.mjs';

const root = path.resolve(import.meta.dirname, '..');

const FORM_PAGE = `<!doctype html><html><head><title>Signup form</title></head><body>
<h1>Signup</h1>
<label>Name <input id="name"></label>
<label>Color <select id="color"><option value="r">Red</option><option value="b">Blue</option></select></label>
<label><input type="checkbox" id="agree"> Agree</label>
<label>Password <input type="password" id="pw" value="secret123"></label>
<button id="submit" onclick="out.textContent = 'Submitted: ' + document.getElementById('name').value + '/' + color.value + '/' + agree.checked">Submit</button>
<label>Card CVV <input id="cvv" autocomplete="cc-csc" value="987"></label>
<form id="hostile"><input name="children" placeholder="Clobber one"><input name="tagName"><input name="checkVisibility"></form>
<a href="/second" target="_blank">Open second page</a>
<p id="out"></p>
<div style="height: 3000px"></div>
<p>Bottom marker</p>
</body></html>`;
const SECOND_PAGE = '<!doctype html><html><head><title>Second page</title></head><body><h1>Second</h1></body></html>';

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(req.url === '/second' ? SECOND_PAGE : FORM_PAGE);
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const extensionDir = await mkdtemp(path.join(tmpdir(), 'agent-ext-'));
const profileDir = await mkdtemp(path.join(tmpdir(), 'agent-profile-'));
let context;
try {
  await buildExtension({ outdir: extensionDir, keys: { geminiKey: '', anthropicKey: '' } }); // never bake real .env keys into the test build
  await cp(path.join(root, 'e2e/harness.html'), path.join(extensionDir, 'harness.html'));
  await build({ entryPoints: [path.join(root, 'e2e/harness.js')], bundle: true, format: 'esm', target: 'chrome130', outfile: path.join(extensionDir, 'harness.js'), logLevel: 'error' });

  context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;

  // The side panel UI boots without errors and asks for an API key first.
  const panel = await context.newPage();
  const panelErrors = [];
  panel.on('pageerror', (error) => panelErrors.push(error.message));
  await panel.setViewportSize({ width: 400, height: 700 });
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await panel.locator('#api-key').waitFor({ state: 'visible' });
  assert.match(await panel.textContent('#key-label'), /Cerebras API key/, 'Cerebras is the default provider');
  assert.equal(await panel.inputValue('#model'), 'gpt-oss-120b');
  await panel.selectOption('#provider', 'anthropic');
  assert.equal(await panel.inputValue('#model'), 'claude-opus-5-5', 'switching provider swaps the model list');
  await panel.selectOption('#provider', 'gemini');
  assert.equal(await panel.inputValue('#model'), 'gemini-3.5-flash-lite');
  await panel.fill('#prompt', 'hello');
  await panel.press('#prompt', 'Enter');
  await panel.getByText('Add your API key first.').waitFor();
  if (process.env.E2E_SCREENSHOT) await panel.screenshot({ path: process.env.E2E_SCREENSHOT });
  assert.deepEqual(panelErrors, [], 'side panel has no script errors');
  await panel.close();

  const page = await context.newPage();
  await page.goto(base);
  const harness = await context.newPage();
  await harness.goto(`chrome-extension://${extensionId}/harness.html`);
  await harness.waitForFunction(() => typeof globalThis.makeSession === 'function');

  const log = await harness.evaluate(async (baseUrl) => {
    const steps = [];
    const [tab] = await chrome.tabs.query({ url: `${baseUrl}/*` });
    const session = globalThis.makeSession();
    session.adopt(tab.id);
    const textOf = (out) => (typeof out === 'string' ? out : out.filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
    const step = async (label, name, input) => {
      try {
        const out = await session.run(name, input);
        steps.push({ label, name, ok: true, text: textOf(out), out });
        return out;
      } catch (error) {
        steps.push({ label, name, ok: false, error: error.message });
        return null;
      }
    };
    const refFor = (text, pattern) => text.match(new RegExp(`${pattern}[^\\n]*?\\[(ref_\\d+)\\]`))?.[1];

    const tree = textOf(await step('tree', 'read_page', { filter: 'interactive' }));
    const nameRef = refFor(tree, 'textbox "Name"');
    const colorRef = refFor(tree, 'combobox "Color"');
    const agreeRef = refFor(tree, 'checkbox "Agree"');
    const linkRef = refFor(tree, 'link "Open second page"');

    await step('focus name', 'left_click', { target: { type: 'ref', ref: nameRef } });
    await step('type hello', 'type', { text: 'Hello' });
    await step('select all', 'key', { text: 'ctrl+a' });
    await step('type world', 'type', { text: 'World' });
    await step('pick color', 'form_input', { target: { type: 'ref', ref: colorRef }, value: 'Blue' });
    await step('tick agree', 'form_input', { target: { type: 'ref', ref: agreeRef }, value: true });
    const found = textOf(await step('find submit', 'find', { query: 'submit' }));
    await step('submit', 'left_click', { target: { type: 'ref', ref: refFor(found, 'button "Submit"') } });
    await step('page text', 'get_page_text', {});
    await step('screenshot', 'screenshot', {});
    await step('zoom', 'zoom', { region: [0, 0, 400, 200] });
    await step('scroll', 'scroll', { target: { type: 'coordinate', x: 300, y: 300 }, scroll_direction: 'down', scroll_amount: 5 });
    await step('tree after scroll', 'read_page', {});
    const bottom = textOf(await step('find bottom', 'find', { query: 'bottom marker' }));
    await step('scroll to bottom', 'scroll_to', { target: { type: 'ref', ref: refFor(bottom, 'text "Bottom marker"') } });
    await step('open popup', 'left_click', { target: { type: 'ref', ref: linkRef } }); // opens a new tab
    const opened = await step('new tab', 'new_tab', {});
    await step('go second', 'navigate', { url: `${baseUrl}/second` });
    await step('list', 'list_tabs', {});
    await step('switch back', 'switch_tab', { tab_id: `tab-${tab.id}` });
    await step('close new', 'close_tab', { tab_id: opened?.[0]?.tabs.find((t) => t.active)?.tab_id });
    await step('bad scheme', 'navigate', { url: 'javascript:alert(1)' });
    await step('reload', 'navigate', { url: 'reload' });
    await step('stale ref', 'left_click', { target: { type: 'ref', ref: nameRef } }); // stale after reload
    await step('bad target', 'left_click', { target: { type: 'nowhere' } });
    await session.dispose();
    return steps.map(({ out, ...rest }) => ({ ...rest, blocks: Array.isArray(out) ? out.map((b) => ({ type: b.type, bytes: b.source?.data?.length, tabs: b.tabs?.length, changes: b.state_changes, active: b.tabs?.find((t) => t.active)?.title })) : [] }));
  }, base);

  const byLabel = Object.fromEntries(log.map((entry) => [entry.label, entry]));
  const ok = (label) => {
    const entry = byLabel[label];
    assert.ok(entry?.ok, `${label}: ${JSON.stringify(entry)}`);
    return entry;
  };
  const failed = (label, pattern) => assert.match(byLabel[label]?.error ?? '', pattern, label);

  const tree = ok('tree').text;
  assert.match(tree, /textbox "Name" \[ref_\d+\]/);
  assert.match(tree, /combobox "Color" \[ref_\d+\] value="Red"/);
  assert.match(tree, /checkbox "Agree" \[ref_\d+\] type=checkbox unchecked/);
  assert.doesNotMatch(tree, /secret123|987/, 'password and card values must never be exposed');
  assert.match(tree, /textbox "Card CVV" \[ref_\d+\] type=text value=\[hidden\]/);
  assert.match(tree, /textbox "Clobber one"/, 'a form with clobbered DOM properties is still walked');
  for (const label of ['focus name', 'type hello', 'select all', 'type world', 'pick color', 'tick agree', 'find submit', 'submit']) ok(label);
  assert.match(ok('page text').text, /Submitted: World\/b\/true/, 'click, type, ctrl+a, select and checkbox all applied');
  for (const label of ['screenshot', 'zoom']) {
    assert.equal(ok(label).blocks[0].type, 'image');
    assert.ok(ok(label).blocks[0].bytes > 1000, `${label} has image data`);
  }
  ok('scroll');
  assert.match(ok('tree after scroll').text, /scrolled to y=500/, 'wheel scroll moved the page 5 steps');
  ok('find bottom');
  ok('scroll to bottom');
  assert.equal(ok('open popup').blocks[1].type, 'browser_state');
  assert.equal(ok('open popup').blocks[1].changes?.[0]?.type, 'tab_opened', 'target=_blank tab reported as opened');
  assert.equal(ok('new tab').blocks.length, 1, 'tab members return exactly one browser_state block');
  assert.equal(ok('new tab').blocks[0].changes?.length, 1);
  assert.match(ok('go second').text, /Navigated to .*\/second/);
  assert.equal(ok('go second').blocks[1].active, 'Second page');
  assert.equal(ok('list').blocks[0].tabs, 3);
  assert.equal(ok('switch back').blocks[0].active, 'Signup form');
  assert.equal(ok('close new').blocks[0].tabs, 2);
  failed('bad scheme', /Only http and https/);
  ok('reload');
  failed('stale ref', /stale or not found/);
  failed('bad target', /Invalid target/);
  console.log(`e2e: ${log.length} executor steps verified in Chromium`);
} finally {
  await context?.close();
  server.close();
  await rm(extensionDir, { recursive: true, force: true });
  await rm(profileDir, { recursive: true, force: true });
}
