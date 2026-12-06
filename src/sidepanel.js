import { createAgent, describeError } from './agent.js';
import { createGeminiAgent, describeGeminiError } from './gemini-agent.js';
import { BUDGET_CAP_USD, createCerebrasAgent, describeCerebrasError } from './cerebras-agent.js';
import { BrowserSession } from './executor.js';

// Running total of Cerebras spend, kept across chats and browser restarts.
const cerebrasBudget = {
  spent: async () => (await chrome.storage.local.get('cerebrasSpentUsd')).cerebrasSpentUsd ?? 0,
  add: async (usd) => chrome.storage.local.set({ cerebrasSpentUsd: (await cerebrasBudget.spent()) + usd }),
};

const PROVIDERS = {
  cerebras: {
    keyLabel: 'Cerebras API key (cloud.cerebras.ai)',
    keyPlaceholder: 'csk-…',
    models: [['gpt-oss-120b', 'GPT-OSS 120B (fastest, cheapest)']],
    hint: `Paid per token from your Cerebras credit. The agent stops by itself once total spend reaches $${BUDGET_CAP_USD}. Every step shows its time, speed and cost.`,
    validKey: (key) => /^\S{20,}$/.test(key),
    create: ({ apiKey, model, session }) => createCerebrasAgent({ apiKey, model, session, onEvent, budget: cerebrasBudget }),
    describeError: describeCerebrasError,
  },
  gemini: {
    keyLabel: 'Gemini API key (free at aistudio.google.com/apikey)',
    keyPlaceholder: 'AIza…',
    models: [
      ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite (fast, works best on a free key)'],
      ['gemini-3.8-flash', 'Gemini 3.8 Flash (often busy on the free tier)'],
      ['gemini-4-hydrogen', 'Gemini 4 Hydrogen (often busy on the free tier)'],
    ],
    hint: 'Free tier: Google may use what the agent sends, including screenshots of the pages it works on, to improve its products, and daily limits are low. Keep it off private pages, or use a paid key.',
    validKey: (key) => /^\S{20,}$/.test(key),
    create: ({ apiKey, model, session }) => createGeminiAgent({ apiKey, model, session, onEvent }),
    describeError: describeGeminiError,
  },
  anthropic: {
    keyLabel: 'Anthropic API key (console.anthropic.com)',
    keyPlaceholder: 'sk-ant-…',
    models: [['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5']],
    hint: 'Paid per use. Runs Claude with its browser toolset.',
    validKey: (key) => key.startsWith('sk-ant-'),
    create: ({ apiKey, model, session }) => createAgent({ apiKey, model, session, onEvent }),
    describeError,
  },
};

/* global BUILD_ENV */ // keys from .env, injected by build.mjs; a key saved in Settings takes precedence
const DEFAULT_SETTINGS = {
  provider: 'cerebras',
  cerebrasKey: BUILD_ENV.cerebrasKey,
  cerebrasModel: 'gpt-oss-120b',
  geminiKey: BUILD_ENV.geminiKey,
  geminiModel: 'gemini-3.5-flash-lite',
  anthropicKey: BUILD_ENV.anthropicKey,
  anthropicModel: 'claude-opus-5-5',
  actWithoutAsking: false,
  allowedOrigins: [],
};
const ACTION_PREVIEW_CHARS = 140;
const $ = (id) => document.getElementById(id);
const keyField = (provider) => `${provider}Key`;
const modelField = (provider) => `${provider}Model`;

let settings = { ...DEFAULT_SETTINGS, ...(await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS))) };
let chat = null; // { agent, session, describeError }
let controller = null; // AbortController of the running task

function addEntry(kind, text) {
  $('log').querySelector('.empty')?.remove();
  const entry = document.createElement('div');
  entry.className = `entry ${kind}`;
  entry.textContent = text;
  $('log').append(entry);
  entry.scrollIntoView({ block: 'end' });
  return entry;
}

function preview(input) {
  const text = typeof input === 'string' ? input : JSON.stringify(input ?? {});
  if (text === '{}') return '';
  return text.length > ACTION_PREVIEW_CHARS ? `${text.slice(0, ACTION_PREVIEW_CHARS)}…` : text;
}

function onEvent(event) {
  if (event.type === 'action') addEntry('action', `${event.name} ${preview(event.input)}`);
  else addEntry(event.type === 'text' ? 'assistant' : event.type, event.text);
}

/** Inline Allow/Deny card; resolves false if the task is stopped meanwhile. */
function askUser(question) {
  return new Promise((resolve) => {
    const card = addEntry('permission', question);
    const buttons = document.createElement('div');
    const finish = (allowed) => {
      if (!buttons.isConnected) return;
      buttons.remove();
      card.append(document.createTextNode(allowed ? ' Allowed.' : ' Denied.'));
      resolve(allowed);
    };
    for (const [label, allowed, primary] of [['Allow', true, true], ['Deny', false, false]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.className = primary ? 'primary' : '';
      button.addEventListener('click', () => finish(allowed), { once: true });
      buttons.append(button);
    }
    card.append(buttons);
    controller?.signal.addEventListener('abort', () => finish(false), { once: true });
  });
}

async function checkPermission(origin) {
  if (settings.actWithoutAsking || settings.allowedOrigins.includes(origin)) return true;
  const allowed = await askUser(`Allow the agent to read and act on ${origin}?`);
  if (allowed) {
    settings = { ...settings, allowedOrigins: [...settings.allowedOrigins, origin] };
    await chrome.storage.local.set({ allowedOrigins: settings.allowedOrigins });
  }
  return allowed;
}

async function newChat() {
  controller?.abort();
  await chat?.session.dispose();
  const provider = PROVIDERS[settings.provider];
  const session = new BrowserSession({ checkPermission });
  const agent = provider.create({ apiKey: settings[keyField(settings.provider)], model: settings[modelField(settings.provider)], session });
  chat = { session, agent, describeError: provider.describeError };
  const empty = document.createElement('p');
  empty.className = 'empty';
  empty.textContent = 'Open any website, then tell the agent what to do, for example "Search for the best biryani in Delhi and list the top 3 results."';
  $('log').replaceChildren(empty);
}

function setBusy(busy) {
  $('status').hidden = !busy;
  $('send').hidden = busy;
  $('stop').hidden = !busy;
  $('new-chat').disabled = busy;
}

/** Fill the key, model list and hint for the provider picked in the settings form. */
function showProviderFields(provider) {
  const config = PROVIDERS[provider];
  $('key-label').textContent = config.keyLabel;
  $('api-key').placeholder = config.keyPlaceholder;
  $('api-key').value = settings[keyField(provider)];
  $('model').replaceChildren(...config.models.map(([value, label]) => new Option(label, value)));
  $('model').value = settings[modelField(provider)];
  $('provider-hint').textContent = config.hint;
}

function showSettings(show) {
  $('settings').hidden = !show;
  $('toggle-settings').setAttribute('aria-expanded', String(show));
  if (!show) return;
  $('provider').value = settings.provider;
  showProviderFields(settings.provider);
  $('act-without-asking').checked = settings.actWithoutAsking;
  $('api-key').focus();
}

async function runTask(text) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    addEntry('error', 'No active tab found.');
    return;
  }
  addEntry('user', text);
  controller = new AbortController();
  setBusy(true);
  try {
    chat.session.adopt(tab.id);
    await chat.agent.run(text, controller.signal);
  } catch (error) {
    console.error('Agent task failed', error);
    addEntry('error', chat.describeError(error));
  } finally {
    await chat.session.detachAll();
    controller = null;
    setBusy(false);
  }
}

$('composer').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('prompt').value.trim();
  if (!text || controller) return;
  if (!settings[keyField(settings.provider)]) {
    showSettings(true);
    addEntry('notice', 'Add your API key first.');
    return;
  }
  $('prompt').value = '';
  runTask(text);
});

$('prompt').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('composer').requestSubmit();
  }
});

$('stop').addEventListener('click', () => controller?.abort());
$('new-chat').addEventListener('click', newChat);
$('toggle-settings').addEventListener('click', () => showSettings($('settings').hidden));
$('provider').addEventListener('change', () => showProviderFields($('provider').value));

$('forget-sites').addEventListener('click', async () => {
  const count = settings.allowedOrigins.length;
  settings = { ...settings, allowedOrigins: [] };
  await chrome.storage.local.set({ allowedOrigins: [] });
  addEntry('notice', `Forgot ${count} allowed site${count === 1 ? '' : 's'}. The agent will ask again.`);
});

$('settings').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (controller) {
    addEntry('notice', 'Stop the current task before changing settings.');
    return;
  }
  const provider = $('provider').value;
  if (!Object.hasOwn(PROVIDERS, provider)) return;
  const apiKey = $('api-key').value.trim();
  if (!PROVIDERS[provider].validKey(apiKey)) {
    addEntry('error', `That does not look like a valid key. Expected: ${PROVIDERS[provider].keyPlaceholder}`);
    return;
  }
  const changes = {
    provider,
    [keyField(provider)]: apiKey,
    [modelField(provider)]: $('model').value,
    actWithoutAsking: $('act-without-asking').checked,
  };
  settings = { ...settings, ...changes };
  await chrome.storage.local.set(changes);
  showSettings(false);
  await newChat();
});

await newChat();
if (!settings[keyField(settings.provider)]) showSettings(true);
