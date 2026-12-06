import { agentPage } from './page.js';
import { clampNumber, cleanField, fitWithin, modifierMask, normalizeUrl, parseChord } from './helpers.js';

// Executes browser_toolset_20260801 member calls in the user's Chrome.
// Input goes through the Chrome DevTools Protocol (chrome.debugger) so clicks and keys are real
// browser events; page reading goes through an injected script (page.js).

const MAX_SCREENSHOT_EDGE = 1568; // px; the API rejects oversized toolset images instead of downscaling them
const CAPTURE_QUALITY = 90;
const JPEG_QUALITY = 0.8;
const SCROLL_STEP_PX = 100;
const ACTION_SETTLE_MS = 300;
const LOAD_POLL_MS = 100;
const LOAD_TIMEOUT_MS = 15000;
const MAX_WAIT_SECONDS = 30;
const CDP_VERSION = '1.3';
const IS_MAC = (await chrome.runtime.getPlatformInfo()).os === 'mac';
const TAB_MEMBERS = new Set(['new_tab', 'list_tabs', 'switch_tab', 'close_tab']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tabKey = (id) => `tab-${id}`;
const imageBlock = (data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
const describeTarget = (t) => (t?.type === 'ref' ? t.ref : `(${t?.x}, ${t?.y})`);

async function resizeJpeg(base64, width, height) {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(base64)], { type: 'image/jpeg' }));
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
  return new Uint8Array(await blob.arrayBuffer()).toBase64();
}

export class BrowserSession {
  #tabs = new Set(); // Chrome tab ids the agent may see and use
  #adopted = null; // the user's tab the current task started on
  #active = null; // the agent's current tab
  #attached = new Set();
  #nextRef = new Map(); // tab id -> next ref number, so refs are never renumbered
  #shots = new Map(); // tab id -> { width, height, scale } of its last screenshot (scale = screenshot px per CSS px)
  #opened = new Set(); // tabs opened by pages (popups, target=_blank) not yet reported
  #checkPermission;
  #listeners;

  constructor({ checkPermission }) {
    this.#checkPermission = checkPermission;
    const onCreated = (tab) => {
      if (!this.#tabs.has(tab.openerTabId)) return;
      this.#tabs.add(tab.id);
      this.#opened.add(tab.id);
    };
    const onRemoved = (tabId) => this.#forget(tabId);
    const onDetach = ({ tabId }) => this.#attached.delete(tabId);
    this.#listeners = [[chrome.tabs.onCreated, onCreated], [chrome.tabs.onRemoved, onRemoved], [chrome.debugger.onDetach, onDetach]];
    for (const [event, listener] of this.#listeners) event.addListener(listener);
  }

  /** Make the user's current tab the agent's working tab. The tab a previous task started on is
   *  dropped, so the agent never keeps seeing tabs the user has moved away from. */
  adopt(tabId) {
    if (this.#adopted !== null && this.#adopted !== tabId) this.#forget(this.#adopted);
    this.#adopted = tabId;
    this.#tabs.add(tabId);
    this.#active = tabId;
  }

  /** Size of the current tab's last screenshot, for models that send normalized coordinates. */
  lastScreenshotSize() {
    return this.#shots.get(this.#active) ?? null;
  }

  async detachAll() {
    await Promise.allSettled([...this.#attached].map((tabId) => chrome.debugger.detach({ tabId })));
    this.#attached.clear();
  }

  async dispose() {
    for (const [event, listener] of this.#listeners) event.removeListener(listener);
    await this.detachAll();
  }

  /** Run one toolset member; returns tool_result content (string or blocks). Throws on failure. */
  async run(name, input) {
    const args = input ?? {};
    if (TAB_MEMBERS.has(name)) return [await this.#tabMember(name, args)];
    if (!Object.hasOwn(this.#handlers, name)) throw new Error(`${name} is not available in this browser.`);
    const handler = this.#handlers[name];
    const tabId = this.#resolveTab(args.tab_id);
    if (name !== 'navigate') await this.#ensureAllowed(tabId);
    const out = await handler(tabId, args);
    if (typeof out !== 'string') return out;
    return [{ type: 'text', text: out }, await this.#browserState(this.#takeOpened())];
  }

  #handlers = {
    navigate: (t, i) => this.#navigate(t, i.url),
    screenshot: (t) => this.#screenshot(t),
    zoom: (t, i) => this.#zoom(t, i.region),
    left_click: (t, i) => this.#click(t, i, 'left', 1),
    right_click: (t, i) => this.#click(t, i, 'right', 1),
    middle_click: (t, i) => this.#click(t, i, 'middle', 1),
    double_click: (t, i) => this.#click(t, i, 'left', 2),
    triple_click: (t, i) => this.#click(t, i, 'left', 3),
    hover: (t, i) => this.#move(t, i.target, false),
    mouse_move: (t, i) => this.#move(t, i.target, true),
    left_click_drag: (t, i) => this.#drag(t, i.from, i.target),
    left_mouse_down: (t, i) => this.#mouseButton(t, i.target, 'mousePressed'),
    left_mouse_up: (t, i) => this.#mouseButton(t, i.target, 'mouseReleased'),
    scroll: (t, i) => this.#scroll(t, i),
    scroll_to: (t, i) => this.#page(t, 'scrollTo', { ref: this.#refOf(i.target) }),
    type: (t, i) => this.#type(t, i.text),
    key: (t, i) => this.#key(t, i.text, i.repeat),
    hold_key: (t, i) => this.#holdKey(t, i.text, i.duration),
    wait: async (_t, i) => {
      const seconds = clampNumber(i.duration, 0, MAX_WAIT_SECONDS, 'duration');
      await sleep(seconds * 1000);
      return `Waited ${seconds}s`;
    },
    read_page: (t, i) => {
      if (i.filter !== undefined && i.filter !== 'interactive' && i.filter !== 'all') throw new Error('filter must be "interactive" or "all"');
      return this.#page(t, 'read', { filter: i.filter, depth: i.depth === undefined ? 15 : clampNumber(i.depth, 1, 1000, 'depth'), ref: i.ref });
    },
    find: (t, i) => this.#page(t, 'find', { query: i.query }),
    get_page_text: (t) => this.#page(t, 'text'),
    form_input: async (t, i) => {
      const out = await this.#page(t, 'form', { ref: this.#refOf(i.target), value: i.value });
      await this.#settle(t);
      return out;
    },
  };

  // ---- tabs ----

  #forget(tabId) {
    this.#tabs.delete(tabId);
    this.#opened.delete(tabId);
    this.#attached.delete(tabId);
    this.#nextRef.delete(tabId);
    this.#shots.delete(tabId);
    if (this.#adopted === tabId) this.#adopted = null;
    if (this.#active === tabId) this.#active = [...this.#tabs].at(-1) ?? null;
  }

  #resolveTab(tabId) {
    if (tabId === undefined) {
      if (this.#active === null) throw new Error('No current tab. Use new_tab or switch_tab.');
      return this.#active;
    }
    const id = Number(String(tabId).replace(/^tab-/, ''));
    if (!this.#tabs.has(id)) throw new Error(`Unknown tab_id ${tabId}. Use list_tabs to see available tabs.`);
    return id;
  }

  async #tabMember(name, { tab_id }) {
    if (name === 'new_tab') {
      const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
      this.#tabs.add(tab.id);
      this.#opened.delete(tab.id);
      this.#active = tab.id;
      return this.#browserState([{ type: 'tab_opened', tab_id: tabKey(tab.id) }]);
    }
    if (name === 'list_tabs') return this.#browserState();
    if (tab_id === undefined) throw new Error('tab_id is required');
    const id = this.#resolveTab(tab_id);
    if (name === 'switch_tab') {
      await this.#focus(id);
      this.#active = id;
    } else {
      await chrome.tabs.remove(id);
      this.#forget(id);
    }
    return this.#browserState();
  }

  #takeOpened() {
    const changes = [...this.#opened].map((id) => ({ type: 'tab_opened', tab_id: tabKey(id) }));
    this.#opened.clear();
    return changes;
  }

  async #browserState(stateChanges = []) {
    const tabs = [];
    for (const id of [...this.#tabs]) {
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (!tab) { this.#forget(id); continue; }
      tabs.push({ tab_id: tabKey(id), title: cleanField(tab.title), url: cleanField(tab.url || tab.pendingUrl), ...(id === this.#active && { active: true }) });
    }
    const listed = new Set(tabs.map((t) => t.tab_id));
    const changes = stateChanges.filter((c) => listed.has(c.tab_id));
    return { type: 'browser_state', tabs, ...(changes.length > 0 && { state_changes: changes }) };
  }

  async #focus(tabId) {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active) await chrome.tabs.update(tabId, { active: true });
  }

  // ---- permissions ----

  async #allow(url) {
    const parsed = URL.parse(url ?? '');
    if (!parsed) throw new Error('The page is still loading. Wait, then try again.');
    if (parsed.href === 'about:blank') return;
    if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) {
      throw new Error(`Can't control ${parsed.protocol} pages (browser-internal). Navigate to a website first.`);
    }
    const origin = parsed.protocol === 'file:' ? 'file://' : parsed.origin;
    if (!(await this.#checkPermission(origin))) throw new Error(`The user did not allow access to ${origin}. Ask the user before trying again.`);
  }

  async #ensureAllowed(tabId) {
    const tab = await chrome.tabs.get(tabId);
    await this.#allow(tab.url || tab.pendingUrl);
  }

  // ---- low level ----

  async #cdp(tabId, method, params = {}) {
    if (!this.#attached.has(tabId)) {
      await chrome.debugger.attach({ tabId }, CDP_VERSION);
      this.#attached.add(tabId);
    }
    return chrome.debugger.sendCommand({ tabId }, method, params);
  }

  async #page(tabId, command, args = {}) {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId },
      func: agentPage,
      args: [command, args, this.#nextRef.get(tabId) ?? 1],
    });
    const out = frame?.result;
    if (!out) throw new Error('Could not read this page (it may be browser-internal or still loading).');
    this.#nextRef.set(tabId, out.nextRef);
    await this.#allow(out.href); // the page may have navigated to another site since the permission check
    if (out.error) throw new Error(out.error);
    return out.value;
  }

  // ponytail: polls tab.status; a page that never finishes loading just times out and the agent carries on.
  async #waitForLoad(tabId) {
    const deadline = Date.now() + LOAD_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || tab.status === 'complete') return;
      await sleep(LOAD_POLL_MS);
    }
  }

  async #settle(tabId) {
    await sleep(ACTION_SETTLE_MS);
    await this.#waitForLoad(tabId);
  }

  #refOf(target) {
    if (target?.type !== 'ref' || typeof target.ref !== 'string') throw new Error('target must be {"type": "ref", "ref": "ref_N"}');
    return target.ref;
  }

  /** Target -> CSS-pixel point in the viewport. Coordinates arrive in screenshot pixels. */
  async #point(tabId, target, coordinateOnly) {
    if (target?.type === 'coordinate' && Number.isFinite(target.x) && Number.isFinite(target.y)) {
      const scale = this.#shots.get(tabId)?.scale ?? 1;
      return { x: target.x / scale, y: target.y / scale };
    }
    if (!coordinateOnly && target?.type === 'ref') return this.#page(tabId, 'point', { ref: this.#refOf(target) });
    throw new Error(`Invalid target ${JSON.stringify(target)}; expected ${coordinateOnly ? 'a coordinate target' : 'a coordinate or ref target'}.`);
  }

  #mouse(tabId, type, { x, y }, extra = {}) {
    return this.#cdp(tabId, 'Input.dispatchMouseEvent', { type, x, y, ...extra });
  }

  // ---- members ----

  async #navigate(tabId, url) {
    const history = { back: () => chrome.tabs.goBack(tabId), forward: () => chrome.tabs.goForward(tabId), reload: () => chrome.tabs.reload(tabId) };
    if (Object.hasOwn(history, url)) {
      await history[url]();
    } else {
      const href = normalizeUrl(url);
      await this.#allow(href);
      await chrome.tabs.update(tabId, { url: href });
    }
    await this.#settle(tabId);
    await this.#ensureAllowed(tabId); // re-check where redirects ended up
    const tab = await chrome.tabs.get(tabId);
    return `Navigated to ${tab.url}`;
  }

  async #capture(tabId, region) {
    await this.#focus(tabId); // background tabs don't paint
    const { cssVisualViewport: vp } = await this.#cdp(tabId, 'Page.getLayoutMetrics');
    const area = region ?? { x: 0, y: 0, width: vp.clientWidth, height: vp.clientHeight };
    const { data } = await this.#cdp(tabId, 'Page.captureScreenshot', {
      format: 'jpeg',
      quality: CAPTURE_QUALITY,
      clip: { x: vp.pageX + area.x, y: vp.pageY + area.y, width: area.width, height: area.height, scale: 1 },
    });
    await this.#ensureAllowed(tabId); // don't hand over a capture of a site the page navigated to meanwhile
    return { data, area };
  }

  async #screenshot(tabId) {
    const { data, area } = await this.#capture(tabId);
    const fit = fitWithin(area.width, area.height, MAX_SCREENSHOT_EDGE);
    this.#shots.set(tabId, fit); // keep every screenshot of a tab the same size
    return [imageBlock(await resizeJpeg(data, fit.width, fit.height))];
  }

  async #zoom(tabId, region) {
    if (!Array.isArray(region) || region.length !== 4 || !region.every(Number.isFinite)) throw new Error('region must be [x0, y0, x1, y1]');
    const scale = this.#shots.get(tabId)?.scale ?? 1;
    const [x0, y0, x1, y1] = region.map((v) => v / scale);
    if (x1 <= x0 || y1 <= y0) throw new Error('region must have x1 > x0 and y1 > y0');
    const { data } = await this.#capture(tabId, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type: 'image/jpeg' }));
    const fit = fitWithin(bitmap.width, bitmap.height, MAX_SCREENSHOT_EDGE);
    bitmap.close();
    return [imageBlock(await resizeJpeg(data, fit.width, fit.height))];
  }

  async #click(tabId, { target, modifiers }, button, clickCount) {
    const p = await this.#point(tabId, target, false);
    const mods = modifierMask(modifiers);
    await this.#mouse(tabId, 'mouseMoved', p, { modifiers: mods });
    for (let n = 1; n <= clickCount; n++) {
      await this.#mouse(tabId, 'mousePressed', p, { button, clickCount: n, modifiers: mods });
      await this.#mouse(tabId, 'mouseReleased', p, { button, clickCount: n, modifiers: mods });
    }
    await this.#settle(tabId);
    const label = { 1: 'Clicked', 2: 'Double-clicked', 3: 'Triple-clicked' }[clickCount];
    return `${label}${button === 'left' ? '' : ` (${button})`} ${describeTarget(target)}`;
  }

  async #move(tabId, target, coordinateOnly) {
    await this.#mouse(tabId, 'mouseMoved', await this.#point(tabId, target, coordinateOnly));
    await sleep(ACTION_SETTLE_MS);
    return `Mouse moved to ${describeTarget(target)}`;
  }

  // ponytail: plain press-move-release; HTML5 drag-and-drop pages may need Input.setInterceptDrags.
  async #drag(tabId, from, to) {
    const start = await this.#point(tabId, from, true);
    const end = await this.#point(tabId, to, true);
    await this.#mouse(tabId, 'mouseMoved', start);
    await this.#mouse(tabId, 'mousePressed', start, { button: 'left', clickCount: 1 });
    await this.#mouse(tabId, 'mouseMoved', end, { button: 'left', buttons: 1 });
    await this.#mouse(tabId, 'mouseReleased', end, { button: 'left', clickCount: 1 });
    await this.#settle(tabId);
    return `Dragged from ${describeTarget(from)} to ${describeTarget(to)}`;
  }

  async #mouseButton(tabId, target, type) {
    await this.#mouse(tabId, type, await this.#point(tabId, target, true), { button: 'left', clickCount: 1 });
    return `${type === 'mousePressed' ? 'Pressed' : 'Released'} left button at ${describeTarget(target)}`;
  }

  async #scroll(tabId, { target, scroll_direction: direction, scroll_amount: amount = 3 }) {
    const p = await this.#point(tabId, target, true);
    const steps = clampNumber(amount, 1, 10, 'scroll_amount');
    const px = steps * SCROLL_STEP_PX;
    const delta = { up: [0, -px], down: [0, px], left: [-px, 0], right: [px, 0] }[direction];
    if (!delta) throw new Error('scroll_direction must be up, down, left, or right');
    await this.#mouse(tabId, 'mouseWheel', p, { deltaX: delta[0], deltaY: delta[1] });
    await sleep(ACTION_SETTLE_MS);
    return `Scrolled ${direction} by ${steps}`;
  }

  async #type(tabId, text) {
    if (typeof text !== 'string') throw new Error('text must be a string');
    await this.#cdp(tabId, 'Input.insertText', { text });
    await this.#settle(tabId);
    return `Typed ${text.length} characters`;
  }

  #parseKeys(text) {
    const chords = String(text ?? '').trim().split(/\s+/).filter(Boolean);
    if (chords.length === 0) throw new Error('text must name at least one key');
    return chords.map((chord) => parseChord(chord, IS_MAC));
  }

  #keyEvent(tabId, k, type) {
    const event = { type, modifiers: k.modifiers, key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode };
    if (type !== 'keyUp' && k.text) event.text = k.text;
    if (type !== 'keyUp' && k.commands) event.commands = k.commands;
    return this.#cdp(tabId, 'Input.dispatchKeyEvent', event);
  }

  async #key(tabId, text, repeat = 1) {
    const keys = this.#parseKeys(text);
    const times = clampNumber(repeat, 1, 100, 'repeat');
    for (let i = 0; i < times; i++) {
      for (const k of keys) {
        await this.#keyEvent(tabId, k, k.text ? 'keyDown' : 'rawKeyDown');
        await this.#keyEvent(tabId, k, 'keyUp');
      }
    }
    await this.#settle(tabId);
    return `Pressed ${text}${times > 1 ? ` ×${times}` : ''}`;
  }

  async #holdKey(tabId, text, duration) {
    const keys = this.#parseKeys(text);
    const seconds = clampNumber(duration, 0, MAX_WAIT_SECONDS, 'duration');
    for (const k of keys) await this.#keyEvent(tabId, k, 'rawKeyDown');
    await sleep(seconds * 1000);
    for (const k of keys.toReversed()) await this.#keyEvent(tabId, k, 'keyUp');
    return `Held ${text} for ${seconds}s`;
  }
}
