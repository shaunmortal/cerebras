/**
 * Runs inside the web page (extension isolated world) via chrome.scripting.executeScript.
 * Chrome serializes this one function, so it must stay self-contained: no imports, no outer references.
 *
 * Element refs ([ref_N]) live in a per-document map; numbering continues from `firstRef`
 * so a ref is never reused for a different element in the same tab.
 */
export function agentPage(command, args, firstRef) {
  const OUTPUT_LIMIT = 50000;
  const NAME_LIMIT = 120;
  const FIND_LIMIT = 20;
  const INTERACTIVE = [
    'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
    '[contenteditable=""]', '[contenteditable="true"]', '[onclick]', '[tabindex]:not([tabindex="-1"])',
    ...['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'combobox', 'textbox', 'searchbox', 'slider']
      .map((role) => `[role=${role}]`),
  ].join(',');
  const TAG_ROLES = {
    A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', IMG: 'img', NAV: 'navigation',
    MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo', ASIDE: 'complementary', FORM: 'form', TABLE: 'table',
    TR: 'row', TH: 'columnheader', TD: 'cell', UL: 'list', OL: 'list', LI: 'listitem', DIALOG: 'dialog',
    SUMMARY: 'button', OPTION: 'option', LABEL: 'label', IFRAME: 'iframe', VIDEO: 'video', AUDIO: 'audio', CANVAS: 'canvas',
    H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading',
  };
  const INPUT_ROLES = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', image: 'button', range: 'slider', search: 'searchbox' };
  const NAME_FROM_CONTENT = new Set(['link', 'button', 'heading', 'tab', 'menuitem', 'option', 'cell', 'columnheader', 'label', 'checkbox', 'radio', 'switch', 'listitem', 'generic']);
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK']);

  // Secret-looking fields never have their value sent to the model.
  const SECRET_FIELD = /pass|pwd|otp|one-time-code|cvv|cvc|csc|cc-|card|ssn|secret|token|\bpin\b/i;
  // Prototype getters: a hostile <form> can shadow el.children / el.tagName with <input name="children">.
  const childrenOf = Object.getOwnPropertyDescriptor(Element.prototype, 'children').get;
  const tagOf = Object.getOwnPropertyDescriptor(Element.prototype, 'tagName').get;
  const shadowOf = Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot').get;
  const { checkVisibility } = Element.prototype;

  const store = (globalThis.__agentRefs ??= { byRef: new Map(), byElement: new WeakMap() });
  let nextRef = firstRef;

  const clip = (value, limit = NAME_LIMIT) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
  };
  const quote = (value) => `"${value.replace(/"/g, '\\"')}"`;
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join(' ');
  const skipped = (el) => SKIP_TAGS.has(tagOf.call(el)) || el instanceof SVGElement;
  const isSecret = (el) => el.type === 'password' ||
    SECRET_FIELD.test(`${el.autocomplete ?? ''} ${el.name ?? ''} ${el.id ?? ''}`) ||
    getComputedStyle(el).webkitTextSecurity !== 'none';

  function refFor(el) {
    let ref = store.byElement.get(el);
    if (!ref) {
      ref = `ref_${nextRef++}`;
      store.byElement.set(el, ref);
      store.byRef.set(ref, new WeakRef(el));
    }
    return ref;
  }

  function resolve(ref) {
    const el = store.byRef.get(ref)?.deref();
    if (!el?.isConnected) throw new Error(`${ref} is stale or not found on the current page. Re-read the page to get fresh references.`);
    return el;
  }

  function roleOf(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.split(/\s+/)[0];
    if (el.tagName === 'INPUT') return INPUT_ROLES[el.type] ?? 'textbox';
    if (el.tagName === 'A' && !el.hasAttribute('href')) return '';
    if (el.isContentEditable && el.hasAttribute('contenteditable')) return 'textbox';
    return TAG_ROLES[el.tagName] ?? '';
  }

  // A wrapping <label> also contains the control itself (e.g. a select's options); leave that out.
  function labelText(el) {
    const label = el.labels?.[0];
    if (!label) return '';
    const copy = label.cloneNode(true);
    for (const control of copy.querySelectorAll('input, select, textarea, button')) control.remove();
    return copy.textContent;
  }

  function nameOf(el, role) {
    const labelledBy = el.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => document.getElementById(id)?.innerText ?? '').join(' ');
    const buttonValue = el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type) ? el.value : '';
    return clip(
      el.getAttribute('aria-label') || labelledBy || labelText(el) || el.getAttribute('alt') ||
      el.getAttribute('placeholder') || el.getAttribute('title') || buttonValue ||
      (role === 'text' ? ownText(el) : NAME_FROM_CONTENT.has(role) ? el.innerText : ''),
    );
  }

  function onScreen(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }

  function classify(el) {
    const interactive = el.matches(INTERACTIVE);
    const role = roleOf(el) || (interactive ? 'generic' : ownText(el).trim() ? 'text' : '');
    return { interactive, role };
  }

  function describe(el, role) {
    const name = nameOf(el, role);
    const parts = [name ? `${role} ${quote(name)}` : role, `[${refFor(el)}]`];
    if (role === 'heading' && /^H[1-6]$/.test(el.tagName)) parts.push(`level=${el.tagName[1]}`);
    if (el.tagName === 'A' && el.href) parts.push(`href=${quote(clip(el.href, 200))}`);
    if (el.tagName === 'INPUT') parts.push(`type=${el.type}`);
    const hasValue = (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.value &&
      !['button', 'submit', 'reset', 'checkbox', 'radio', 'hidden'].includes(el.type);
    if (hasValue) parts.push(isSecret(el) ? 'value=[hidden]' : `value=${quote(clip(el.value))}`);
    if (el.tagName === 'SELECT') parts.push(`value=${quote(clip(el.selectedOptions[0]?.text))}`);
    if (el.type === 'checkbox' || el.type === 'radio') parts.push(el.checked ? 'checked' : 'unchecked');
    for (const state of ['checked', 'expanded', 'selected', 'pressed']) {
      const value = el.getAttribute(`aria-${state}`);
      if (value) parts.push(`${state}=${value}`);
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') parts.push('disabled');
    return parts.join(' ');
  }

  function read({ filter, depth = 15, ref }) {
    const root = ref ? resolve(ref) : document.body;
    const lines = [];
    let size = 0;
    let truncated = false;
    const visit = (el, level) => {
      if (truncated || skipped(el) || !checkVisibility.call(el)) return;
      let childLevel = level;
      try {
        const { interactive, role } = classify(el);
        const shown = el.checkVisibility({ visibilityProperty: true });
        const include = shown && (filter === 'interactive' ? interactive : role !== '' && (filter === 'all' || onScreen(el)));
        if (include) {
          const line = `${filter === 'interactive' ? '' : '  '.repeat(level)}${describe(el, role)}`;
          size += line.length + 1;
          if (size > OUTPUT_LIMIT) { truncated = true; return; }
          lines.push(line);
          childLevel = level + 1;
        }
      } catch {
        // An element with clobbered DOM properties: leave out its own line, still walk its children.
      }
      if (childLevel >= depth) return;
      const shadow = shadowOf.call(el);
      for (const child of [...(shadow ? childrenOf.call(shadow) : []), ...childrenOf.call(el)]) visit(child, childLevel);
    };
    if (root) visit(root, 0);

    const header = `Viewport ${innerWidth}x${innerHeight}, scrolled to y=${Math.round(scrollY)} of ${document.documentElement.scrollHeight}`;
    if (lines.length === 0) {
      return `${header}\nNo matching elements. The page may still be loading, or its content is in a canvas or cross-origin iframe; take a screenshot instead.`;
    }
    const note = truncated ? `\n[Output truncated at ${OUTPUT_LIMIT} characters. Narrow it with ref, a smaller depth, or filter "interactive".]` : '';
    return `${header}\n${lines.join('\n')}${note}`;
  }

  // ponytail: keyword match over role/name/id/placeholder, not semantic search; swap in a small-model call if matches are poor.
  function find({ query }) {
    const terms = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) throw new Error('query is empty');
    const matches = [];
    for (const el of document.body?.querySelectorAll('*') ?? []) {
      try {
        if (skipped(el) || !el.checkVisibility({ visibilityProperty: true })) continue;
        const { interactive, role } = classify(el);
        if (!role) continue;
        const haystack = [role, nameOf(el, role), el.id, el.getAttribute('name'), el.getAttribute('placeholder')].join(' ').toLowerCase();
        const hits = terms.filter((term) => haystack.includes(term)).length;
        if (hits > 0) matches.push({ el, role, score: hits + (interactive ? 0.5 : 0), line: describe(el, role) });
      } catch {
        // Skip elements with clobbered DOM properties.
      }
    }
    if (matches.length === 0) return `No elements matched "${query}".`;
    return matches.sort((a, b) => b.score - a.score).slice(0, FIND_LIMIT).map((m) => m.line).join('\n');
  }

  function text() {
    const body = (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim();
    const full = `Title: ${document.title}\nURL: ${location.href}\n\n${body}`;
    return full.length > OUTPUT_LIMIT ? `${full.slice(0, OUTPUT_LIMIT)}\n[Text truncated at ${OUTPUT_LIMIT} characters.]` : full;
  }

  function form({ ref, value }) {
    const el = resolve(ref);
    const fire = () => {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    if (el.tagName === 'SELECT') {
      const option = [...el.options].find((o) => o.value === String(value) || o.text.trim() === String(value));
      if (!option) throw new Error(`No option ${quote(String(value))} in ${ref}. Options: ${[...el.options].map((o) => quote(o.text.trim())).join(', ')}`);
      el.value = option.value;
      fire();
      return `Selected ${quote(option.text.trim())} in ${ref}`;
    }
    if (el.type === 'checkbox' || el.type === 'radio') {
      const wanted = value === true || value === 'true';
      if (el.checked !== wanted) el.click();
      return `${ref} is now ${el.checked ? 'checked' : 'unchecked'}`;
    }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      el.focus();
      // Use the native setter so frameworks like React see the change.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, String(value));
      fire();
      return `Set ${ref} to ${isSecret(el) ? '[hidden]' : quote(String(value))}`;
    }
    if (el.isContentEditable) {
      el.focus();
      document.execCommand('selectAll');
      document.execCommand('insertText', false, String(value));
      return `Set ${ref} text`;
    }
    throw new Error(`${ref} is not a form field`);
  }

  function point({ ref }) {
    const el = resolve(ref);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) throw new Error(`${ref} has no visible box; try a screenshot and coordinates.`);
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function scrollTo({ ref }) {
    resolve(ref).scrollIntoView({ block: 'center', behavior: 'instant' });
    return `Scrolled ${ref} into view`;
  }

  // href lets the executor re-check permission against where the page actually is now.
  const commands = { read, find, text, form, point, scrollTo };
  try {
    if (!Object.hasOwn(commands, command)) throw new Error(`Unknown page command ${command}`);
    return { value: commands[command](args ?? {}), nextRef, href: location.href };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), nextRef, href: location.href };
  }
}
