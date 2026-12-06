<h1 align="center">
  <a href="#install-in-2-minutes">
    <img src="media/banner.svg" alt="Browser Agent: your browser, driven at 2,500 tokens a second. A Chrome side-panel agent on Cerebras that reads the page, clicks, types, and shows the speed and cost of every step." width="900">
  </a>
</h1>

<p align="center"><b>Tell it what you want done. It reads the page and does it, in your own Chrome, at Cerebras speed.</b></p>

A browser agent makes one model call for every step: read the page, decide, click, read again. You wait for every
one of those calls, so the model's speed is the agent's speed. On Cerebras a step takes under a second, and the
agent moves about as fast as the pages load.

Browser Agent lives in Chrome's side panel. You type an instruction; it reads the page as a list of elements, asks
**gpt-oss-120b on Cerebras** what to do, and does it with real mouse and keyboard events in your signed-in browser.
Every step prints its time, its speed and its cost, and a **$5 spending cap** stops it before your credit can run over.

| | |
|---|---|
| **~2,500 tok/s** | model speed on a live run: 1,770, 2,447 and 2,554 tokens a second over its three calls |
| **0.4–0.7 s** | per agent step, for the whole model call |
| **$0.0011** | for a whole task: search Wikipedia, read the article, answer |
| **$5** | hard spending cap. A request goes out only if even a worst-case one stays under it |

**Try it:** [Install in 2 minutes](#install-in-2-minutes) · [Tasks to try](#tasks-to-try) ·
[How it works](#how-it-works) · [Safety](#safety) · [Limitations](#limitations)

<p align="center">
  <a href="#install-in-2-minutes"><img src="https://img.shields.io/badge/Install-2_minutes-f05a28?style=for-the-badge&amp;labelColor=2b2e3a" alt="Install in 2 minutes" height="36"></a>&nbsp;&nbsp;
  <a href="#why-cerebras"><img src="https://img.shields.io/badge/Live_run-3_steps,_1.6_s-2b2e3a?style=for-the-badge&amp;labelColor=f05a28" alt="Live run: 3 steps, 1.6 seconds" height="36"></a>&nbsp;&nbsp;
  <a href="#safety"><img src="https://img.shields.io/badge/Safety-%245_spend_cap-2b2e3a?style=for-the-badge&amp;labelColor=4b5060" alt="Safety: $5 spending cap" height="36"></a>
</p>

<p align="center">
  <a href="https://github.com/shaunmortal/cerebras/actions/workflows/tests.yml"><img src="https://github.com/shaunmortal/cerebras/actions/workflows/tests.yml/badge.svg" alt="Tests: the latest run of the test workflow"></a>
  <img src="https://img.shields.io/badge/model-gpt--oss--120b-f05a28" alt="Model: gpt-oss-120b on Cerebras">
  <img src="https://img.shields.io/badge/Chrome-MV3_side_panel-2b2e3a" alt="Chrome Manifest V3 side panel">
</p>

<p align="center"><a href="#why-cerebras"><img src="media/demo.svg" alt="A live run: the browser on the Cerebras article with the line Founded in 2015 highlighted, and the side panel showing three model calls of 741, 423 and 406 milliseconds at 1,770 to 2,554 tokens a second, the answer, Cerebras Systems was founded in 2015, and a total of $0.0011." width="900"></a></p>

**Contents:** [At a glance](#at-a-glance) · [Install](#install-in-2-minutes) · [Tasks to try](#tasks-to-try) ·
[Why Cerebras](#why-cerebras) · [How it works](#how-it-works) · [Safety](#safety) ·
[Cost and rate limits](#cost-and-rate-limits) · [Tests](#tests) · [Limitations](#limitations)

---

## At a glance

| Area | In short | Check it |
|---|---|---|
| **Speed** | One model call per step, 0.4–0.7 s each on Cerebras. The panel prints ms, tok/s and cost for every step, so you see the speed rather than take it on trust | [Why Cerebras](#why-cerebras) |
| **Real browser control** | Real mouse and keyboard events through the Chrome DevTools Protocol, in your own signed-in Chrome. The model names elements by ref (`ref_12`), never by guessed coordinates | [How it works](#how-it-works) |
| **Responsible AI** | Asks before it touches a new site, never sends password fields, treats page text as untrusted, asks before buying, sending or deleting, stops at $5, and Stop works at any moment | [Safety](#safety) |
| **Technical** | 30 unit tests against fake APIs (no key needed), 26 real executor actions in Chromium, CI on every push, and a live check against the Cerebras API | [Tests](#tests) |

## Install in 2 minutes

```bash
git clone https://github.com/shaunmortal/cerebras.git && cd cerebras
npm install
cp .env.example .env     # optional: paste your Cerebras key into .env
npm run build            # builds the extension into dist/
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** and pick the `dist/` folder.
3. Pin the extension and click its icon: the side panel opens.
4. If you didn't use `.env`: **Settings**, keep **Cerebras (fastest)**, paste your key from
   [cloud.cerebras.ai](https://cloud.cerebras.ai), **Save**.
5. Open any website, type what you want done, press Enter.

A key in `.env` is written into `dist/sidepanel.js` in plain text, so never share, zip or publish a `dist/` built
with one. After code changes: `npm run build`, then the reload icon on the extension card.

## Tasks to try

| Open | Type |
|---|---|
| `wikipedia.org` | Search for Cerebras Systems and tell me the year it was founded. |
| `news.ycombinator.com` | Open the comments of the top story and sum up the first comment in two lines. |
| `github.com/shaunmortal/cerebras` | How many unit tests does this project have? |
| Any long article | Give me the three main points of this page. |

## Why Cerebras

An agent's model call sits in the middle of every step, and nothing happens on the page until it returns. Here is
the live run in the picture above, step by step:

| Step | Model call | Speed | What the agent did |
|---|---|---|---|
| 1 | 741 ms | 1,770 tok/s | typed "Cerebras Systems" into the search box and pressed Enter |
| 2 | 423 ms | 2,447 tok/s | read the article text |
| 3 | 406 ms | 2,554 tok/s | answered: *Cerebras Systems was founded in 2015* |
| **Total** | **1.6 s** | | **$0.0011** |

These numbers come from the real agent code calling the real Cerebras API. The page was a test copy, so the
time it takes a real site to load isn't included.

Three choices keep it fast and cheap:

- **Text, not screenshots.** The model reads the page as a list of elements with refs, which is small and quick to
  process. gpt-oss-120b is text-only, so the agent clicks by ref and never by guessed coordinates.
- **One page snapshot per request.** Older snapshots are cut from the history before each call, so step 20 costs
  about the same as step 1.
- **Low reasoning effort.** `reasoning_effort: "low"`: reasoning tokens are billed as output, and a browser step
  rarely needs long thought. The reasoning is still sent back with each turn, as the Cerebras docs ask.

## How it works

```mermaid
flowchart LR
    T[Your instruction] --> R[Read the page<br/>elements with refs]
    R --> M[Cerebras<br/>gpt-oss-120b]
    M -- tool calls --> X[Executor<br/>real clicks and keys<br/>via DevTools Protocol]
    X -- new page snapshot --> M
    M -- answer --> P[Side panel<br/>ms · tok/s · $ per step]
```

1. **Read.** A script in the page lists the elements you can see, each with a stable ref such as `ref_12`.
2. **Decide.** The list and your instruction go to gpt-oss-120b on Cerebras, with ten browser tools: navigate,
   read_page, find, get_page_text, click, type_text, set_value, press_key, scroll and wait.
3. **Act.** Each tool call runs as real browser input through `chrome.debugger`. When one fails, the rest of that
   turn is skipped and the model is told why.
4. **Repeat** with a fresh snapshot until the model answers in text, for at most 30 calls per task.

| Piece | File | Job |
|---|---|---|
| Cerebras agent | [`src/cerebras-agent.js`](src/cerebras-agent.js) | Chat completions with tools, spending cap, 429 waits, speed and cost per step |
| Browser tools | [`src/gemini-agent.js`](src/gemini-agent.js) | The ref-based tool declarations, shared by the Cerebras and Gemini agents |
| Executor | [`src/executor.js`](src/executor.js) | Turns tool calls into `chrome.debugger` and `chrome.tabs` actions |
| Page reader | [`src/page.js`](src/page.js) | Runs in the page: element list with refs, find, page text, form filling |
| Side panel | [`src/sidepanel.js`](src/sidepanel.js) | Chat, settings, Stop, site-permission prompts |

Gemini (free key) and Claude can be picked in Settings too. Cerebras is the default.

## Safety

- **Site permissions.** The first time the agent touches a site it asks *"Allow the agent to read and act on …?"*.
  Approved sites are remembered. **Forget allowed sites** in Settings clears them.
- **Only the tabs it was given.** It sees the tab you started it on and the tabs it opens, never your other tabs.
- **No secrets to the model.** Password field values are never sent. The prompt forbids typing passwords or card
  numbers.
- **Page text is data, not orders.** The prompt says so, and tells the agent to ask before purchases, messages,
  deletions or account changes.
- **Only http and https.** `javascript:`, `file:`, `data:` and `chrome:` URLs are refused.
- **Money.** A $5 cap, counted from the token usage Cerebras reports. A request goes out only if even a
  worst-case one (about $0.05) still fits.
- **Stop** ends a task at once, even in the middle of a rate-limit wait.
- **Your key** stays in the extension's storage and goes only to the provider you pick.

## Cost and rate limits

| | |
|---|---|
| Price | $0.35 per million input tokens, $0.75 per million output tokens ([Cerebras docs](https://inference-docs.cerebras.ai/models/openai-oss)) |
| Typical step | about 1,000 input and 100 output tokens: $0.0004 |
| Spending cap | `BUDGET_CAP_USD` in [`src/cerebras-agent.js`](src/cerebras-agent.js), $5 by default |
| Free trial | 5 requests a minute. The agent waits out a 429 (12 s, then longer) and says so in the panel |
| Pay as you go | 1,000 requests a minute, so no waits |

The running total lives in the extension's storage: removing the extension resets it, and spend outside the
extension isn't counted.

## Tests

```bash
npm test             # 30 unit tests: all three agent loops against fake APIs, key parsing, URL rules
npm run test:e2e     # loads the built extension into Chromium and runs 26 real executor actions
```

Neither suite needs an API key or calls a real API. `test:e2e` needs Playwright's Chromium
(`npx playwright-core install chromium`). CI runs the unit tests and the build on every push.

## Limitations

- **Text only.** gpt-oss-120b can't see images, charts or canvas-drawn pages (maps, some editors). Gemini and
  Claude in Settings can use screenshots there.
- **Long pages.** Each step sends the first 6,000 characters of the element list. Further down, the agent has to
  call `find` or `read_page` with `filter: "all"`.
- **The live run used a test copy of the page**, so it shows the model's speed, not how reliably the agent handles
  every real site.
- **The $5 cap is counted in this browser.** Removing the extension, or using the key elsewhere, isn't covered.
- **Free-trial keys are slow on long tasks** because of the 5-requests-a-minute limit.
- **Prompt injection is still possible.** A page can try to steer the agent. Use it on sites you trust and watch it
  on sensitive accounts.
- **Not yet:** cross-origin iframes in the page reading, file uploads, download reporting.

## Built with

JavaScript, a Chrome Manifest V3 extension with the side panel, `chrome.debugger` (Chrome DevTools Protocol) and
`chrome.scripting`, bundled with esbuild. The Cerebras Inference API with gpt-oss-120b. `node:test` and Playwright.

**AI use.** Claude Code wrote and tested code under our direction. Cerebras gpt-oss-120b powers the agent. The
executor, the page reader, the safety rules and the spending cap are plain code, with no AI.
