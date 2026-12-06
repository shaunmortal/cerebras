# Browser Agent

A Chrome extension that puts an AI agent in your browser's side panel. You type an instruction; it looks at the page, clicks, types, scrolls, fills forms, opens tabs and reports back, in your real signed-in Chrome.

Three AI providers, picked in Settings:

- **Cerebras (default, fastest)**: `gpt-oss-120b` with tool calling over Cerebras' OpenAI-compatible API (`src/cerebras-agent.js`). The model is text-only, so it reads the page as an element list with refs and clicks by ref. Each step shows its latency, tokens/second and cost, and the agent stops by itself before total spend can pass `BUDGET_CAP_USD` ($5, the size of the starter credit). The running total is kept in the extension's storage, so removing the extension resets it. On the free trial (5 requests a minute) the agent waits out 429s instead of failing. Only the latest page snapshot is sent with each request, so a step costs about the same at step 20 as at step 1. Key from [cloud.cerebras.ai](https://cloud.cerebras.ai).
- **Google Gemini (works with a free key)**: uses ref-based browser functions over the Interactions API. Get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey). On the free tier Google may use what the agent sends (including screenshots of pages) to improve its products, and daily request limits are low, so don't point it at private pages.
- **Anthropic Claude (paid)**: uses Claude's browser use toolset (`browser_toolset_20260801`), with element refs from the page's accessibility tree.

Either way, the extension executes every action locally through the Chrome DevTools Protocol, so clicks and keys are real browser events.

## Setup

```bash
npm install
# optional: put your key in .env (CEREBRAS_API_KEY=..., GEMINI_API_KEY=... or ANTHROPIC_API_KEY=...)
npm run build        # outputs the extension to dist/
```

Keys in `.env` are baked into `dist/sidepanel.js` as the default keys (`.env` is git-ignored). That makes `dist/` contain your key in plain text: don't share it, zip it for someone, or publish it. A key saved in the extension's Settings overrides the `.env` one.

1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** → pick the `dist/` folder.
3. Pin the extension and click its icon: the side panel opens.
4. **Settings** → keep **Google Gemini (free key)**, paste your Gemini key → Save. (Or pick Anthropic Claude and paste an Anthropic key.)
5. Open any website, type what you want done, press Enter.

After code changes: `npm run build`, then hit the reload icon on the extension card.

## How it works

| Piece | File | Job |
|---|---|---|
| Side panel UI | `src/sidepanel.html`, `src/sidepanel.js` | Chat, settings, Stop button, site-permission prompts |
| Agent loop (Claude) | `src/agent.js` | Streams requests to Claude, runs tool calls in order, appends results (history is append-only) |
| Agent loop (Gemini) | `src/gemini-agent.js` | Gemini Interactions API + Computer Use: maps its UI actions (0-999 coordinates) onto the executor, returns a screenshot after every action, asks you when Gemini flags an action as needing confirmation |
| Executor | `src/executor.js` | Maps the 27 toolset actions (navigate, screenshot, zoom, clicks, drag, scroll, type, key, read_page, find, form_input, tabs…) to `chrome.debugger` / `chrome.tabs` |
| Page reader | `src/page.js` | Injected into the page: accessibility-style tree with `[ref_N]` element refs, find, page text, form filling |

Gemini models: Gemini 4 Hydrogen (default), Gemini 3.8 Flash, Gemini 3.5 Flash-Lite; all have a free tier and support Computer Use. If one hits its free limit, switch to another.

Claude settings: Claude Opus 5.5 by default (Sonnet 5.5 selectable), adaptive thinking with progress updates shown in the panel, effort `medium`, server-side refusal fallback, and server-side clearing of old screenshots once the context passes 60k tokens.

## Safety

- **Site permissions:** the first time the agent touches a site it asks "Allow the agent to read and act on …?". Approved sites are remembered; **Forget allowed sites** in Settings clears them. "Act on any site without asking first" turns the prompt off.
- The agent sees only the tab you started it on plus tabs it opens; not your other tabs.
- Only `http`/`https` navigation; `javascript:`, `file:`, `data:`, `chrome:` URLs are refused. Browser-internal pages can't be controlled.
- Password field values are never sent to the model.
- The system prompt treats page content as untrusted, and tells the agent to ask before purchases, sending messages, deleting data or entering credentials. Anthropic also runs prompt-injection classifiers on browser results.
- Your API key is stored in `chrome.storage.local` and sent only to `api.anthropic.com`.
- **Stop** aborts the task immediately.

Prompt injection is still a real risk for any browser agent: use it on sites you trust, and watch what it does on sensitive accounts.

## Tests

```bash
npm test             # unit tests: key parsing, URL rules, both agent loops against fake APIs
npm run test:e2e     # loads the built extension into Chromium and runs 26 real executor actions
```

`test:e2e` needs the Playwright Chromium build (`npx playwright-core install chromium` if missing). Neither suite calls the real API.

## Not included (yet)

- `javascript_exec`, `read_console`, `read_network`, `file_upload` toolset members (off by default in the API; add to `executor.js` and enable via `configs` when needed).
- Download reporting, HTML5 drag-and-drop interception, cross-origin iframe contents in `read_page` (Claude falls back to screenshots and coordinates there).
- `find` is keyword matching, not semantic search.
