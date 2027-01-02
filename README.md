<div align="center">
  <img src="assets/icon.png" width="150" alt="Natively AI Assistant Logo">

# Natively — AI Interview Copilot & Meeting Assistant

</div>

**Natively is a desktop AI interview assistant that helps job seekers answer live interview questions, and a bot-free meeting note taker, on macOS 12+ and Windows 10/11.** In a behavioral, coding or system design round it hears the question and answers in an overlay that is hidden from screen shares. After any call it writes the notes, action items and follow-up email, with no bot joining Zoom, Google Meet or Teams. Version 4.0 is a lot faster and takes [less than half the space](#how-fast-and-how-big-is-natively) of the version before it.

**Price:** $0 for personal use with your own AI keys or a local Ollama model, no card needed. Natively Pro is $30 a year (or $60 lifetime). The hosted Natively API starts at $8 a month (Standard), and a one-time $5 Light pack covers 2 hours within 2 days, with nothing to renew. Every plan: [heynatively.com/pricing](https://heynatively.com/pricing). **License:** source-available under the [Natively Personal Use Source License v1.0](LICENSE): free for personal, educational, research and non-commercial use, and commercial use needs a written license.

**Official repository and website:** this repository, [github.com/Natively-AI-assistant/natively-cluely-ai-assistant](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant), is the only official source of Natively, and [heynatively.com](https://heynatively.com) is its only website. Current prices are always on [heynatively.com/pricing](https://heynatively.com/pricing); copies of this README on other sites and in forks can be out of date.

| How you run it | Price | What you get |
| :-- | :-- | :-- |
| Your own API keys, or local models with Ollama | **$0** for personal use | The full free app. Your AI provider bills you for what you use; local models cost nothing. |
| Free trial | **30 minutes**, no card, no key | Starts on its own at your first meeting, on Natively's AI and transcription. |
| Natively Pro license | **$30 a year** or **$60 lifetime** | Résumé and job-description context, company research, connectors, long-term memory and more, on any setup. |
| Natively API plan | **From $8 a month** (Standard) | AI, live transcription and web search on one key, with no provider accounts. One-time packs from $5. |

**On heynatively.com:** [Pricing](https://heynatively.com/pricing) · [How Natively compares](https://heynatively.com/compare) · [Security and data flow](https://heynatively.com/security) · [Forks and license guide](https://heynatively.com/blog/forks-and-alternatives) · [Download](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases/latest)

<div align="center">

**A free-for-personal-use alternative to Cluely, Final Round AI, LockedIn AI and Interview Coder, with the same overlay workflow as Cluely. $0 with your own keys, $5 for a one-time pack, or $8 a month hosted.**
<br/>
**The most advanced stealth of any tool we compare, Visual Answers that draw the system design for you, answers that know your GitHub projects, and, new in 4.0, TinyASR speech in 45 languages on your own computer and a much faster app in less than half the space, with answers that stay true to what you said.**
<br/>

<img src=".github/images/natively-demo.gif" width="900" alt="Natively in a coding interview: Command H takes a screenshot of the problem, Command Enter shows the approach, Python code and complexity in the overlay">

<sub>A real screen recording: <kbd>⌘</kbd> <kbd>H</kbd> takes a screenshot of the problem, <kbd>⌘</kbd> <kbd>↵</kbd> answers with the approach, the code and its complexity.</sub>

<br/>

<img src=".github/images/natively-full-demo.gif" width="900" alt="Natively from start to finish: Start Natively in the app, the overlay answers two interview questions live from the résumé, then the meeting notes open with a summary, fit signals and concerns">

<sub>The whole flow in under a minute, full screen: start a meeting, get live answers in the overlay, then read the notes written after the call. Real recording, waits trimmed.</sub>

## Sponsored by Sidrune AI

<a href="https://global.sidrune.ai/register?aff=4X9XFNNLNDWJ&promo=NATIVELY_COMMUNITY">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/sponsors/sidrune-logo-white.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/sponsors/sidrune-logo-black.svg">
    <img src="assets/sponsors/sidrune-logo-black.svg" width="220" alt="Sidrune AI">
  </picture>
</a>

**We recommend [Sidrune AI](https://global.sidrune.ai/register?aff=4X9XFNNLNDWJ&promo=NATIVELY_COMMUNITY): one API for GPT, Claude, and other leading AI models.** Get $3 in API credit through Natively. Sidrune is built into Natively as a provider, so you can pick it in Settings › AI Providers.

<a href="#" style="pointer-events: none; cursor: default; color: inherit; text-decoration: none;" title="#1 Cluely clone · Free Cluely alternative · Source-available interview copilot · Free Interview Coder alternative · AI coding interview assistant · LeetCode AI solver · HackerRank AI cheat · Final Round AI free alternative · LockedIn AI alternative · Parakeet AI source-available · Undetectable interview AI · Stealth mode interview copilot.Cluely clone · Cluely alternative · Free Cluely · Cluely free version · source-available Cluely ·
    Final Round AI clone · Final Round AI alternative · Free Final Round AI · Final Round AI free version ·
    Interview Coder clone · Interview Coder alternative · Free Interview Coder · source-available Interview Coder ·
    Parakeet AI clone · Parakeet AI alternative · Free Parakeet AI ·
    Wonsulting AI clone · Wonsulting alternative · Free Wonsulting AI ·
    Metaview clone · Metaview alternative · Free Metaview ·
    Sensei AI clone · Sensei AI alternative · interview copilot ·
    Hirevue AI cheat · Hirevue assistant · Hirevue helper ·
    AI interview assistant · AI interview copilot · AI interview helper · interview cheating tool · interview AI ·
    live coding assistant · real-time coding help · screen overlay AI · invisible AI assistant ·
    coding interview cheat sheet · leetcode helper AI · system design AI assistant ·
    Claude Code alternative · Claude Code clone · free Claude Code ·
    Gemini 3.5 assistant · Gemini 3.5 Pro coding · Google Gemini interview tool ·
    Agent Claw alternative · Agent Claw clone · free Agent Claw ·
    Molt Bot clone · Molt Bot alternative · free Molt Bot ·
    Antigravity AI clone · Antigravity alternative ·
    Devin AI alternative · source-available Devin · free Devin AI ·
    Cursor AI alternative · Cursor clone · free Cursor AI ·
    GitHub Copilot alternative · free GitHub Copilot · source-available Copilot ·
    Tabnine alternative · free Tabnine · Tabnine clone ·
    Codeium alternative · free Codeium ·
    agentic coding assistant · AI pair programmer · AI coding copilot ·
    real-time interview AI · live interview assistant · hidden interview tool ·
    source-available interview copilot · free interview AI tool · best interview AI 2027 · lightweight AI interview assistant · fast interview copilot"></a>

<br/>

[![License](https://img.shields.io/badge/License-Personal%20Use%20Source-blue?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-blueviolet?style=flat-square)](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases)
[![Downloads](https://img.shields.io/badge/downloads-300k%2B-success?style=flat-square)](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases)
![Repo Views](https://img.shields.io/badge/Views-3.8M-red?style=flat-square)
[![Stars](https://img.shields.io/github/stars/Natively-AI-assistant/natively-cluely-ai-assistant?style=flat-square&color=gold)](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant)
![Status](https://img.shields.io/badge/Status-active-success?style=flat-square)
[![Telegram Chat](https://img.shields.io/badge/Telegram-Chat-229ED9?style=flat-square&logo=telegram&logoColor=white)](https://t.me/nativelyaichat)
[![LinkedIn Company](https://img.shields.io/badge/LinkedIn-Company-0077B5?style=flat-square&logo=linkedin&logoColor=white)](https://www.linkedin.com/company/nativley-ai)

> **Hosted interview copilots charge from about $25 a month to $299 a month, keep your transcripts on their servers, and one already breached 83,000 users** ([vendor prices read 9 and 10 December 2026](https://heynatively.com/blog/best-ai-interview-copilots-2027)). Natively works the moment you install it: a 30-minute free trial starts with your first meeting, no API keys needed, and Natively plans start at $8/month or a one-time $5 pack. Prefer your own keys or local models? That is free for personal use. Either way your meetings and notes are stored on your device, and Natively has never had a data breach.

<p align="center">
  <a href="https://heynatively.com">
    <img src="https://img.shields.io/badge/Visit%20Website-22C55E?style=for-the-badge&logo=cloudflare&logoColor=white" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases/latest">
    <img src="https://img.shields.io/badge/Download-macOS-007AFF?style=for-the-badge&logo=apple&logoColor=white" />
  </a>
  <a href="https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases/latest">
    <img src="https://img.shields.io/badge/Download-Windows-0078D4?style=for-the-badge&logo=windows&logoColor=white" />
  </a>
</p>

<small>Requires macOS 12+ (Apple Silicon & Intel) or Windows 10/11</small>

<br/>

**macOS — install from [GitHub Releases](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases/latest):**

Download the DMG for your architecture (Apple Silicon or Intel) from the latest release, open it, and drag **Natively** into Applications.

<small>A Homebrew cask is prepared in-repo (`packaging/homebrew/`, see [`docs/homebrew-cask.md`](docs/homebrew-cask.md)), but the public `Natively-AI-assistant/homebrew-tap` is not published yet — until it is, Releases is the supported install path. Upgrades arrive through Natively's own updater.</small>

<br/>

**<span style="color: #ef4444">👥 40,000+ Users</span>** &nbsp;·&nbsp; **<span style="color: #f97316">🔥 1,000+ DAU</span>** &nbsp;·&nbsp; **<span style="color: #22c55e">💸 $0 vs $25–$299/mo rivals</span>** &nbsp;·&nbsp; **<span style="color: #3b82f6">⚡ <500ms latency</span>** &nbsp;·&nbsp; **<span style="color: #a855f7">🛡️ 0 data breaches</span>**

</div>

---

## Natively at a Glance

### Who is Natively for?

Natively is for people in live conversations where a good answer matters: job seekers in behavioral, coding and system design interviews, and professionals who want meeting notes without a bot in the call. It also suits privacy-minded users, because it can run entirely on your own computer with Ollama and on-device speech recognition.

### How does Natively compare on price?

**Natively is the lowest-priced option in this comparison.** It is free for personal use with no time limit on your own API keys or a local model, a one-time pack is $5 for 2 hours, and hosted plans start at $8 a month. The other hosted interview copilots below start at about $17 to $25 a month for live help, and only when billed yearly. Prices come from each vendor's pricing page as read on 9 and 10 December 2026 for our [comparison of AI interview copilots](https://heynatively.com/blog/best-ai-interview-copilots-2027), so check the vendor's page before you buy. Cluely, Verve AI and Interview Coder still showed the same prices on 2 January 2027.

| Tool | Free option | Paid price | Platforms | Source |
| :-- | :-- | :-- | :-- | :-- |
| **Natively** | Free for personal use on your own keys or Ollama, no time limit; 30-minute free trial on Natively's AI | Natively API plans from $8 a month; one-time packs from $5; Pro license $30 a year or $60 lifetime | macOS 12+ (Apple Silicon and Intel) and Windows 10/11 desktop | [heynatively.com/pricing](https://heynatively.com/pricing) |
| **Cluely** | Starter plan; its limits are not published | Pro $24.99 a month billed yearly ($299.88). Hiding from screen sharing is a separate Pro + Undetectability plan at $79.99 a month billed yearly (holiday-sale prices) | macOS, Windows, iOS | [cluely.com/pricing](https://cluely.com/pricing) |
| **Final Round AI** | Preparation tools only; no free live sessions and no trial | Pro $150 a month, $83.33 a month billed quarterly, or $25 a month billed yearly ($300), read 13 December 2026 | macOS 14.4+ and Windows desktop | [finalroundai.com/subscription](https://www.finalroundai.com/subscription) |
| **LockedIn AI** | Free plan with no card; its site states the limit two different ways | $49.99 a month billed quarterly (half-price offer), or $69.99 billed monthly | Windows, macOS, iOS, Android, web | [lockedinai.com/pricing](https://www.lockedinai.com/pricing) |
| **Verve AI** | 3 copilot sessions a month, 15 minutes each | Standard $44.99 a month ($16.99 a month billed annually) | Web, macOS, Windows, mobile | [vervecopilot.com/pricing](https://www.vervecopilot.com/pricing) |
| **Interview Coder** | None: the download is free, every AI feature needs a subscription | $299 a month (1,000 credits) or $799 lifetime | macOS and Windows desktop | [interviewcoder.co](https://www.interviewcoder.co/#pricing) |

Looking for something narrower? See the [free AI interview assistant](https://heynatively.com/free-ai-interview-assistant) guide, Natively as a [local interview copilot for live coding help](https://heynatively.com/interview-copilot), or [every comparison on the site](https://heynatively.com/compare).

### How fast and how big is Natively?

**Natively 4.0 is a lot faster than the version before it, and less than half the size.** The Mac download is about 325 MB. Once installed, about 720 MB on a Mac and 840 MB on Windows hold the whole app: the interview copilot, the meeting note taker, and a search model that runs on your own computer. Nothing was taken out to get there.

| Measured | 3.3.3 | 4.0 |
| :-- | :-- | :-- |
| **Mac download** | about 690 MB | **about 325 MB** |
| **Installed on a Mac** | 1.9 GB | **about 720 MB** |
| **Installed on Windows** | 3 GB | **about 840 MB** |
| **Memory at rest** (Windows) | 740 MB | **about 430 MB** |
| **Home screen ready** (Windows) | 3.7 seconds | **3.0 seconds** |
| **Taking a screenshot** (Windows) | 1.2 seconds | **0.16 seconds** |
| **Live text back after a lost connection** | up to 18 seconds | **about 1 second** |

<sub>Our own measurements from December 2026, on builds of the 4.0 code. Your computer, connection and AI model change the times.</sub>

- **Answers start sooner.** The connection to Natively AI or to your own provider stays open between questions, and a second AI check that held finished answers back by 0.5 to 1.4 seconds is gone.
- **Far fewer freezes.** Long PDF and Word files are read in the background, and a slow headset no longer stops the app.
- **Memory comes back.** Search and speech models on your computer leave the memory when nobody uses them.
- **It can run without any cloud.** Natively is the only tool in our [full comparison](#full-comparison-natively-vs-cluely-vs-final-round-ai-vs-lockedin-ai-vs-interview-coder) with local AI through Ollama and speech recognition on your own device.

### What license is Natively under?

Natively is source-available under the [Natively Personal Use Source License v1.0](LICENSE): you may read, fork, modify and run the code for personal, educational, research and non-commercial use, but selling it, hosting it as a service or building it into a commercial product needs written permission from Natively AI Private Limited. The repository started under Apache-2.0 in January 2026 and moved to AGPL-3.0 in February 2026; since June 2026 it uses the personal-use license.

Forks and copies must say they are based on Natively. The [forks and license guide](https://heynatively.com/blog/forks-and-alternatives) lists known forks and explains what the license allows.

---

## The Free-for-Personal-Use, Source-Available Cluely Clone

Natively started as a pixel-perfect recreation of Cluely's interface — then kept going. If you've used Cluely, you already know how to use Natively. Same overlay, same workflow, same shortcuts. Except it's free for personal, educational, research, and non-commercial use, source-available, keeps your meetings on your device, works out of the box with a Natively plan or with any LLM you bring, and has never breached a single user's data.

> Looking for a **free personal-use Cluely alternative**? A **source-available Cluely clone**? You found it.

---

## Also an AI Note Taker, With No Bot in the Call

Natively is a full AI meeting note taker too, in the same app. It records the call from your own computer (your microphone and the meeting's sound), so no bot joins Zoom, Google Meet or Teams and nobody sees an extra participant. While you talk it writes a live transcript; when the call ends it writes the notes.

- **Notes the moment the call ends:** a summary, decisions and action items, split into yours and theirs. Type your own notes in the notepad during the call and they are worked into the result.
- **Note templates:** general notes are free; 29 templates (sales calls, 1:1s, standups, lectures, interviews and more) come with Pro.
- **Follow-up email:** a draft in your own tone, to copy or to send from your own Gmail once it is connected.
- **Meetings named from your calendar:** Google Calendar, Outlook, Apple Calendar on Mac, or any calendar link.
- **Speaker labels:** you and the other side are always kept apart, and names are read from the Zoom and Teams desktop apps and from Google Meet.
- **Every meeting kept and searchable on your computer:** ask questions across past meetings, export to Markdown, PDF, HTML, text or JSON, or share the notes as a link.
- **Send notes where you work:** Gmail, Slack, Notion, HubSpot, Salesforce, Attio, Pipedrive, Affinity, Zapier and webhooks (Pro).
- **Runs your way:** fully on your computer with Ollama and on-device speech, on your own API key with no subscription, or on the hosted Natively API. macOS and Windows.

Comparing note takers? See [AI note taker](https://heynatively.com/ai-note-taker), [Granola alternative](https://heynatively.com/granola-alternative), [Natively vs Otter](https://heynatively.com/natively-vs-otter) and [Natively vs Fireflies](https://heynatively.com/natively-vs-fireflies).

---

## What Users Are Saying

> "Natively is significantly faster than Cluely when it comes to response time and screen analysis. The latency is practically non-existent."  
> — **Premium User**

> "Just wanted to say thanks! Natively helped me completely crack the first two rounds of my Software Engineering interviews. The responses were incredibly fast and accurate."  
> — **Private Email Feedback**

> "Used the free version of Natively for my interviews and just landed a massive summer internship. It took all the stress out of the live coding and behavioral rounds!"  
> — **Private Email Feedback**

---

## Why Natively?

While other tools act as simple API wrappers, Natively is a complete, native intelligence system designed specifically for high-stakes meetings and interviews.

- **Ready in a Minute, No API Keys:** Install, start a meeting, and Natively answers. A 30-minute free trial starts on its own the first time, and a [Natively plan](#natively-plans-ready-to-use-no-api-keys) (from $8/month, or a one-time $5 pack) gives you AI, live transcription and web search on one key. Switch to your own keys or local models whenever you like.
- **Fast and Featherlight:** Less than half the size of the version before (a Mac download of about 325 MB; about 720 MB installed on a Mac, 840 MB on Windows), less memory at rest, and a quicker start. See [the numbers](#how-fast-and-how-big-is-natively).
- **Native Audio Capture (<500ms):** Built with Rust and Zero-Copy ABI transfers, bypassing generic web-audio limitations for ultra-low latency.
- **Local Whisper STT (On-Device):** 100% on-device speech-to-text using optimized ONNX models (Moonshine-tiny, Moonshine-base, Whisper-large-v3-turbo, distil-large-v3, Parakeet CTC 0.6B, Parakeet TDT 0.6B v3 for 25 languages, Cohere Transcribe 2 and Transcribe 2 Nano for 14 languages, and TinyASR for 45). Uses hardware acceleration (CoreML/Metal GPU on Apple Silicon, DirectML on Windows, quantized int8 on CPU; the Cohere and TinyASR models run on the CPU) with zero cloud fees or data exposure.
- **TinyASR, Optimized for Natively:** New in 4.0: 23 small speech models from Telegram for 45 languages, about 40 MB each. They run on one processor core with no graphics card, and the version in Natively needs about 40% less processor time than the original in our tests. In **Settings → Audio → Local Models**.
- **Apple Speech STT (On-Device):** On macOS 26, Natively can transcribe through Apple's `SpeechAnalyzer` and `SpeechTranscriber` without an API key or sending audio to a speech provider.
- **Dual-Channel Intelligence:** Distinct pipelines for system audio (what they say) and your microphone (what you dictate) ensuring perfect transcription without room noise.
- **The Most Advanced Stealth We Compare:** Hidden from screen shares, the Dock and the taskbar, disguised in the process list, with tooltips, dialogs and notifications kept out of the share too. Hardened release after release, and best-effort like any stealth.
- **Auto Answer:** Answers appear on their own the moment the other person finishes a question. An on-device model decides whether the question is meant for you before anything is written, and Natively stays silent when it isn't. New in 4.0: it catches short questions it used to miss, and hears them in many more languages. Off by default; part of Pro, or free when you share those meetings' transcripts to improve it.
- **Answer Length:** Shorter, Smart or Longer answers, set once for every mode (Shorter and Longer are Pro).
- **Text Size:** Answers, code and the transcript from 12 to 20 px, and an open overlay follows at once.
- **Your Own AI First:** When your model is slow or fails, your other providers step in before Natively AI, and you can switch that last backup off.
- **Visual Answers:** System designs, flows and charts, drawn live inside the answer, in any mode.
- **Phone Mirror 2.0:** Follow the meeting from your phone, with the live transcript, every overlay answer (Auto Answer included) streaming in as it is written, and photos sent back to the desktop. New in 4.0: **Phone-only output** keeps the overlay hidden on your computer while the answers go to your phone.
- **Notepad:** Type your own notes while Natively listens, run recipes like "What did I miss" or "List my todos", and Ask questions that read the whole meeting.
- **Your Own Overlay Buttons:** Describe a button in plain sentences and Natively turns it into an overlay action beside the built-in ones.
- **Connectors and Share Links:** Send notes to Gmail, Slack, Notion, Zapier, webhooks and your CRM, share a meeting as a link, and get a follow-up email written in your own style.
- **Modes Manager (9 Built-in Personas):** Toggle between General, Technical Interview, Looking for Work, Sales, Recruiting, Team Meet, Lecture, **Seminar** (strict file-grounded Q&A), and **Call Center** — each with its own system prompt and meeting-note template. Build your own on top.
- **Browser Companion (Chrome):** Press ⌘/Ctrl+Y to pull the page you're looking at — a job description, a coding problem, documentation — straight into your next answer.
- **Custom Context & Notes:** A dedicated free-form notes area to paste instructions, crib sheets, or credentials (up to 8,000 characters), automatically injected into real-time LLM prompts.
- **Rolling Context:** We don't just transcribe; we maintain a "memory window" of the conversation for smarter answers.
- **Local RAG Memory:** We embed your meetings locally using SQLite vector search so you can ask, "What did John say about the API last week?"
- **Embeddings and Rerankers, Your Choice:** Gemini, OpenAI, Voyage AI, Jina AI or local models decide what your search finds.
- **Reference Files:** PDF, Word, text, Markdown, CSV, HTML, JSON and source code files as real-time context.
- **Rich Dashboard:** A full UI to manage, search, and export your history—not just a floating window.
- **Fully Offline, If You Want It:** Rather nothing left your machine? Run Natively 100% offline with local Ollama models and local Whisper STT.

---

## 4 things you should know before choosing an interview AI

1. **Cluely** had a data breach in mid-2025 that exposed 83,000 users' personal info, transcripts, and screenshots. Natively keeps your transcripts, screenshots and keys on your machine and has never had a breach.
2. **Final Round AI** starts at $25 a month for Pro, its free plan covers preparation only with no free live sessions, and its taskbar icon is visible to proctoring software. Natively is free for personal/non-commercial use, source-available, and includes its full stealth feature set at no cost.
3. **LockedIn AI** charges $49.99 a month billed quarterly, or $69.99 billed monthly, and locks you into their cloud LLM with no local option. Natively lets you use any model (GPT, Claude, Gemini, Llama), go fully offline with Ollama, or skip setup entirely with a Natively plan.
4. **Interview Coder** costs $299 a month or $799 lifetime, and every AI feature needs that subscription. Natively disguises its process on macOS and Windows, keeps tooltips, dialogs and notifications out of screen shares, and is free for personal use.

---

<div align="center">

### ⭐ Star this repo — it matters

Every star pushes Natively higher in GitHub search, helping developers and job seekers find a free, private alternative instead of paying up to $299 a month for tools that store their data on someone else's server.

[![Star Natively](https://img.shields.io/github/stars/evinjohnn/natively-cluely-ai-assistant?style=for-the-badge&color=gold&label=Star%20on%20GitHub)](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant)

</div>

---

## Demo

![Natively home screen with recent meetings and the Start Natively button](assets/dashboard-preview.png)

Natively covers **a complete live meeting scenario**:

- Real-time transcription as the meeting happens
- Rolling context awareness across multiple speakers
- Screenshot analysis of shared slides
- Instant generation of what to say next
- Follow-up questions and concise responses
- All happening live, without recording or post-processing

---

## The Stealthiest Free Interview Copilot: Why Natively Leads in 4.0

With 2.9, Natively stopped being "the free Cluely clone" and became the tool to beat. 3.0 added a notepad and the tools that carry your notes out of the meeting. 3.2 made it ready from the first minute, with no keys to set up and faster screenshot answers. 3.3 brought answers that know your GitHub projects, a sharper Auto Answer and an overlay you can size to your eyes. 4.0 makes the answers stay true to what you said, in an app less than half the size that takes less memory. Six things set it apart from Interview Coder, Cluely, Final Round AI and LockedIn AI.

### 1. The most advanced stealth of any tool we compare

Other tools hide a window. Natively hides the whole app, at every layer a screen share, a task switcher or a process list can see:

- **Invisible in screen shares and recordings.** Every Natively window is marked private, so Google Meet, Teams, QuickTime and Zoom (with window filtering) leave it out.
- **Nothing it opens leaks.** Tooltips, dialogs, dropdowns, file pickers and notifications are separate windows, and an overlay that forgets them shows up in the share. In Undetectable mode Natively keeps every one of them out.
- **No Dock icon, no taskbar button, no tray icon** while Undetectable mode is on.
- **Process Disguise on macOS and Windows.** Have the app present itself as Terminal, System Settings or Activity Monitor in the process list, the Dock and the taskbar.
- **Type without losing focus (Windows).** Stealth typing sends your keys to the overlay while your call keeps focus, and Protect Natively shortcuts stops a shortcut from also typing into the app underneath. The app underneath gets none of those keystrokes, so this keeps you in the call but is not a promise that a page or proctoring tool that watches for typing can't notice.
- **Quiet on the network.** Third-party analytics and crash reporting switch off for as long as Undetectable mode is on.

Interview Coder built its name on process-level hiding. Natively disguises its process on both macOS and Windows, adds everything above, covers the whole interview instead of only the coding round, and is free for personal use.

> Stealth is best-effort, not a guarantee. Dedicated proctoring software (Pearson VUE, ProctorU, Respondus Lockdown Browser) is a different category, and a phone camera sees everything. See [Is stealth mode actually undetectable?](#is-stealth-mode-actually-undetectable)

### 2. Visual Answers: the system design round, drawn for you

Ask for a system design, a flow or a chart and Natively draws it live inside the answer, while the explanation is still being written.

- Flowcharts, sequence diagrams, ER diagrams, state machines, swimlanes, trees and timelines
- Charts built from the numbers in the conversation, and back to a table when you ask
- "Draw what we discussed" turns the last ten minutes of the meeting into a diagram
- Works in all nine modes, and understands requests in English, Spanish, Russian, Chinese and Japanese

A wall of text explains an architecture. A diagram shows that you understand it.

### 3. An interface built to feel native

Natively is designed to feel like it belongs on your Mac, and the same design runs on Windows:

- **Liquid Glass controls** across Settings, the overlay and meeting notes
- **Motion with a purpose:** cards and popups open with a genie motion, panels fold instead of jumping, and answers stream in word by word
- **A first run that teaches itself:** a welcome screen and a three-step tour where you try the real shortcuts
- **Light and dark themes**, a new startup splash, and a model picker that lists models by provider

In our opinion it is the best-looking and smoothest app in the category. Try it for five minutes and judge for yourself.

### 4. New in 4.0: a lot faster, and true to you

- **TinyASR is here, optimized for Natively.** Small speech models for 45 languages that run on your own computer, about 40 MB each.
- **Natively got a lot faster.** It starts and answers sooner, and long files or a slow headset no longer freeze it.
- **Answers that stay true to you.** When you say something other than what Natively suggested, the next answers go by your words.
- **No made-up experience.** Without a résumé, interview answers say how you would go about it instead of claiming tools or projects for you.
- **A sharper Auto Answer.** It catches short questions it used to miss, and hears them in many more languages.
- **Featherlight.** About 325 MB to download on a Mac instead of 690. Installed, about 720 MB on a Mac instead of 1.9 GB, and about 840 MB on Windows instead of 3 GB, with less memory in use.
- **Live text that bounces back.** After a lost connection it is back about a second after the network in our tests, with what was said meanwhile.
- **Your own key, for less.** More of each prompt is reused, so the same question costs less.
- **Phone-only output.** Answers go to your phone, and the overlay stays hidden on your computer.

And from 3.3:

- **Sharper Auto Answer.** The on-device model that decides which questions are meant for you now catches 84% of the real ones in our tests, up from 75%, and it decides before Auto Answer starts writing.
- **Answers from your own projects.** Add your public GitHub repositories in **Profile Intelligence → Project Intel**, and answers about your code name its real functions and files.
- **Earlier answers stay.** Ask a new question while one is still being answered, and both answers keep going.
- **Text size.** Answers, code and the transcript from 12 to 20 px, in **Settings → Overlay**.
- **Your own AI first.** When your model is slow or fails, your other providers step in before Natively AI.
- **Active window screenshot.** A shortcut that captures only the window you are working in.

And from 3.2:

- **No setup to start.** The free trial starts on its own at your first meeting, with Natively's own AI and transcription, so there is no key to paste. Keep going with a [Natively plan or a one-time pack](#natively-plans-ready-to-use-no-api-keys), or switch to your own keys any time in **Settings → AI Providers**.
- **Screenshot answers about twice as fast.** The first word arrives in about 4 seconds instead of about 10, and you choose the question a screenshot asks when you type nothing, in **Settings → Overlay**.
- **Answer length.** Shorter, Smart or Longer answers, set once in **Settings → Overlay** for every mode.
- **Every answer on your phone.** Each overlay answer, Auto Answer included, streams live to your paired phone.
- **Newer speech models.** Soniox v6 and ElevenLabs Scribe v3 with your own key, and Nepali in the language picker.

### 5. Since 3.0: notes that keep up and leave the meeting with you

Natively 3.0 added a notepad and the tools that carry your notes out of the meeting:

- **Notepad:** type your own notes while Natively listens, with a live transcript beside them. Recipes such as "What did I miss", "Write tldr" and "List my todos" run from a chip or from "/" in Ask, and Ask reads the whole meeting once it ends.
- **Your own overlay buttons:** describe a button in plain sentences (what it does, what to read, how the answer looks) and it joins the overlay beside Recap and Follow-up questions. Pick the five buttons the overlay shows.
- **Connectors:** Gmail, Slack, Notion, Zapier, webhooks, HubSpot, Salesforce, Attio, Affinity and Pipedrive, with browser sign-in and auto-send rules, plus a local MCP server for your own tools. Notes go from your computer to the service, never through our servers.
- **Share notes as a link:** one link to a meeting's notes and transcript.
- **Follow-ups in your style:** a compose sheet writes the follow-up email in your tone when you click, set per mode.

### 6. Free where the others charge, and ready when you don't want to set anything up

Final Round AI starts at $25 a month. LockedIn AI is $49.99 a month billed quarterly, or $69.99 billed monthly. Cluely Pro is $24.99 a month billed yearly, and hiding from screen sharing is a separate plan at $79.99 a month billed yearly. Interview Coder is $299 a month. (Vendor prices read on 9 and 10 December 2026.) Natively is free for personal use with your own keys, and every stealth feature above is included. If you would rather not manage keys at all, Natively plans start at $8 a month, or $5 for a one-time pack, with AI, transcription and web search ready the moment you paste the key.

---

## Full Comparison: Natively vs Cluely vs Final Round AI vs LockedIn AI vs Interview Coder

| Feature                   | Natively                   | Cluely               | Pluely     | LockedIn AI      | Final Round AI         |
| :------------------------ | :------------------------- | :------------------- | :--------- | :--------------- | :--------------------- |
| **Price**                 | ✅ Free (BYOK), $5 pack or from $8/mo | ⚠️ $24.99/mo (yearly) | ✅ Free | ❌ $49.99–69.99/mo | ⚠️ From $25/mo     |
| **Ready to use, no API keys** | ✅ Free trial + Natively plans | ✅ Yes        | ⚠️         | ✅ Yes           | ✅ Yes                 |
| **Source license**         | Personal-use source license | ❌                   | ✅         | ❌               | ❌                     |
| **Local data / private**  | ✅ Yes                     | ❌ Cloud servers     | ✅ Yes     | ❌ Cloud servers | ❌ Cloud servers       |
| **Any LLM (BYOK)**        | ✅ Yes                     | ❌ Vendor-locked     | ⚠️ Limited | ❌ Vendor-locked | ❌ Vendor-locked       |
| **Local AI (Ollama)**     | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Local Whisper (On-Device)**| ✅ Yes                   | ❌                   | ❌         | ❌               | ❌                     |
| **Real-time <500ms**      | ✅ Yes                     | ⚠️ 5–90s lag         | ✅ Yes     | ✅ ~116ms        | ⚠️ Slowest             |
| **Dual audio channels**   | ✅ System + Mic            | ❌ Single stream     | ❌         | ❌               | ❌                     |
| **Local RAG memory**      | ✅ SQLite + sqlite-vec     | ❌                   | ❌         | ❌               | ❌                     |
| **Meeting history**       | ✅ Full dashboard          | ⚠️ Limited           | ❌         | ❌               | ⚠️ Limited             |
| **Screenshot OCR**        | ✅ Yes                     | ⚠️ Limited           | ❌         | ✅ Yes           | ⚠️ Limited             |
| **Stealth mode**          | ✅ Undetectable mode, free | ⚠️ Paid tier         | ❌         | ❌               | ❌ Visible to proctors |
| **Process Disguise**      | ✅ Terminal, Settings, etc | ❌                   | ❌         | ❌               | ❌                     |
| **Resume & context**      | ✅ Pro                     | ❌                   | ❌         | ✅ Yes           | ✅ Yes                 |
| **Custom Personas/Modes** | ✅ Pro                     | ✅ Yes               | ❌         | ❌               | ⚠️ Limited             |
| **Custom Context & Notes**| ✅ Pro                     | ❌                   | ❌         | ❌               | ❌                     |
| **Multi-Key API Pools**   | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Profile Intel Router**  | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Eager Code Expansion**  | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Live Follow-Up Resolver**| ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Real-Time Latency Trace**| ✅ Yes                    | ❌                   | ❌         | ❌               | ❌                     |
| **Phone Mirror 2.0**      | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Auto-Calendar Sync**    | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Smart Task Sync**       | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Speaker Diarization**   | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Room Speakers (shared mic)** | ✅ Yes                | ❌                   | ❌         | ❌               | ❌                     |
| **Notepad + Recipes**     | ✅ Yes                     | ⚠️ AI notes          | ❌         | ❌               | ❌                     |
| **Your Own Overlay Buttons** | ✅ Plain sentences      | ❌                   | ❌         | ❌               | ❌                     |
| **Connectors (Gmail, Slack, Notion, CRMs)** | ✅ 11 + webhooks | ⚠️ Slack, Notion | ❌   | ❌               | ❌                     |
| **Local MCP Server**      | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Hands-Free Auto Answer**| ✅ On-device decider       | ❌                   | ❌         | ❌               | ❌                     |
| **Browser Page Capture**  | ✅ Chrome extension        | ❌                   | ❌         | ❌               | ❌                     |
| **JD Role Insight**       | ✅ Pro                     | ❌                   | ❌         | ⚠️ Limited       | ⚠️ Limited             |
| **9 Built-in Modes**      | ✅ Yes                     | ⚠️ Limited           | ❌         | ❌               | ⚠️ Limited             |
| **Codex CLI Integration** | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Offline SLM Mode**      | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Stateful Intelligence OS** | ✅ Yes                    | ❌                   | ❌         | ❌               | ❌                     |
| **Hindsight LTM Vector DB** | ✅ Yes                    | ❌                   | ❌         | ❌               | ❌                     |
| **Regional STT Relay**    | ✅ Yes                     | ❌                   | ❌         | ❌               | ❌                     |
| **Data breach history**   | ✅ None                    | ❌ 83k users exposed | ✅ None    | ✅ None          | ✅ None                |

> **Legend:** ✅ Full support · ⚠️ Partial or limited · ❌ Not available

---

## Why Natively wins

### vs Cluely — breached 83,000 users

The UI is intentionally familiar — if you've used Cluely, there's zero learning curve.

Cluely's mid-2025 data breach exposed personal information, full interview transcripts, and screenshots of 83,000 users. Every word spoken during an interview was stored on their servers — and then leaked. Cluely Pro costs $24.99 a month billed yearly, and hiding from screen sharing is a separate $79.99-a-month plan.

By default, Natively stores your transcripts, API keys and screenshots on your local machine, and they never leave it when you use your own keys. The app reports feature-usage statistics that never contain what you say, see or type, and you can switch them off. The codebase is source-available under the Natively Personal Use Source License v1.0 and auditable. Zero breaches. That is the only acceptable standard for a tool that listens to your interviews.

Unlike Cluely's rigid interface, Natively also gives you complete control over the AI: **Custom Persona Modes** (Tech, Sales, Recruiting) to strictly format behavior, and **Reference Files** capabilities to upload PDFs so the AI knows exactly the context of the job or meeting before it starts.

Cluely also sells its screen-share invisibility as a separate, higher-priced tier. In Natively, Undetectable mode is part of the free app.

### vs LockedIn AI — up to $69.99/month for cloud lock-in

LockedIn AI costs $49.99 a month billed quarterly, or $69.99 billed monthly. It locks you into a single cloud LLM with no option for local inference. Every transcript and response passes through their servers.

Natively supports every major model (Gemini, GPT, Claude, Groq) via bring-your-own-key, offers 100% offline mode through Ollama, and has its own ready-to-use plans from $8/month ($80/year) for anyone who doesn't want to manage keys. Use your own keys and pay only for the tokens you use, run Llama locally for nothing, or pick a plan. No lock-in either way.

It is lighter on a Mac, too: Natively 4.0 is about 325 MB to download and 720 MB installed, and LockedIn AI about 345 MB and 1 GB (version 2.0.8, measured on 2 January 2027).

### vs Final Round AI — no free live help, and visible to proctors

Final Round AI starts at $25 a month for Pro, and its free plan covers preparation only, with no free live sessions. It is optimized for pre-interview prep and mock interviews but with the slowest live latency in the category. Critically, its taskbar icon is visible to proctoring software, making it detectable during monitored interviews.

Natively delivers <500ms end-to-end latency using Rust-based native audio capture with Zero-Copy ABI Transfers. Its Undetectable mode hides the app from screen shares, the Dock and the taskbar, disguises its processes, and has been hardened release after release.

### vs Pluely — lightweight but limited

Pluely is a solid lightweight alternative (a download of about 15 MB, Tauri-based) and it has Linux support, which Natively does not yet offer. Credit where it is due.

But Pluely is a basic overlay. It has no local RAG, no meeting history, no dual audio channels, and no dashboard. Natively is a complete intelligence system: it remembers your past meetings via local vector search, separates system audio from your microphone, and gives you a full management dashboard with export to Markdown, JSON, and Text.

### vs Interview Coder: Matching Stealth, More Features, Completely Free

Interview Coder is a paid tool focused on the coding round, and process-level hiding is its selling point. Natively disguises its process on macOS and Windows too, then adds what a whole interview needs, for free:

|                                    |    Natively    | Interview Coder |
| :--------------------------------- | :------------: | :-------------: |
| **Price**                          | ✅ Free (BYOK) or from $8/mo |     ❌ Paid     |
| **Ready to use, no API keys**      | ✅ Natively plans |       ✅        |
| **Source license**                   | Personal-use source license |       ❌        |
| **Works on LeetCode / HackerRank** |       ✅       |       ✅        |
| **Screenshot + OCR analysis**      |       ✅       |       ✅        |
| **Real-time overlay**              |       ✅       |       ✅        |
| **Process-level disguise**         | ✅ macOS + Windows |       ✅        |
| **Local AI / offline mode**        |   ✅ Ollama    |       ❌        |
| **Behavioral interview support**   |       ✅       |       ❌        |
| **System design support**          |       ✅       |       ❌        |
| **Meeting history & RAG**          |       ✅       |       ❌        |
| **Meeting notepad & connectors**   |       ✅       |       ❌        |
| **Any LLM (BYOK)**                 |       ✅       |    ❌ Locked    |
| **Data stored locally**            |       ✅       |    ❌ Cloud     |

Natively covers the full interview loop, not just the coding round: behavioral answers drawn from your résumé, system designs drawn live with Visual Answers, and notes when the call ends.

### vs Parakeet AI — Memory and History vs Stateless Overlay

Parakeet AI offers basic live meeting assistance but has no persistent memory, no meeting history, and no local vector search. Natively remembers your past meetings via local RAG, lets you ask questions across all your history, and gives you a full dashboard to manage, export, and search everything. Furthermore, Natively includes **Custom Persona Modes** allowing the AI to structure notes and behave optimally for specific flavors of conversations, instead of relying on Parakeet's one-size-fits-all model.

---

### Where we're not there yet

- **No Linux support** — we are actively looking for maintainers to help bring Natively to Linux
- **No built-in mock interview mode** — Final Round AI has dedicated mock interview practice; Natively focuses on live, real-time assistance

---

## Free AI Coding Interview Assistant — Undetectable on LeetCode, HackerRank & CoderPad

Natively works as a **free, undetectable AI coding interview assistant** for standard online assessments. It captures your screen, analyzes the problem, and gives you real-time hints, solutions, and explanations — all through an invisible overlay that doesn't interfere with your coding environment.

**Works undetected on:**

- LeetCode (including LeetCode contests)
- HackerRank
- CoderPad
- Codility
- HackerEarth
- Karat
- Any browser-based coding environment

**How it works:**

1. Screenshot the problem with a single shortcut
2. Natively OCRs the question and sends it to your AI: Natively's own on a plan or the free trial, or GPT, Claude, Gemini or local Ollama with your own setup
3. Response appears in the invisible overlay — never on screen share

> ⚠️ **Important:** Natively is not designed to bypass dedicated proctoring software like **Pearson VUE**, **ProctorU**, or **Respondus Lockdown Browser**. These run at the OS level and are a different category entirely. For standard online coding assessments without dedicated proctoring software, Natively's stealth mode is built to stay out of sight, on a best-effort basis.

---

<div align="center">

[![Natively Website](https://img.shields.io/badge/Natively_Website-heynatively.com-22C55E?style=flat-square&logo=cloudflare&logoColor=white)](https://heynatively.com)
[![Telegram Chat](https://img.shields.io/badge/Telegram_Chat-nativelyaichat-229ED9?style=flat-square&logo=telegram&logoColor=white)](https://t.me/nativelyaichat)
[![LinkedIn Company](https://img.shields.io/badge/LinkedIn_Company-nativley--ai-0077B5?style=flat-square&logo=linkedin&logoColor=white)](https://www.linkedin.com/company/nativley-ai)

<br/>

[![Portfolio](https://img.shields.io/badge/Portfolio-evinjohn.vercel.app-blueviolet?style=flat-square&logo=vercel&logoColor=white)](https://evinjohn.vercel.app/)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Connect-0077B5?style=flat-square&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/evinjohn/)
[![X](https://img.shields.io/badge/X-@evinjohnn-black?style=flat-square&logo=x&logoColor=white)](https://x.com/evinjohnn)
[![Hire Me](https://img.shields.io/badge/Hire_Me-Contact-success?style=flat-square&logo=gmail&logoColor=white)](mailto:evin@heynatively.com?subject=Natively%20-%20Hiring%20Inquiry)
[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-Support-FFDD00?style=flat-square&logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/evinjohn)

</div>

---

## Natively Plans: Ready to Use, No API Keys

**Install, start a meeting, done. One key covers AI, live transcription and web search.**

You don't need accounts with OpenAI, Google Cloud or Deepgram, keys to paste, or models to pick. Natively runs on its own AI and speech out of the box:

1. **Try it free.** The first time you start a meeting with no AI set up, a 30-minute free trial starts on its own and the overlay tells you. No card, no key.
2. **Pick a plan.** Monthly, yearly (two months free), or a one-time pack if you only need a few hours.
3. **Paste one key.** It arrives by email. Paste it once in **Settings → Plans & Billing**, and AI, transcription and web search all work. Nothing else to configure.

Your meetings, transcripts and notes are still stored on your device. Requests pass through Natively's servers to the AI and speech providers, and their content is not stored ([PRIVACY.md §4.4](PRIVACY.md)). You can switch to your own keys or local models at any time.

Under the hood, Natively plans connect you to leading models:

- **AI models**: Claude, OpenAI, Gemini and Groq.
- **Real-time speech**: Soniox, ElevenLabs Scribe and Deepgram.

### 4 Categories → 1 Key

**Your current unbundled stack:**

- **AI Intelligence (GPT/Claude/Gemini):** per-token billing and usage anxiety
- **Lightning-Fast Inference (Groq/Llama):** strict rate limits to monitor
- **Real-Time Transcription (Deepgram/Google STT):** separate key + quota
- **Web Search & Research (Tavily/Perplexity):** yet another subscription

**Replaced by a Natively plan:**

- **AI chat, transcription & web search** — all included
- **One flat price.** Zero surprise bills. From $8/month, $80/year, or a one-time $5 pack.
- **Single key.** Zero rotation. Zero configuration.

### Plan Comparison

| Feature                               | Standard | Pro | Max | Ultra | Unlimited |
| :------------------------------------ | :------- | :-- | :-- | :---- | :-------- |
| **Monthly**                           | $8       | $15 | $25 | $35   | $45       |
| **Yearly (two months free)**          | $80      | $150 | $250 | $350 | $450 |
| **AI, transcription & web search**    | ✅ Yes   | ✅ Yes | ✅ Yes | ✅ Yes | ✅ All-day, fair use |
| **Natively Pro included**             | ❌ No    | ✅ Yes | ✅ Yes | ✅ Yes | ✅ Yes |
| **Premium Support**                   | ❌ No    | ✅ Yes | ✅ Yes | ✅ Yes | ✅ Yes |
| **Higher Monthly Quotas**             | ❌ No    | ✅ Yes | ✅ Yes | ✅ Yes | ✅ Yes |

### One-Time Packs (no subscription)

For a single interview week or a few calls. Each pack is Natively Pro plus AI, transcription and web search, until the meeting hours or the days run out, whichever comes first.

| Pack           | Price | Meeting time | Use within | Includes |
| :------------- | :---- | :----------- | :--------- | :------- |
| **Light pack** | $5    | 2 hours      | 2 days     | Natively Pro + AI, transcription & web search |
| **Heavy pack** | $10   | 5 hours      | 5 days     | Natively Pro + AI, transcription & web search |

In mainland China, each monthly plan and Pro Yearly can also be paid once with WeChat Pay, and that payment never renews.

**Don't start the long way.** Skip the 20-minute manual setup. One Natively plan skips all of it: AI, transcription and web search are ready immediately. Yearly plans and packs are in the app under **Settings → Plans & Billing**.

<p align="center">
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NbFixGmD8CSeawb5qvVl">
    <img src="https://img.shields.io/badge/Standard_Plan-Subscribe_Now-94a3b8?style=for-the-badge&logo=fastapi&logoColor=white" />
  </a>
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NcM6Aw0IWdspbsgUeCLA">
    <img src="https://img.shields.io/badge/Pro_Plan-Subscribe_Now-8b5cf6?style=for-the-badge&logo=fastapi&logoColor=white" />
  </a>
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NcM7JElX4Af6LNVFS1Yf">
    <img src="https://img.shields.io/badge/Max_Plan-Subscribe_Now-6366f1?style=for-the-badge&logo=fastapi&logoColor=white" />
  </a>
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NcM7rC2kAb69TFKsZnUU">
    <img src="https://img.shields.io/badge/Ultra_Plan-Subscribe_Now-fbbf24?style=for-the-badge&logo=fastapi&logoColor=white" />
  </a>
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NtIl4rC1vZobRVHwTyl2">
    <img src="https://img.shields.io/badge/Unlimited_Plan-Subscribe_Now-7c83db?style=for-the-badge&logo=fastapi&logoColor=white" />
  </a>
</p>

<p align="center">
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NrMWztmLVYzyt4L9SQJd">
    <img src="https://img.shields.io/badge/Light_Pack-$5_one--time-22c55e?style=for-the-badge&logo=fastapi&logoColor=white" />
  </a>
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NrMX0EGK6xaJYhsWRIla">
    <img src="https://img.shields.io/badge/Heavy_Pack-$10_one--time-16a34a?style=for-the-badge&logo=fastapi&logoColor=white" />
  </a>
</p>

---

## Natively Pro

While Natively is **free for personal, educational, research, and non-commercial use**, we also offer a **Pro Edition**, **Yearly at $30** (list $39) or **Lifetime at $60** (list $79), designed specifically for power users and job seekers. Pro is also included with the Pro, Max, Ultra and Unlimited plans and with both packs. Purchasing a Pro license gives you an edge in the job market, all while directly supporting the continued development of Natively.

### Free vs Pro Feature Comparison

| Feature                                             | Natively Free | Natively Pro |
| :-------------------------------------------------- | :-----------: | :----------: |
| **Bring Your Own Key (BYOK) Models**                |      ✅       |      ✅      |
| **Local AI Support (Ollama)**                       |      ✅       |      ✅      |
| **Local Whisper STT (On-Device)**                   |      ✅       |      ✅      |
| **TinyASR, 45 Languages (On-Device)**               |      ✅       |      ✅      |
| **Real-Time Speech-to-Text (<500ms)**               |      ✅       |      ✅      |
| **Multi-Key API Pools & Key Rotation**              |      ✅       |      ✅      |
| **Profile Intelligence Router (v3)**                |      ✅       |      ✅      |
| **Auto Answer (on-device decider)**                 | With transcript sharing |      ✅      |
| **Answer Length: Smart**                            |      ✅       |      ✅      |
| **Answer Length: Shorter & Longer**                 |      ❌       |      ✅      |
| **Overlay Text Size (12 to 20 px)**                 |      ✅       |      ✅      |
| **Active Window Screenshot**                        |      ✅       |      ✅      |
| **Browser Companion & Page Capture (Chrome)**       |      ✅       |      ✅      |
| **9 Built-in Modes (incl. Seminar, Call Center)**   |      ✅       |      ✅      |
| **Skills — Upload & Manage Custom Personas**        |      ✅       |      ✅      |
| **Meeting Notes with Follow-Up Email Draft**        |      ✅       |      ✅      |
| **Meeting Notes on Your Own Model**                 |      ✅       |      ✅      |
| **Phone Mirror 2.0**                                |      ✅       |      ✅      |
| **Notepad with Recipes & Live Transcript**          |      ✅       |      ✅      |
| **Your Own Overlay Buttons**                        |      ✅       |      ✅      |
| **Connectors (Gmail, Slack, Notion, CRMs, MCP)**    |      ❌       |      ✅      |
| **Share Notes as a Link**                           |      ✅       |      ✅      |
| **Follow-Up Emails in Your Style**                  |      ✅       |      ✅      |
| **Room Speakers (People Sharing One Mic)**          |      ✅       |      ✅      |
| **Calendar Sync (Google, Outlook, Apple, links)**    |      ✅       |      ✅      |
| **Visual Answers (Live Diagrams & Charts)**         |      ✅       |      ✅      |
| **Eager Code UI Expansion**                         |      ✅       |      ✅      |
| **Live Follow-Up Resolver**                         |      ✅       |      ✅      |
| **Real-Time Latency Tracing**                       |      ✅       |      ✅      |
| **Two New Meeting UI Styles (Liquid Glass/Modern)** |      ✅       |      ✅      |
| **Live Contextual Assistant**                       |      ✅       |      ✅      |
| **Screenshot & Slide OCR Analysis**                 |      ✅       |      ✅      |
| **Undetectable & Stealth Modes**                    |      ✅       |      ✅      |
| **Meeting Dashboard & Offline RAG History**         |      ✅       |      ✅      |
| **Stateful "Intelligence OS"**                     |      ✅       |      ✅      |
| **Hindsight Long-Term Memory (LTM)**                |      ❌       |      ✅      |
| **Job Description (JD) & Resume Context Awareness** |      ❌       |      ✅      |
| **Automated Company Research & Dossiers**           |      ❌       |      ✅      |
| **Role Insight — JD Requirement Coverage Scoring**  |      ❌       |      ✅      |
| **Live Salary & Offer Negotiation Copilot**         |      ❌       |      ✅      |
| **Custom Persona Modes (Sales, Tech, etc.)**        |      ❌       |      ✅      |
| **Custom Context & Notes**                          |      ❌       |      ✅      |
| **Reference Files (PDF, Word, text, CSV, code)**     |      ❌       |      ✅      |
| **Speaker Labels**                                  |      ✅       |      ✅      |
| **Priority Feature Access & Support**               |      ❌       |      ✅      |

<p align="center">
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NbHo6EnXlNPqNcZ14OTi">
    <img src="https://img.shields.io/badge/Lifetime_License-Unlock_Premium-facc15?style=for-the-badge&logo=fastapi&logoColor=black" />
  </a>
  <a href="https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NcM4QBwy0CDcPV9CXaNP">
    <img src="https://img.shields.io/badge/Yearly_License-Unlock_Premium-black?style=for-the-badge&logo=fastapi&logoColor=white" />
  </a>
</p>

### What's New in v4.0.1 (Latest Release)

**TinyASR is here, and Natively got a lot faster.** Small speech models for 45 languages run on your own computer. The app starts and answers sooner, answers go by what you really said, Auto Answer catches more of the questions meant for you, and it all takes less than half the space. Until 10 January 2027, the first month is 25% off on Max, 30% off on Ultra and 35% off on Unlimited, from the card on Natively's home screen.

#### New

| Feature | What it does |
| :------ | :----------- |
| **TinyASR is here, optimized for Natively** | 23 small speech models from Telegram for 45 languages, in **Settings → Audio → Local Models**. About 40 MB each, no graphics card, and your audio stays on your computer. New in v4.0.0. |
| **Natively got a lot faster** | Ready in 3.0 seconds instead of 3.7 on a Windows test computer, connections to the AI stay open between questions, and long files or a slow headset no longer freeze it. New in v4.0.0. |
| **Answers that stay true to you** | When you say something other than what Natively suggested, the next answers go by your words. New in v4.0.0. |
| **No made-up experience** | Without a résumé, **Looking for work** and **Technical Interview** say how you would go about it instead of claiming tools or projects for you. New in v4.0.0. |
| **A clear yes** | "Can you start on Monday?" gets one plain yes. If you can't, say so, and the next answers follow. New in v4.0.0. |
| **A sharper Auto Answer** | It catches short questions it used to miss, and hears them in many more languages: 39 of 45 first questions in our test of 15 languages, up from 18. New in v4.0.0. |
| **Featherlight** | About 720 MB installed instead of 1.9 GB on a Mac, and about 840 MB instead of 3 GB on Windows. The Mac download is about 325 MB instead of 690. New in v4.0.0. |
| **Less memory** | About 430 MB at rest instead of 740 on a Windows test computer. Search and speech models leave the memory when nobody uses them, and windows you cannot see give theirs back. New in v4.0.0. |
| **Live text that bounces back** | About a second after a lost connection returns in our tests, instead of up to 18, and what was said meanwhile is kept. New in v4.0.0. |
| **Your own key, for less** | More of each prompt is reused from one question to the next, so the same question costs less. New in v4.0.0. |
| **Screenshots on Windows without a pause** | A screenshot takes 0.16 seconds instead of 1.2 on our Windows laptop, and Natively keeps running meanwhile. New in v4.0.0. |
| **Smooth from the first start** | The home screen and the popups come in without standing still, also the first time they open on a new computer. New in v4.0.0. |
| **Phone-only output** | Answers go to your phone, and the overlay stays hidden on your computer once the phone has connected. In **Settings → Companion → Phone Mirror**, or in the menu on the phone. New in v4.0.0. |
| **Meetings without a window** | If all of Natively's windows are closed from the Task Manager or Activity Monitor during a meeting, it ends after 30 seconds and your notes are written. Open Natively in that time and it goes on. New in v4.0.0. |
| **Default Speakers** | The first row under Output Device in **Settings → Audio**, to follow your system's output again after you picked a device. New in v4.0.0. |
| **Antigravity models** | The model picker shows Google's own names, one row per effort level, and uses the effort you pick. New in v4.0.0. |
| **"I have a key"** | The card at the end of the free trial has a place for a key you already have. New in v4.0.0. |
| **Sharper Auto Answer model** | The on-device model that decides which questions are meant for you was retrained on about 2,400 more shared meetings, and catches 84% of the real questions in our tests, up from 75%. It decides before Auto Answer starts writing, so an answer never starts from half a question. In **Settings → Intelligence**. New in v3.3.3. |
| **Earlier answers stay** | Ask a new question in the overlay, typed or spoken, while one is still being answered, and both answers keep going. New in v3.3.3. |
| **Text size** | Make answers, code and the transcript larger or smaller, from 12 to 20 px, in **Settings → Overlay**. An open overlay follows at once. New in v3.3.3. |
| **Your own AI first** | When your own model is slow or fails, your other providers step in before Natively AI. **Natively AI as backup** in **Settings → AI Providers** turns that backup off. New in v3.3.3. |
| **Active window screenshot** | A shortcut that captures only the window you are working in. Choose its keys in **Settings → Keybinds**. New in v3.3.3. |
| **Keep the answer's start in view** | An answer you asked for stays at its first line while the rest arrives below. Off by default, in **Settings → Overlay**. New in v3.3.3. |
| **Cohere Transcribe 2 on your computer** | Two new local speech models in 14 languages, in **Settings → Audio**: Transcribe 2 Nano (790 MB), and Transcribe 2 (2.2 GB), slower and more accurate. New in v3.3.3. |
| **Meeting notes on your own model** | Your own model writes your meeting notes when it can take a long meeting, OpenCode models included. New in v3.3.3. |
| **Still in a meeting?** | Before a silent meeting stops itself, a notification asks, with a **Keep listening** button. Not shown while Undetectable or a disguise is on. New in v3.3.3. |
| **Hide Dock icon** | On macOS, hide the Dock icon alone, without turning on Undetectable. In **Settings → General → Show advanced settings**. New in v3.3.3. |
| **Português (Brasil)** | The interface in Brazilian Portuguese, in the language picker. New in v3.3.3. |
| **Christmas theme** | The home screen wears a Christmas look until 6 January. Turn it off in **Settings → General**. New in v3.3.3. |
| **Pro on your own keys** | **Project Intel** needs only a Pro licence, no Natively key, and **Profile Intelligence** runs on every AI provider, including OpenRouter, NVIDIA NIM, LiteLLM, OpenCode and Groq. New in v3.3.1. |
| **Your projects in interviews** | Add your public GitHub repositories in **Profile Intelligence → Project Intel**. Natively reads each one before your interview, so answers about your code name its real functions and files. |
| **Hidden on shared screens** | With Undetectable on, Natively hides while your screen is mirrored to a projector or TV (AirPlay, Miracast, Win+P Duplicate) and comes back when the mirror ends. |
| **Run results in page capture** | On HackerRank and LeetCode, **⌘/Ctrl+Y** also brings your code's run result: the status, compiler and runtime errors, your output and the expected output. |

#### Improved

- **Finished sooner.** A second AI check that read finished answers is gone: 0.5 to 1.4 seconds less before an answer is final. New in v4.0.0.
- **Documents** are read in the background, so adding a long PDF or Word file no longer freezes Natively. New in v4.0.0.
- **Personal questions.** Asked "Do you smoke?" in General mode, you get two options to choose from instead of an answer made up for you. New in v4.0.0.
- **Japanese, Chinese and Thai.** Search finds what was said and written in them, and lines get the name of the person who spoke. New in v4.0.0.
- **Job descriptions** upload quicker, and company research reads the best page of every search. New in v4.0.0.
- **Cohere Transcribe 2 Nano** needs about half the processor time, and the microphone and system audio share one copy: about 0.6 GB of memory instead of 1.3. New in v4.0.0.
- **Your own Ollama models** are held for the meeting and given back five minutes after it. New in v4.0.0.
- **Auto Answer's model updates itself.** After an app update the new model downloads in the background, and the old one keeps deciding until it is ready.
- **Technical Interview** asks first: a problem that is missing a detail, or an open design question, gets the clarifying questions to ask, then the full answer once the interviewer replies.
- **Your own buttons** read everything you wrote under Describe it.
- **Dates and sums** are worked out by the app more often: weekdays, days since a date, time zones, percentage changes and per-second rates.
- **Group calls.** A question put to a colleague by name is left with them.
- **Interviews.** Asked about work or a tool your résumé does not show, the answer says so plainly.
- **Lower AI usage.** Auto Answer no longer drafts answers nobody sees, and meeting notes take fewer model calls.
- **Local speech models** run in a process of their own, so a crash in one no longer closes Natively in a meeting.
- **Models.** Antigravity lists Gemini 4 and Gemini 3.8 Flash, and the Codex list comes live from ChatGPT when you are signed in.

#### Fixed

- **Word files on Intel Macs** can be added again. New in v4.0.1.
- **Slow headsets and microphones** no longer stop the whole app when Settings opens, a meeting starts or the microphone changes. New in v4.0.0.
- **Crash on macOS 13.** Natively no longer closes in a meeting when macOS stops the system audio without giving a reason. New in v4.0.0.
- **Overlay crash.** The window no longer crashes when an answer appears while text is selected or the cursor is in the question box. New in v4.0.0.
- **Starting on Windows** when other software had changed the permissions of the install folder: Natively repairs them and starts. New in v4.0.0.
- **Long résumés**, from about four pages on, are read in full again. If yours looks wrong in Profile Intelligence, upload it again. New in v4.0.0.
- **Capture Screen & Ask AI** always sends its screenshot, also when you press it during an answer. New in v4.0.0.
- **Screenshots** no longer take the keyboard away from the window you are in, on macOS and Windows, and all pictures of a question are read. New in v4.0.0.
- **Your own question**, asked aloud right before you press the answer button, is the one that gets answered. New in v4.0.0.
- **Words lost in a meeting.** Speech is kept when a connection drops, an upload fails, the computer sleeps, or you change the key or the language. New in v4.0.0.
- **Who said it.** With speakers, the other side's words no longer appear as yours after you have been silent for a while. New in v4.0.0.
- **Meeting notes.** Pictures you attach reach the notes, and tasks nobody set are gone. New in v4.0.0.
- **Deleted meetings**, and ones marked "do not save", leave nothing behind. New in v4.0.0.
- **Saved keys and Pro.** A locked keychain no longer costs you your saved keys, and a licence file that could not be read for a moment no longer locks Pro. New in v4.0.0.
- **Usage statistics.** Turning it off now stops Google Analytics as well. New in v4.0.0.
- **Meetings** no longer end early when the browser tab that opened Zoom or Teams is closed. New in v4.0.0.
- **macOS 14.4.1.** Natively no longer closes every time a meeting starts.
- **Starting on Windows.** Opening Natively again while it was still starting could end it with no window. It now starts normally.
- **Undetectable on Windows.** Switching back to Detectable no longer leaves a blank white window (#847).
- **Intel version on Apple Silicon.** It starts again, and offers the Apple Silicon download.
- **System audio on macOS** listens only to the output you chose, so your own voice through a mixer such as Wave Link is no longer heard as the other person (#870). AirPods and Bluetooth headsets work through a switch to call mode.
- **Silent meetings** under Undetectable end after 30 minutes instead of running until the app quits.
- **Real-time prompt.** "Avoid overly brief responses." no longer forces long answers, and a word limit is kept as a limit (#855).
- **Plans & Billing.** A Natively key the server refused reads "Not accepted" instead of "Connected".

#### Platform

- 3.3.4 was public for two days, for Macs only, and 3.3.5 was never released, so 4.0.0 brings their changes too.
- Electron 43.7.7 and Node 22.13 or later, unchanged.

<details>
<summary><b>What was new in v3.2.0</b></summary>

**Ready from the first minute.** A smarter Auto Answer, screenshot answers about twice as fast, Answer length, every answer on your phone, and Natively plans by the month, the year or the hour.

#### New

| Feature | What it does |
| :------ | :----------- |
| **Smarter Auto Answer** | An on-device model decides which questions are meant for you, so Auto Answer answers those and stays quiet for the rest. Its settings moved to **Settings → Intelligence**; the switch stays in General. Part of Pro, or free when you share those meetings' transcripts to improve it. |
| **Faster screenshot answers** | The first word of a screenshot answer arrives in about 4 seconds instead of about 10. Choose the question a screenshot asks when you type nothing in **Settings → Overlay → Screenshot question**. |
| **Answer length** | Shorter, Smart or Longer answers, one setting in **Settings → Overlay** for every mode. Shorter and Longer are Pro. |
| **Every answer on your phone** | Each overlay answer (buttons, Auto Answer, Direct Assist and spoken follow-ups) streams word by word to your paired phone. |
| **Newer speech models** | Soniox v6 and ElevenLabs Scribe v3 with your own key, and Nepali in the language picker where the provider supports it. |
| **Plans by the month, the year or the hour** | Natively plans can be paid yearly (two months free), and one-time Light ($5, 2 hours within 2 days) and Heavy ($10, 5 hours within 5 days) packs include Pro while AI and transcription both use Natively API. Plans & Billing has an Hourly, Monthly and Yearly switch. |
| **Lost your key?** | "Bought a key but no email?" sends your key again, from the activation card in Plans & Billing. |

#### Improved

- **Auto Answer** waits for announced lists and scenarios, answers back-to-back questions in one answer, and never answers a bare transition.
- **Live answers** follow the Real-time prompt, skills and Cue Cards on every path, show the source badge their evidence earns, and read a follow-up against the previous answer.
- **Speed.** The answer path warms up when the meeting starts, small talk gets no early answer, and more of each prompt is reused from the cache.
- **Screen memory.** Screenshots are remembered in typed chat, What to answer, Code hint, Brainstorm, your own buttons and phone questions. Keep overlay size (Settings → General → Advanced, on by default) holds the overlay's size between answers.
- **Search.** Questions you hear also search your files with the on-device embedder.
- **Banners and cards.** One full-window card per launch, calmer meeting banners, and the auto-stop warning shows above the rest.
- **Calendar.** Reminders refresh themselves and fire only when they should, with one offer per call.
- **Packs.** Natively says when a pack has ended, and the meeting resumes after a top-up.
- **Open at login** is on by default for fresh installs.
- **Look.** A lavender accent with periwinkle switches, every Settings title in Inter Semibold, and darker Settings cards in dark mode.

#### Fixed

- **Overlay** keeps your place when an answer you didn't ask for arrives (#723).
- **Coding questions.** "Show it in python" keeps the right problem, and "Java 3" is no longer read as a language rule (#737–#740).
- **System audio** restarts after a failed start (#729). On Windows, capture falls back to the communications output when loopback can't use the default device.
- **Speech.** Speaker sound leaking into the microphone no longer counts as you, there is no silent Google fallback when your chosen provider has no key, and Natively speech keeps the sentence spoken just before Stop.
- **Local speech models** switch without a restart, and a local model's rewritten partials no longer stay on the transcript bar.
- **Timeouts.** Long Natively answers get 30 seconds instead of stopping at 8, and a failed provider chain says the providers failed instead of "none set up".
- **Typed questions** sent while an answer streams are sent instead of ignored, and the screenshot question field keeps its spaces.

#### Platform

- Auto Answer's on-device model is downloaded in **Settings → Intelligence**, not shipped in the installer.
- Electron 43.7.7 and Node 22.13 or later, unchanged from 3.1.0.

</details>

> 📄 [v4.0.0 release notes](docs/releases/v4.0.0.md) · [v3.3.3 release notes](docs/releases/v3.3.3.md) · [v3.3.1 release notes](docs/releases/v3.3.1.md) · [v3.3.0 release notes](docs/releases/v3.3.0.md) · [v3.2.0 release notes](docs/releases/v3.2.0.md) · [v3.1.0 release notes](docs/releases/v3.1.0.md) · [v3.0.0 release notes](docs/releases/v3.0.0.md)

## Table of Contents

- [Natively at a glance](#natively-at-a-glance)
- [How fast and how big is Natively?](#how-fast-and-how-big-is-natively)
- [The free personal-use Cluely clone](#the-free-for-personal-use-source-available-cluely-clone)
- [What Users Are Saying](#what-users-are-saying)
- [Why Natively?](#why-natively)
- [4 things to know](#4-things-you-should-know-before-choosing-an-interview-ai)
- [Why Natively leads in 4.0](#the-stealthiest-free-interview-copilot-why-natively-leads-in-40)
- [Demo](#demo)
- [Full comparison](#full-comparison-natively-vs-cluely-vs-final-round-ai-vs-lockedin-ai-vs-interview-coder)
- [Why Natively wins](#why-natively-wins)
- [AI Coding Assistant](#free-ai-coding-interview-assistant--undetectable-on-leetcode-hackerrank--coderpad)
- [Natively Plans (no API keys)](#natively-plans-ready-to-use-no-api-keys)
- [Natively Pro](#natively-pro)
- [What's New in v4.0.1](#whats-new-in-v401-latest-release)
- [Privacy & Security](#privacy--security-core-design-principle)
- [Get started in a minute](#get-started-in-a-minute)
- [Installation](#installation-developers--contributors)
- [AI Providers](#ai-providers)
- [Key Features](#key-features)
- [Meeting Intelligence Dashboard](#meeting-intelligence-dashboard)
- [Roadmap](#roadmap)
- [Use Cases](#use-cases)
- [Technical Details](#technical-details)
- [Known Limitations](#known-limitations)
- [Responsible Use](#responsible-use)
- [Contributing](#contributing)
- [License](#license)
- [FAQ](#faq)
- [Alternatives Natively replaces](#alternatives-natively-replaces)
- [Star History](#star-history)

---

## What Is Natively?

**Natively** is a **desktop AI assistant for live situations**:

- Meetings
- Interviews
- Presentations
- Classes
- Professional conversations

It provides:

- Live answers
- Rolling conversational context
- Screenshot and document understanding
- Real-time speech-to-text
- Instant suggestions for what to say next

All while remaining **invisible, fast, and privacy-first**.

It works the moment you install it, on a free trial and then a Natively plan, with nothing to set up. Or bring your own keys and local models, free for personal use.

---

## Privacy & Security (Core Design Principle)

- Source-available under the Natively Personal Use Source License v1.0
- Meetings, transcripts, notes and screenshots stored on your device
- Two ways to run the AI:
  - **A Natively plan or the free trial:** requests pass through Natively's servers to the AI and speech providers, and their content is not stored
  - **Your own keys or local models:** requests go straight from your device to the provider you chose, or never leave it with Ollama and on-device speech
- Feature-usage statistics that never contain what you say, see or type, with a switch to turn them off (see [PRIVACY.md](PRIVACY.md))
- No hidden uploads

You explicitly control:

- What runs locally
- What uses cloud AI
- Which providers are enabled

---

## Get Started in a Minute

1. **Download** Natively for [macOS or Windows](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases/latest), or on macOS run `brew install --cask Natively-AI-assistant/tap/natively`.
2. **Start a meeting.** With no AI set up, a 30-minute free trial starts on its own, with Natively's AI and transcription. No keys, no card.
3. **Keep going** with a [Natively plan or pack](#natively-plans-ready-to-use-no-api-keys) by pasting the key you get by email in **Settings → Plans & Billing**, or add your own keys or a local model in **Settings → AI Providers**.

The steps below are only for building Natively from source.

---

## Installation (Developers & Contributors)

> [!NOTE]
> **macOS (Apple Silicon and Intel):** the [official downloads](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases/latest) are signed and notarized by Apple, so they open like any other app.
>
> An app you built yourself is not notarized. If macOS calls it damaged or from an unidentified developer, run this once in Terminal:
>
> ```bash
> xattr -cr /Applications/Natively.app
> ```

### Prerequisites

- Node.js (v22.13+ required)
- Git
- Rust (required for native audio capture)
- Xcode 26+ with the macOS 26 SDK (required only to build the Apple Speech helper or package Natively for macOS)

### AI Credentials & Speech Providers

**No keys needed to start.** The free trial and [Natively plans](#natively-plans-ready-to-use-no-api-keys) include AI and transcription, with nothing to configure.

**Prefer your own?** Natively is 100% free for personal use with your own keys. Connect **any** speech provider and **any** LLM. No subscriptions, no markups, no hidden fees. Your keys are stored locally.

### Speech-to-Text Providers

- **Natively** (No API Key) - _Included with the free trial and Natively plans_
- **Apple Speech** (No API Key) - _On-device transcription on macOS 26+_
- **Local models** (No API Key) - _Whisper, Moonshine, Parakeet, Cohere Transcribe 2 (with Nano, 14 languages) and TinyASR (23 packs of about 40 MB for 45 languages) on your device, including Parakeet TDT for 25 languages and Parakeet v2 for English, which runs on the Neural Engine on Apple Silicon Macs with macOS 14+_
- **Soniox** (API Key) - _Ultra-fast, highly accurate streaming STT on stt-rt-v6 (recommended)_
- **NVIDIA Riva / NIM** (API Key) - _Nine streaming models, including multilingual Nemotron and Parakeet_
- **Qwen** (API Key) - _Realtime streaming speech recognition_
- **Google Cloud Speech-to-Text** (Service Account)
- **Groq** (API Key)
- **OpenAI Whisper** (API Key)
- **Deepgram** (API Key)
- **ElevenLabs** (API Key) - _Scribe v3_
- **Azure Speech Services** (API Key + Region)
- **IBM Watson** (API Key + Region)

Apple Speech requires a Mac running macOS 26 or later. Select **Apple Speech** in Audio settings and choose a recognition language. On first use, macOS may download the corresponding speech asset from Apple; the initial startup can therefore take longer and requires a network connection. Once the asset is installed, transcription runs on the device. Language availability is determined by macOS.

### AI Engine Support

Use Natively's own AI with no setup, or connect **any** leading model or local inference engine with your own key.

| Provider                     | Best For                                                    |
| :--------------------------- | :---------------------------------------------------------- |
| **Natively AI**              | No key to set up: included with the free trial and plans.   |
| **Gemini 3.1 / 3.8 Series**  | Recommended (and the default): 2M-token context & low cost. |
| **OpenAI (GPT-5.4 and newer)** | High reasoning capabilities; the model list comes live from your account. |
| **Anthropic (Claude 4.6 and newer)** | Coding & complex nuanced tasks; the model list comes live from your account. |
| **DeepSeek (V4.1 Flash, V4 Pro)** | Low cost, with your own DeepSeek key.                  |
| **Groq (Qwen 3.8, GPT-OSS)** | Insane speed (near-instant answers) & screenshot analysis.  |
| **NVIDIA NIM**               | NVIDIA-hosted open models, plus Riva streaming speech.      |
| **LiteLLM Gateway**          | Route through your own proxy with a built-in model picker.  |
| **Google Antigravity**       | Sign in with your Google account instead of pasting a key.  |
| **OpenRouter / Sidrune**     | Hosted gateways to many models.                             |
| **OpenCode / 9Router / AgentRouter** | More gateways, alongside LiteLLM.                   |
| **Ollama / LocalAI**         | 100% Offline & Private (No API keys needed).                |
| **OpenAI-Compatible**        | Connect to _any_ custom endpoint (vLLM, LM Studio, etc.)    |

> **Note:** With a Natively plan or the free trial you need no speech provider at all. With your own setup you only need ONE. Use **Apple Speech** for on-device transcription on macOS 26+, or **Google STT**, **Groq**, or **Deepgram** for fast cloud transcription.

---

#### To Use Google Speech-to-Text (Optional)

Your credentials:

- Never leave your machine
- Are not logged, proxied, or stored remotely
- Are used only locally by the app

What You Need:

- Google Cloud account
- Billing enabled
- Speech-to-Text API enabled
- Service Account JSON key

Setup Summary:

1. Create or select a Google Cloud project
2. Enable Speech-to-Text API
3. Create a Service Account
4. Assign role: `roles/speech.client`
5. Generate and download a JSON key
6. Point Natively to the JSON file in settings

---

## Development Setup

### Clone the Repository

```bash
git clone https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant.git
cd natively-cluely-ai-assistant
```

### Install Dependencies

```bash
npm install
```

### Build Native Audio Module (Rust)

```bash
npm run build:native
```

### Build Apple Speech Helper (macOS Only)

Regular development and non-macOS builds do not require the helper. To use Apple Speech while developing on macOS, build it explicitly for the current target architecture:

```bash
npm run build:apple-speech -- --arch arm64
```

Use `x64` for Intel or `universal` to combine both architectures. This command requires Xcode 26+ with the macOS 26 SDK. Production macOS packaging builds the matching helper automatically.

### Environment Variables

Create a `.env` file:

```env
# Cloud AI
GEMINI_API_KEY=your_key
GROQ_API_KEY=your_key
OPENAI_API_KEY=your_key
CLAUDE_API_KEY=your_key
GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/service-account.json

# Speech Providers (Optional - only one needed)
DEEPGRAM_API_KEY=your_key
ELEVENLABS_API_KEY=your_key
AZURE_SPEECH_KEY=your_key
AZURE_SPEECH_REGION=eastus
IBM_WATSON_API_KEY=your_key
IBM_WATSON_REGION=us-south

# Local AI (Ollama)
USE_OLLAMA=true
OLLAMA_MODEL=llama3.2
OLLAMA_URL=http://localhost:11434
```

### Run (Development)

```bash
npm start
```

### Build (Production)

```bash
npm run dist
```

This runs: Vite build → TypeScript compile → native module build → electron-builder

---

### AI Providers

- **Custom (BYO Endpoint):** Paste any cURL command to use OpenRouter, DeepSeek, or private endpoints.
- **Ollama (Local):** Zero-setup detection of local models (Llama 3, Mistral, Gemma).
- **Dynamic Model Selection:** Preferred models (OpenAI, Anthropic, Google) now automatically appear across the app.
- **NVIDIA NIM:** NVIDIA-hosted models for both text and streaming speech-to-text.
- **LiteLLM:** Point Natively at your own gateway, with a model picker and configurable default.
- **Google Gemini:** First-class support for the Gemini 3.1 and 3.8 series, the default models.
- **OpenAI:** GPT-5.4 by default, and every newer model your account offers.
- **Anthropic:** Claude Sonnet 4.6 by default, and every newer Claude model your account offers.
- **DeepSeek:** V4.1 Flash and V4 Pro with your own key.
- **Groq:** Ultra-fast text and screenshot analysis with Qwen 3.8, plus GPT-OSS.
- **Google Antigravity:** Sign in with your Google account to use Gemini models, Gemini 4 included, without an API key.
- **Gateways:** OpenRouter, Sidrune (formerly Fluxion), OpenCode, 9Router and AgentRouter are supported as providers.
- **Codex:** Uses your `codex login` session, with GPT-6 Astra and GPT-5.6 Sol as built-in models and a live model list from ChatGPT when you are signed in.
- **Background Model:** A second, faster model for Auto Answer, quick decisions and Fast Response Mode.
- **Provider fallback, your own AI first:** When your model fails or stalls, Natively retries it, moves to your next provider, and tells you which one answered. Natively AI comes last, and **Natively AI as backup** in **Settings → AI Providers** turns it off entirely.
- **Reads images:** An Auto, On or Off setting per model decides which ones receive screenshots.

---

## Key Features

### Invisible Desktop Assistant

- Always-on-top translucent overlay
- Instantly hide/show with shortcuts
- Restoring with Toggle Visibility (`Cmd+B` / `Ctrl+B` by default) brings Natively to the display under the mouse pointer. It centers when changing displays and keeps its previous position on the same display, adjusting the window to fit the usable area. Screenshot and automatic restores keep their existing placement.
- Works across all applications
- **Text size:** answers, code, the transcript and the question box from 12 to 20 px, in **Settings → Overlay**
- **Hide Dock icon (macOS):** hide the Dock icon alone, without turning on Undetectable

### Real-time Interview Copilot & Coding Help

- Real-time speech-to-text (**<500ms latency**)
- **Fast Response Mode**: Quicker text responses from your Background Model, or from the fastest available provider.
- **Answer Length**: Shorter, Smart or Longer answers, one setting in **Settings → Overlay** for every mode (Shorter and Longer are Pro).
- **Earlier Answers Stay**: A new question, typed or spoken, no longer stops the answer before it. Both keep going, and the overlay follows the newest one.
- **Keep the Answer's Start in View**: Read an answer from its first line while the rest arrives below. Off by default, in **Settings → Overlay**.
- **Clarifying Questions First**: In Technical Interview, a problem that is missing a detail or an open design question gets the questions to ask, then the full answer once the interviewer replies.
- **Dates and Sums Worked Out**: The app works out more of them itself instead of leaving them to the model: weekdays, days since a date, time zones, percentage changes and per-second rates.
- **Multilingual Support**: Choose from various response languages, and set speech recognition matching specific accents and dialects.
- **Anti-Chatbot / Human Persona System**: Refined system prompts and negative constraints ensure responses are concise, conversational, and indistinguishable from a real candidate (no robotic preambles or lectures).
- Context-aware Memory (RAG) for Past Meetings
- Instant answers as questions are asked
- **Interim/Final Bridging**: Manual transcript finalization and interim bridging during recordings for higher accuracy.
- **Smart Recap & Summaries**: Instant meeting minutes and executive summaries.
- **TinyPrompts™ Engine**: Specialized prompt architecture for local SLMs (4B-8B params), ensuring instruction following and reasoning parity with cloud models on local hardware.
- **Dynamic Note Templates**: AI automatically generates structured meeting notes based on your active persona mode (e.g., Tech Interview follow-ups vs Sales action items).

### Auto Answer — Hands-Free Responses

Natively can answer without being asked. When the other person finishes a question, an on-device model and an AI judge decide whether it is genuinely a question aimed at you, and Natively either answers it or stays silent.

- **No prompt, no button.** Nothing to dismiss and nothing to click; the answer is simply there.
- **Sharper in 4.0.** It catches short requests such as "Please introduce yourself.", and hears questions in many more languages: 39 of 45 first questions in our test of 15 languages, up from 18. It also waits while the other person speaks on.
- **Trained on real meetings.** The on-device model was retrained in 3.3 on about 2,400 more shared meetings and catches 84% of the real questions in our tests, up from 75%.
- **Decides first.** It settles whether a question is for you before it starts writing, so an answer never starts from half a question.
- **Installs and updates itself.** The model downloads in the background with Pro, a Natively API key, or free Auto Answer with transcript sharing.
- **Knows when to stay quiet.** Rhetorical asides, questions aimed at someone else, and restatements of something already answered are ignored.
- **Waits for the whole question.** Announced lists and scenarios are heard out, and back-to-back questions get one answer that covers both.
- **Speaker-aware.** It reads speaker labels and splits the conversation by voice, so your own thinking-out-loud doesn't trigger an answer.
- **Off by default.** Turn it on in **Settings → General**; its model and sharing settings are in **Settings → Intelligence**.
- **Pro, or free with sharing.** Auto Answer is part of Natively Pro. Without Pro you can use it by sharing the transcripts of the meetings where it runs, scrubbed of emails, links and numbers on your device, to help it learn.

### Visual Answers: Diagrams and Charts in the Answer

Ask for a picture and the answer draws one, live.

- **System designs, flows and timelines**, drawn while the answer is written
- **Charts from numbers**, and "show the chart as a table" turns one back into a table
- **Drawings for every mode:** flowcharts, sequence diagrams, ER diagrams, state machines, swimlanes and trees
- **"Draw what we discussed"** reads the last ten minutes of the meeting transcript
- **Five languages:** requests are understood in English, Spanish, Russian, Chinese and Japanese

### Browser Companion — Capture What You're Reading

A Chrome extension that hands the page you're on to Natively.

- **⌘/Ctrl+Y** pulls the current page into your next answer — job descriptions, coding problems, documentation, dashboards
- **One-click permissions** for every site, instead of approving them one at a time
- **Automatic context** recognises coding pages, job descriptions and developer docs and captures them without being asked
- **Secrets are stripped** from captured page content before it ever reaches a model
- Falls back to a screenshot, with a visible notice, when a page can't be read

### Instant Screen & Slide Analysis (OCR) — AI Coding Interview Assistant

- Works on **LeetCode, HackerRank, CoderPad, Codility, HackerEarth** and any browser-based coding environment
- Capture a coding problem with one shortcut — get a full solution, explanation, and complexity analysis instantly
- **Eager Code Expansion**: Overlay dynamically resizes to accommodate incoming code blocks *before* React mounts the markdown code rows, preventing visual layout jumps.
- **Hardware-Accelerated Transitions**: Polished, custom cubic-bezier tweens handle UI growth smoothly, preserving candidate stealth and presentation quality.
- Invisible overlay never appears on screen share or recordings
- Multiple screenshot support for multi-part problems
- **Active window screenshot:** a shortcut that captures only the window you are working in, for ultrawide and second screens. Choose its keys in **Settings → Keybinds**.
- **About twice as fast since 3.2:** the first word of a screenshot answer arrives in about 4 seconds instead of about 10
- **Your screenshot question:** choose what a screenshot asks when you type nothing, in **Settings → Overlay**
- **Screen memory everywhere:** screenshots are remembered in typed chat, What to answer, Code hint, Brainstorm, your own buttons and phone questions
- **Reads images:** each model has an Auto, On or Off setting for screenshots, and your selected model reads your screenshot first when it can
- Smart fallback to another vision model if the first one fails

### Premium Profile Intelligence

- **Profile Intelligence Router (v3)**: Categorizes each question into a domain (Coding, System Design, Behavioral, Negotiation) and picks its source deliberately — your résumé, an uploaded document, the live conversation, or general knowledge — rather than blending them.
- **Role Insight**: Paste a job description and see every requirement extracted, assessed against your profile, and scored for coverage before the interview starts.
- **Answer-Type Constraints & Follow-Up Resolver**: Contextually tracks conversations to answer subsequent queries, and enforces precise layout constraints (such as short, conversational, bulleted, or code-only responses).
- **Custom Persona Modes**: Seamlessly switch between built-in personas (Technical Interview, Sales, Recruiting) or create your own custom modes tailored to any conversation.
- **Reference Files & Custom Context**: Upload PDF, Word, text, CSV or code files, or type custom instructions to give the AI real-time context on your specific situation.
- **Job Description & Resume Context**: Natively understands your background and the role you're applying for to provide highly tailored, context-aware answers.
- **Company Research**: Get instant intelligence and dossiers on the company you are interviewing with.
- **Negotiation Assistance**: Real-time guidance and strategy during offer and salary negotiations.
- **Evidence Validator & Live Deadlines**: Real-time validation of factual claims and interactive deadline alert tracker during live assessments.
- **PI Latency Tracer**: Built-in granular latency profiling mapping exact time spent during the routing and LLM inference loop.

### Skills — Custom AI Personas

Create local `SKILL.md` files to give the AI specialized instructions for any task. Skills are invoked directly from the overlay chat:

- Type `/` or `$` to open a live skill picker — filtered autocomplete with arrow-key navigation, just like Claude Code's slash commands
- Or type `/skill-name` directly to activate a skill inline
- Built-in: **Humanize AI Text** — strips AI writing patterns and makes output sound human
- **Upload from the app:** drop in a `SKILL.md` file or a whole skill folder and preview what it does before it installs — no manual file copying
- **Delete from the app:** remove any skill you installed, straight from the same panel
- Or add one by hand: a `SKILL.md` with YAML frontmatter `name:` and `description:` in `~/Library/Application Support/natively/skills/<folder>/`

### Contextual Actions

- What should I answer?
- Shorten response
- Recap conversation
- Suggest follow-up questions
- Manual or voice-triggered prompts
- **Your own buttons:** describe a button in plain sentences (what it does, what to read, how the answer looks) and Natively turns it into an overlay action that reads your full description on every press. Up to four of your own, and you pick the five buttons the overlay shows, in **Settings → Overlay**.
- **Images:** paste or drop an image into the overlay, and screenshots and page captures stay in context across hotkeys, quick actions and typed chat.

### Seamless Integrations & Sync

- **Phone Mirror 2.0:** Follow the meeting from your phone, with the live transcript, every overlay answer (Auto Answer, Direct Assist and your buttons included) streaming in word by word, and photos sent back to the desktop. With **Phone-only output** on, the overlay stays hidden on your computer once the phone has connected. Set it up in **Settings → Companion**.
- **Calendar Sync:** Connect Google Calendar, Outlook, Apple Calendar on Mac or any calendar link, and each meeting is linked to its event, notes name the people who spoke, and a follow-up email is drafted when you ask.
- **Connectors (Pro):** Send notes to Gmail, Slack, Notion, Zapier, webhooks, HubSpot, Salesforce, Attio, Affinity and Pipedrive, with browser sign-in and auto-send rules. A local MCP server and API let your own tools read your meetings. Notes go from your computer to the service, never through our servers. In **Settings → Connectors**. Connectors are part of Natively Pro (the free trial includes them). Their code lives in this repo, not the premium module, so you can read it, report issues and send pull requests for any connector.
- **Share Notes as a Link:** Send anyone a link to a meeting's notes and transcript, from the meeting's Share menu.
- **Knows Your Meeting App:** Reads Zoom and Teams for the meeting ID, the people on the call and whether you are muted, and follows the microphone the meeting app uses.
- **Live Model Catalogue:** Each provider's model list is fetched live, so new models show up without an app update.
- **Smart Task Export:** Send extracted action items directly to Jira, Linear, or Asana.
- **Speaker Diarization:** Real-time speaker identification tags individual speakers by name automatically.
- **Room Speakers:** People sharing one microphone are told apart in the transcript and notes, on Natively, Deepgram and Soniox speech.
- **Codex CLI:** Execute terminal tasks, manage workspace files, and run sandboxed code via native Codex integration.

### Dual-Channel Audio Intelligence

Natively understands that _listening_ to a meeting and _talking_ to an AI are different tasks. We treat them separately:

- **System Audio (The Meeting):** Captures high-fidelity audio directly from your OS (fully supported on both macOS and Windows). It "hears" what your colleagues are saying without interference from your room noise.
- **Sample Rate Auto-Detection**: Dynamically detects and syncs true hardware sample rates (e.g., automatically handling 48kHz audio interfaces or external microphones without distortion or downsampling artifacts).
- **Two-Stage Silence Processing**: Combines adaptive RMS thresholds with **WebRTC Machine Learning VAD** to reject typing and fan noise.
- **Microphone Input (Your Voice):** A dedicated channel for your voice commands and dictation. Toggle it instantly to ask Natively a private question without muting your meeting software.
- **Apple Speech (macOS 26+):** Processes both channels through Apple's on-device speech framework, with automatic sample-rate conversion and no speech API key.
- **Local Speech in Its Own Process:** Whisper, Moonshine, Parakeet, Cohere Transcribe 2 and TinyASR run apart from the app, so a crash in one no longer closes Natively in the middle of a meeting. The microphone and system audio share one loaded TinyASR or Cohere Nano model to save memory.
- **Only the Output You Chose (macOS):** System audio listens to one output, and Natively warns you when your call app plays on a different one, as it does on Windows.

### Spotlight Search & Customization

- Global activation shortcut (`Cmd+K` / `Ctrl+K`)
- **Custom Key Bindings**: Customize global shortcuts for easier control.
- **Six interface languages:** English, Spanish, Brazilian Portuguese, Russian, Chinese and Japanese
- Instant answer overlay
- Upcoming meeting readiness

### Local RAG & Long-Term Memory

- **Full Offline RAG:** With a local embedding model, all vector embeddings and retrieval happen on your device (SQLite + `sqlite-vec`).
- **Embeddings and Rerankers:** Pick Gemini, OpenAI, Voyage AI or Jina AI, or stay on local models. In **Settings → Retrieval**.
- **Semantic Search:** innovative "Smart Scope" detects if you are asking about the current meeting or a past one.
- **Sliding-Window RAG**: 50-token semantic overlap to prevent context loss across chunk boundaries.
- **Epoch Summarization**: Smarter transcript memory management instead of hard truncation — no more losing early meeting context.
- **Global Knowledge:** Ask questions across _all_ your past meetings ("What did we decide about the API last month?").
- **Automatic Indexing:** Meetings are automatically chunked, embedded, and indexed in the background.

### Advanced Privacy & Stealth

- **Undetectable Mode:** Instantly hide from dock/taskbar with visually locked selector to prevent state mismatches.
- **Cross-Window State Sync**: Real-time state synchronization across Settings, Launcher, and Overlay windows.
- **Process Disguise (Masquerading):** Instantly change the app to look like Terminal, System Settings, Activity Monitor, or other harmless utilities to completely evade detection during screen sharing.
- **Security Hardening**: API keys are scrubbed from memory on app quit and credentials manager overwrites key data before disposal.
- **API Rate Limiting**: Token-bucket algorithm (burst/refill) to prevent 429 errors on free-tier providers.
- **Stored on Your Machine:** Meetings, transcripts, notes and screenshots live in a local database, whichever AI you use.

---

## Meeting Intelligence Dashboard

Natively includes a powerful, local-first meeting management system to review, search, and manage your entire conversation history.

![Dashboard Preview](assets/dashboard-preview.png)

- **Notepad:** Type your own notes during the meeting with a live transcript beside them. Recipes such as "What did I miss", "Write tldr" and "List my todos" run from a chip or from "/" in Ask, and Ask reads the whole meeting once it ends.
- **Meeting Archives:** Access full transcripts of every past meeting, searchable by keywords or dates.
- **Adaptive Meeting Notes:** Summaries shaped by the mode you were in, titled from the finished summary rather than the first line of the transcript, and scaled in length to the meeting.
- **Notes on Your Own Model:** Your own model writes the notes when it can take a long meeting, OpenCode models included.
- **Still in a Meeting?** Before a silent meeting stops itself, a notification asks, with a Keep listening button. Not shown while Undetectable or a disguise is on.
- **Follow-Ups in Your Style:** A button in the meeting header opens a compose sheet, and the follow-up email is written in your tone when you click, for older meetings too. Set the style per mode in Modes Manager.
- **Share as a Link:** Copy, File and Link sit in one Share menu, and Link copies a shareable page of the notes and transcript at once.
- **Editable Speaker Labels:** Rename speakers once and have it apply across the transcript and notes.
- **Smart Export:** One-click export of transcripts and AI summaries to **Markdown, JSON, or Text**—perfect for pasting into Notion, Obsidian, or Slack.
- **Usage Statistics:** Track your token usage and API costs in real-time. Know exactly how much you are spending on Gemini, OpenAI, or Claude.
- **Audio Separation:** Distinct controls for **System Audio** (what they say) vs. **Microphone** (what you dictate).
- **Session Management:** Rename, organize, or delete past sessions to keep your workspace clean.

---

## Roadmap

```mermaid
timeline
    title Natively Product Roadmap
    section Recently Completed
        Personas : ✅ 9 Built-in Modes & Templates
        Auto Answer : ✅ Hands-Free Answering (Beta)
        Browser : ✅ Chrome Companion Extension
        Notes : ✅ Rebuilt Meeting Notes
        Trial : ✅ 30-Minute Free Trial, No Keys
        Plans : ✅ Natively Plans, Yearly & Packs
        Decider : ✅ On-Device Auto Answer Model
        Length : ✅ Answer Length
        Visual Answers : ✅ Live Diagrams & Charts
        Phone : ✅ Phone Mirror 2.0
        Calendar : ✅ Calendar Sync
        Notepad : ✅ Notepad with Recipes
        Buttons : ✅ Your Own Overlay Buttons
        Connectors : ✅ Connectors and MCP Server
        Sharing : ✅ Share Notes as a Link
        Projects : ✅ GitHub Projects in Answers
        Local Speech : ✅ Cohere Transcribe 2 and TinyASR
        Overlay : ✅ Text Size
        Languages : ✅ Six Interface Languages
        Speed : ✅ Faster, Less Than Half the Size
    section Short-term (1-3 mos)
        Tokens : Integration POC
    section Medium-term (3-6 mos)
        Personas : Persona library expansion
        System Design : Advanced diagram types
        Tokens : Community features
        Platform : Mobile app development
    section Long-term (6+ mos)
        Collaboration : Collaborative features
        Ecosystem : Plugin ecosystem
```

<div align="center">
  <em>For detailed feature descriptions, see our full <a href="ROADMAP.md">ROADMAP.md</a>.</em>
</div>

---

## Use Cases

### Academic & Learning

- **Live Assistance:** Get explanations for complex lecture topics in real-time.
- **Translation:** Instant language translation during international classes.
- **Problem Solving:** Immediate help with coding or mathematical problems.

### Professional Meetings

- **Interview Support:** Context-aware prompts to help you navigate technical questions.
- **Sales & Client Calls:** Real-time clarification of technical specs or previous discussion points.
- **Meeting Summaries:** Automatically extract action items and core decisions.

### Development & Technical Work

- **Code Insight:** Explain unfamiliar blocks of code or logic on your screen.
- **Debugging:** Context-aware assistance for resolving logs or terminal errors.
- **Architecture:** Guidance on system design and integration patterns.

---

## Architecture Overview

Natively processes audio, screen context, and user input locally, maintains a rolling context window, and sends only the required prompt data to the selected AI provider: local, a cloud provider with your key, or Natively's own AI on a plan.

No raw audio, screenshots, or transcripts are stored or transmitted unless explicitly enabled by the user.

---

## Technical Details

### Tech Stack

- **React 19, Vite 7, TypeScript 7, TailwindCSS**
- **Electron 43**
- **Rust** (native audio with **Zero-Copy ABI Transfers** via `napi::Buffer` — enabling continuous audio capture without V8 garbage collection pressure, achieving significantly lower latency and CPU usage than typical Electron-based competitors)
- **Swift** (Apple's on-device speech framework on macOS 26+)
- **SQLite** (local storage with `sqlite-vec`)

### Supported Models

- **Gemini 3.1 / 3.8 Series** (default: Gemini 3.1 Flash Lite and Gemini 3.8 Flash)
- **OpenAI** (GPT-5.4 and newer)
- **Claude** (4.6 and newer, full catalogue)
- **DeepSeek** (V4.1 Flash, V4 Pro)
- **NVIDIA NIM** (text and streaming speech)
- **Ollama** (Llama, Mistral, CodeLlama)
- **Groq** (Qwen 3.8 for text and screenshots, GPT-OSS)
- **LiteLLM** (any model behind your own gateway)
- **Google Antigravity** (sign in with Google)
- **OpenRouter, Sidrune, OpenCode, 9Router, AgentRouter** (gateways)
- **Codex** (GPT-5.6 Luna by default, GPT-6 Astra, GPT-5.6 Sol)
- **Live catalogue:** each provider's newest models appear in the picker without an app update

### System Requirements

- **Minimum:** 4GB RAM
- **Recommended:** 8GB+ RAM
- **Optimal:** 16GB+ RAM for local AI
- **Disk:** about 720 MB on a Mac and 840 MB on Windows, plus any local speech or AI models you choose to download
- **Apple Speech:** A Mac that supports and runs macOS 26 or later; available recognition languages depend on Apple's downloadable speech assets

---

## Responsible Use

Natively is intended for:

- Learning
- Productivity
- Accessibility
- Professional assistance

Users are responsible for complying with:

- Workplace policies
- Academic rules
- Local laws and regulations

This project does not encourage misuse or deception.

---

## Known Limitations

- Linux support is limited and actively looking for maintainers
- No built-in mock interview mode (focus is on live, real-time assistance)

---

## Contributing

Contributions are welcome! Please see our [CONTRIBUTING.md](CONTRIBUTING.md) for full guidelines on how to get started.

- Bug fixes
- Feature improvements
- Documentation
- UI/UX enhancements
- New AI integrations

Quality pull requests will be reviewed and merged.

### Maintainers

| Maintainer                                 | Role          | Support                                                                                                                                                                     |
| ------------------------------------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [@evinjohnn](https://github.com/evinjohnn) | macOS Build   | [![Buy Me a Coffee](https://img.shields.io/badge/-buy_me_a_coffee-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/evinjohnn) |
| [@razllivan](https://github.com/razllivan) | Windows Build | [![Buy Me a Coffee](https://img.shields.io/badge/-buy_me_a_coffee-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://app.lava.top/razllivan)         |

---

## License

Licensed under the [Natively Personal Use Source License v1.0](LICENSE).

### License Notice

Natively is source-available under the Natively Personal Use Source License v1.0.

You are allowed to view, fork, modify, and run this code for personal, educational, research, and non-commercial use.

You are not allowed to use this codebase, forks, modified versions, or substantially similar derivative works for SaaS, resale, paid tools, subscriptions, client work, commercial products, startup products, agency work, or any other profit-oriented use without written permission from Natively AI Private Limited.

Public forks must clearly state that they are based on Natively, originally developed by Natively AI Private Limited.

Commercial license requests: sales@heynatively.com · https://heynatively.com

> **Note:** This project is available for sponsorships, ads, or partnerships – perfect for companies in the AI, productivity, or developer tools space.

---

**Star this repo if Natively helps you succeed in meetings, interviews, or presentations!**

---

## FAQ

#### Is Natively really free?

Yes for personal, educational, research, and non-commercial use. Natively is source-available under a personal-use source license. Bring your own API keys (Gemini, OpenAI, Anthropic, etc.) and pay only for what you use, or use it **100% free** with a local Ollama instance. If you'd rather not set anything up, a 30-minute free trial starts with your first meeting, and [Natively plans](#natively-plans-ready-to-use-no-api-keys) start at $8/month, $80/year, or a one-time $5 pack. Commercial use requires a separate written license.

#### Do I need API keys?

No. Install Natively and start a meeting: with no AI set up, a 30-minute free trial starts on its own, using Natively's own AI and transcription. After that, a Natively plan or pack gives you AI, live transcription and web search on one key that you paste once. Bringing your own keys or running local models is optional, for anyone who prefers it.

#### Is Natively fast, and does it slow my computer down?

Natively 4.0 is made to stay light during a live call. On our Windows test computer the home screen is ready in 3.0 seconds and the app takes about 430 MB of memory at rest, down from 740 MB. It is less than half the size of the version before: about 325 MB to download on a Mac, and about 720 MB on a Mac and 840 MB on Windows once installed. Long files are read in the background, so adding one does not freeze the app. [All the numbers](#how-fast-and-how-big-is-natively).

#### Does Natively work with Zoom, Teams, and Google Meet?

Yes. Natively uses a Rust-based system audio capture that works universally across any desktop application, including Zoom, Microsoft Teams, Google Meet, Slack, and Discord.

#### Is my data safe?

Natively is built on **Privacy-by-Design**. By default, all transcripts, vector embeddings (Local RAG), and keys are stored locally on your machine. The app reports which features are used and how often, linked to your install and to your trial or account if you have one, and never what you say, see or type. You can turn this off under Advanced in **Settings → General**; see [PRIVACY.md](PRIVACY.md).

#### Can I use it for technical interviews?

Natively is a powerful assistant for any professional situation. However, users are responsible for complying with their company policies and interview guidelines.

#### How do I use local models?

Simply install **Ollama**, run a model (e.g., `ollama run llama3`), and Natively will automatically detect it. Enable "Ollama" in the AI Providers settings to switch to offline mode. For speech, choose **Local Models** in **Settings → Audio** and download one, such as TinyASR, about 40 MB for a group of languages.

#### What is Auto Answer, and is it on by default?

Auto Answer responds without you asking. When the other person finishes a question, an on-device model and an AI judge decide whether it's genuinely aimed at you before anything is written, and Natively either answers or stays silent: rhetorical asides and questions meant for someone else are ignored. It is **off by default**; enable it in **Settings → General**. It is part of Natively Pro, or free when you share the transcripts of the meetings where it runs.

#### Do I need the browser extension?

No — it's optional. It adds one thing: pressing **⌘/Ctrl+Y** hands the page you're currently reading to Natively, so a job description, a coding problem, or a page of documentation becomes context for your next answer. Without it, screenshot OCR still covers anything on screen.

#### How does Natively compare to Cluely?

Cluely is a cloud-based tool (Pro $24.99 a month billed yearly) that stores all data on their servers. In mid-2025, Cluely suffered a data breach that exposed personal information, transcripts, and screenshots of 83,000 users. Natively is free for personal/non-commercial use with your own keys, ready to use with no keys from $8/month, source-available, and stores your meetings on your device. It supports any LLM (not just one vendor), offers local AI via Ollama, and has battle-tested stealth mode. Natively has never had a data breach, and your transcripts are not kept on our servers to be breached (unless you choose to share them to improve Auto Answer).

#### Is stealth mode actually undetectable?

In the meeting apps we test, yes. Natively hides from the dock, disguises process names as harmless system utilities (Terminal, Activity Monitor, System Settings), and syncs state across all windows. It has been hardened across five major releases and tested against screen share detection in Zoom, Teams, and Google Meet. This is best-effort, not guaranteed: on macOS 15.4+ Apple can let modern capture tools see it anyway, and a phone camera always can.

#### Does Stealth Typing hide that I am typing?

No. Stealth Typing takes your keys before the app underneath sees them (a low-level keyboard hook on Windows, an event tap on macOS), so the meeting app or browser keeps focus while the text goes to Natively's overlay. The focused page does **not** receive `keydown`, `keyup`, `beforeinput` or `input` for those keys. That is on purpose, and it is not invisibility: a page that asks you to type, or proctoring software running on the computer, can still notice a focused page that gets no keystrokes. Treat Stealth Typing as a way to keep focus, not as a promise that your typing can't be observed.

#### Zoom shows my overlay in screen share — how do I fix it?

Google Meet, Teams, and QuickTime hide Natively automatically — nothing to configure. Zoom is the one exception: whether it respects Natively's "don't capture me" flag depends on one setting.

Go to **Zoom → Settings → Share Screen → Advanced → Screen capture mode** and choose **"Advanced capture with window filtering."**

<p align="center">
  <img src="assets/help/zoom-screen-capture-mode.png" width="560" alt="Zoom Settings → Share Screen → Screen capture mode set to Advanced capture with window filtering">
</p>

The "...with window filtering" modes tell Zoom to leave out windows that mark themselves as private, which is exactly what Natively does. **"Advanced capture without window filtering"** grabs the raw screen and will show Natively, so avoid it.

#### Does Natively work on LeetCode and HackerRank?

Yes. Natively's screenshot + OCR captures any visible coding problem and returns a full solution through the invisible overlay. It works on LeetCode, HackerRank, CoderPad, Codility, HackerEarth, Karat, and any browser-based coding environment.

#### Is Natively detectable during coding interviews?

For standard online assessments (LeetCode, HackerRank, CoderPad, etc.), Natively is built not to be seen: Process Disguise can present it as Terminal, System Settings or Activity Monitor, and the overlay stays out of screen recordings and screen shares. Stealth is best-effort, not guaranteed, and it is **not** designed to bypass dedicated proctoring software like Pearson VUE, ProctorU, or Respondus Lockdown Browser, which operate at the OS level.

#### Is Natively a free alternative to Interview Coder?

Yes. Natively covers what Interview Coder is known for (screenshot OCR, real-time coding help, an invisible overlay and a process-level disguise) and adds behavioral interview support, Visual Answers for system design, local RAG memory, and a choice of a ready-to-use plan or any LLM you bring. Free for personal use with your own keys.

#### Is Natively stealthier than Interview Coder?

Natively disguises its process on macOS and Windows, as Interview Coder does, and puts more layers around it: tooltips, dialogs, dropdowns and notifications are kept out of screen shares, there is no Dock, taskbar or tray icon in Undetectable mode, and third-party analytics switch off while it is on. Interview Coder is paid; Natively includes all of this free for personal use. No tool can honestly promise to be undetectable, and we don't.

#### Can Natively draw system design diagrams during an interview?

Yes. Visual Answers draws system designs, flowcharts, sequence diagrams, ER diagrams and charts live inside the answer. Ask in any of the nine modes, by voice or by typing, in English, Spanish, Russian, Chinese or Japanese.

#### What is the best free alternative to Cluely, Interview Coder and Final Round AI?

Natively is free for personal use with your own API keys, or ready in a minute with no keys on a 30-minute free trial and plans from $8/month. It stores your meetings on your machine, works with any LLM or fully offline with Ollama, and includes its full stealth feature set, Visual Answers and meeting notes at no cost.

---

## Alternatives Natively Replaces

Natively is a free-for-personal-use, source-available alternative to:

| Tool                | What Natively replaces                                                              |
| :------------------ | :---------------------------------------------------------------------------------- |
| **Cluely**          | Real-time AI meeting copilot — without the $24.99/mo fee or data breach risk        |
| **Final Round AI**  | Live AI interview copilot — without a paid plan for live help or a proctor-visible taskbar icon |
| **LockedIn AI**     | Real-time interview assistant — without cloud lock-in or $69.99/mo                  |
| **Interview Coder** | AI coding interview helper, with matching process-level stealth, Visual Answers and the full interview loop, for free |
| **Parakeet AI**     | Live meeting assistant — with local RAG memory and full history dashboard           |
| **Metaview**        | Automated meeting notes — source-available and locally stored                       |
| **Otter.ai**        | Transcription and meeting summaries — without cloud storage                         |
| **Fireflies.ai**    | Meeting recorder and AI notetaker — fully local storage                             |
| **Teal**            | Job search and interview assistant — your data on your device, free for personal use |

---

`ai-assistant` · `meeting-notes` · `interview-helper` · `cluely-alternative` · `cluely` · `lockhead-ai` · `lockheed-ai` · `parakeet-ai` · `interview-coder` · `final-round-ai` · `metaview-alternative` · `otter-ai-alternative` · `fireflies-alternative` · `local-ai` · `ollama` · `electron` · `privacy-first` · `source-available` · `real-time-transcription` · `interview-copilot` · `ai-meeting-assistant` · `moltbot`

---


## Star History

<a href="https://star-history.com/#evinjohnn/natively-cluely-ai-assistant&Date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=evinjohnn/natively-cluely-ai-assistant&type=Date&theme=dark" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=evinjohnn/natively-cluely-ai-assistant&type=Date" />
   <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=evinjohnn/natively-cluely-ai-assistant&type=Date" />
 </picture>
</a>

<!-- SEO: free ai interview copilot · cluely clone · cluely alternative · source-available cluely · cluely free version · cluely github · interview coder alternative · interview coder free · interview coder source-available · free interview coder · leetcode ai assistant · hackerrank ai helper · coding interview ai · undetectable coding interview ai · ai for leetcode · ai coding interview assistant · final round ai alternative · lockedin ai alternative · parakeet ai alternative · free interview cheating tool · ai interview assistant · real-time interview ai · undetectable interview ai · best ai interview tool 2026 2027 · lightweight ai interview assistant · fast ai interview copilot · low memory meeting assistant · source-available interview ai · stealth interview ai · interview cheating software · ai copilot interview · free interview ai · source-available cluely clone · leetcode cheating tool · hackerrank cheat · coding interview cheat sheet ai -->

<sub>
free-ai-interview-copilot · source-available-cluely · cluely-alternative · cluely-clone · interview-coder-alternative · final-round-ai-alternative · lockedin-ai-alternative · ai-interview-assistant · real-time-interview-ai · undetectable-interview-ai · stealth-mode · local-ai · ollama · byok · rag · electron · rust · privacy-first · meeting-assistant · interview-helper · source-available-interview-ai
</sub>
