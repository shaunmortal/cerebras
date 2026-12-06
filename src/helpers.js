// Pure helpers for the browser executor. No chrome.* calls here, so they run under `node --test`.

const MODIFIER_BITS = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, super: 4, win: 4, shift: 8 };
const TEXT_SUPPRESSING_BITS = 1 | 2 | 4; // alt, ctrl, meta: the key is a shortcut, not typed text

const NAMED_KEYS = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, { key: `F${i + 1}`, code: `F${i + 1}`, keyCode: 112 + i }])),
};

// On macOS, CDP key events don't trigger editing shortcuts; Chrome needs the command name.
const MAC_EDIT_COMMANDS = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo' };

/** "ctrl+shift" -> CDP modifier bitmask. */
export function modifierMask(chord) {
  if (!chord) return 0;
  return String(chord).toLowerCase().split('+').filter(Boolean).reduce((mask, name) => {
    const bit = MODIFIER_BITS[name];
    if (bit === undefined) throw new Error(`Unknown modifier "${name}"`);
    return mask | bit;
  }, 0);
}

function characterKey(ch) {
  if (/^[a-z]$/i.test(ch)) return { key: ch, code: `Key${ch.toUpperCase()}`, keyCode: ch.toUpperCase().charCodeAt(0), text: ch };
  if (/^[0-9]$/.test(ch)) return { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch };
  return { key: ch, code: '', keyCode: 0, text: ch };
}

/** "Enter", "ctrl+a", "shift+Tab" -> fields for CDP Input.dispatchKeyEvent. */
export function parseChord(chord, isMac) {
  const parts = String(chord).split('+');
  let keyName = parts.pop();
  if (keyName === '' && parts.length > 0) { parts.pop(); keyName = '+'; } // "ctrl++" means the plus key
  const modifiers = modifierMask(parts.join('+'));
  const base = NAMED_KEYS[keyName.toLowerCase()] ?? (keyName.length === 1 ? characterKey(keyName) : null);
  if (!base) throw new Error(`Unknown key "${keyName}"`);

  const shifted = modifiers & MODIFIER_BITS.shift && /^[a-z]$/.test(base.key);
  const key = shifted ? base.key.toUpperCase() : base.key;
  const text = modifiers & TEXT_SUPPRESSING_BITS ? undefined : shifted ? key : base.text;
  const command = isMac && modifiers & (MODIFIER_BITS.ctrl | MODIFIER_BITS.meta) ? MAC_EDIT_COMMANDS[base.key.toLowerCase()] : undefined;
  return { key, code: base.code, keyCode: base.keyCode, modifiers, ...(text && { text }), ...(command && { commands: [command] }) };
}

const EXPLICIT_SCHEME = /^([a-z][a-z0-9+.-]*:\/\/|(javascript|data|file|chrome|about|blob|vbscript|mailto|view-source):)/i;

/** Schemeless input becomes https://; anything but http(s) is refused. */
export function normalizeUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('URL is empty');
  const url = URL.parse(EXPLICIT_SCHEME.test(raw) ? raw : `https://${raw}`);
  if (!url) throw new Error(`Invalid URL: ${raw}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Only http and https URLs are allowed (got ${url.protocol})`);
  }
  return url.href;
}

/** Scale (width, height) down so the long edge fits maxEdge. Never scales up. */
export function fitWithin(width, height, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale), scale };
}

export function clampNumber(value, min, max, name) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return Math.min(max, Math.max(min, n));
}

/** browser_state fields: no control or line/paragraph separator characters, at most 4096 chars. */
export function cleanField(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').slice(0, 4096);
}
