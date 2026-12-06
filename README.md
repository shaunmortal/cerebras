<h1 align="center">
  <a href="#install-in-2-minutes">
    <img src="media/banner.svg" alt="Browser Agent: your browser, driven at 2,500 tokens a second. A Chrome side-panel agent on Cerebras that reads the page, clicks, types, and shows the speed and cost of every step." width="900">
  </a>
</h1>

<p align="center"><b>Tell it what you want done. It reads the page and does it, in your own Chrome, at Cerebras speed.</b></p>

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

<p align="center"><img src="media/glance.svg" alt="At a glance: 2,500 tokens a second of model speed on a live run, 0.4 to 0.7 seconds per agent step, $0.0011 for a whole task, and a $5 spending cap." width="900"></p>

<p align="center"><a href="#why-cerebras"><img src="media/demo.svg" alt="A live run: the browser on the Cerebras article with the line Founded in 2015 highlighted, and the side panel showing three model calls of 741, 423 and 406 milliseconds at 1,770 to 2,554 tokens a second, the answer, Cerebras Systems was founded in 2015, and a total of $0.0011." width="900"></a></p>

<p align="center">
  <a href="#before-and-after-cerebras">Before / after</a> ·
  <a href="#install-in-2-minutes">Install</a> ·
  <a href="#tasks-to-try">Tasks to try</a> ·
  <a href="#why-cerebras">Why Cerebras</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#safety">Safety</a> ·
  <a href="#cost-and-rate-limits">Cost</a> ·
  <a href="#tests">Tests</a> ·
  <a href="#limitations">Limitations</a>
</p>

---

## Before and after Cerebras

<p align="center"><img src="media/before-after.svg" alt="Before and after Cerebras. Wait per model call: 4 to 20 seconds on Gemini's free tier in the original version, 0.4 to 0.7 seconds on Cerebras. The same 3-step task: about 12 to 60 seconds before, an estimate; 1.6 seconds and $0.0011 after, measured. Before, every old page snapshot and screenshots went to the model; after, text with refs and only the latest snapshot. Before, no speed or cost per step, no spending limit, and a rate limit stopped the task; after, milliseconds, tokens per second and cost on every step, a hard $5 cap, and rate limits are waited out." width="900"></p>

The first version of this extension ran on Gemini's free tier, where its own code notes each model call took
4–20 s. On Cerebras each step takes under a second, and we rebuilt the loop around that speed:
only the latest page snapshot is sent, every step shows its time and cost, and spending is capped.

## Install in 2 minutes

<p align="center"><img src="media/install.svg" alt="Three steps. 1, build: npm install, npm run build. 2, load: chrome://extensions, Load unpacked, pick dist. 3, ask: open any site, type a task in the side panel, press Enter." width="900"></p>

```bash
git clone https://github.com/shaunmortal/cerebras.git && cd cerebras
npm install
cp .env.example .env     # paste your Cerebras key from cloud.cerebras.ai (or later in Settings)
npm run build            # the extension is now in dist/
```

A `dist/` built with a key in `.env` contains that key, so never share it.

## Tasks to try

| Open | Type |
|---|---|
| `wikipedia.org` | Search for Cerebras Systems and tell me the year it was founded. |
| `news.ycombinator.com` | Open the comments of the top story and sum up the first comment in two lines. |
| `github.com/shaunmortal/cerebras` | How many unit tests does this project have? |
| Any long article | Give me the three main points of this page. |

## Why Cerebras

<p align="center"><img src="media/steps.svg" alt="A bar chart of the live run. Step 1, 741 milliseconds at 1,770 tokens a second: typed Cerebras Systems and pressed Enter. Step 2, 423 milliseconds at 2,447 tokens a second: read the article text. Step 3, 406 milliseconds at 2,554 tokens a second: answered, founded in 2015. Total 1.6 seconds and $0.0011." width="900"></p>

An agent waits for the model at every step, so the model's speed is the agent's speed. Measured with the real
agent code on the real Cerebras API, against a test copy of the page.

- **Text, not screenshots:** the page goes to the model as elements with refs, small and fast to read.
- **One snapshot per request:** older page snapshots are cut, so step 20 costs about what step 1 does.
- **Low reasoning effort:** `reasoning_effort: "low"`, with the reasoning sent back each turn as Cerebras asks.

## How it works

<p align="center"><img src="media/how-it-works.svg" alt="A loop of four steps. 1, your instruction in the side panel. 2, read the page: visible elements, each with a stable ref such as ref_12. 3, Cerebras gpt-oss-120b picks the next tool calls in about half a second. 4, act: real clicks and keys through the Chrome DevTools Protocol. A new page snapshot goes back to step 3 until the model answers, with the time, speed and cost of every step." width="900"></p>

<details>
<summary><b>Code map</b></summary>

| Piece | File | Job |
|---|---|---|
| Cerebras agent | [`src/cerebras-agent.js`](src/cerebras-agent.js) | Chat completions with tools, spending cap, 429 waits, speed and cost per step |
| Browser tools | [`src/gemini-agent.js`](src/gemini-agent.js) | The ten ref-based tool declarations the agent can call |
| Executor | [`src/executor.js`](src/executor.js) | Turns tool calls into `chrome.debugger` and `chrome.tabs` actions |
| Page reader | [`src/page.js`](src/page.js) | Runs in the page: element list with refs, find, page text, form filling |
| Side panel | [`src/sidepanel.js`](src/sidepanel.js) | Chat, settings, Stop, site-permission prompts |

</details>

## Safety

<p align="center"><img src="media/safety.svg" alt="Eight safety rules: asks per site; only its own tabs; password fields never reach the model; instructions written on pages are not followed; asks before buying, sending, deleting or changing account settings; only http and https URLs; a $5 spending cap; Stop works at any time, even during a rate-limit wait." width="900"></p>

## Cost and rate limits

| | |
|---|---|
| **Price** | $0.35 / M input tokens, $0.75 / M output tokens ([Cerebras docs](https://inference-docs.cerebras.ai/models/openai-oss)) |
| **Typical step** | about 1,000 input and 100 output tokens: **$0.0004** |
| **Spending cap** | **$5**, `BUDGET_CAP_USD` in [`src/cerebras-agent.js`](src/cerebras-agent.js). Counted in this browser; removing the extension resets it |
| **Free trial** | 5 requests a minute. The agent waits out a 429 and says so in the panel |
| **Pay as you go** | 1,000 requests a minute, no waits |

## Tests

```bash
npm test             # 30 unit tests against fake APIs, no key needed
npm run test:e2e     # loads the built extension into Chromium and runs 26 real browser actions
```

## Limitations

- **Text only:** gpt-oss-120b can't see images, charts or canvas-drawn pages such as maps.
- **Long pages:** each step sends the first 6,000 characters of the element list; past that the agent calls `find`.
- **The live run used a test copy of the page,** so it shows the model's speed, not every real site's reliability.
- **Prompt injection is still possible:** use it on sites you trust and watch it on sensitive accounts.
- **Not yet:** cross-origin iframes, file uploads, download reporting.

## Built with

<p>
  <img src="https://img.shields.io/badge/Cerebras-gpt--oss--120b-f05a28" alt="Cerebras gpt-oss-120b">
  <img src="https://img.shields.io/badge/Chrome-Manifest_V3-2b2e3a" alt="Chrome Manifest V3">
  <img src="https://img.shields.io/badge/Chrome-DevTools_Protocol-2b2e3a" alt="Chrome DevTools Protocol">
  <img src="https://img.shields.io/badge/JavaScript-ES_modules-2b2e3a" alt="JavaScript">
  <img src="https://img.shields.io/badge/esbuild-bundler-2b2e3a" alt="esbuild">
  <img src="https://img.shields.io/badge/tests-node:test_%C2%B7_Playwright-2b2e3a" alt="node:test and Playwright">
</p>
