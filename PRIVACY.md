# Privacy Policy

_Last updated: December 28th 2026_

This policy describes how **Natively** — the desktop application, the **Natively Pro** licensed features, and the **Natively API** managed service — handles your data. We've tried to write it like a person, not a lawyer.

If anything's unclear, email **privacy@heynatively.com**. We aim to reply within 24–72 hours on weekdays.

---

## 1. Who we are

Natively is built and operated by a single developer based in **Kochi, Kerala, India**. For the purposes of applicable data-protection law (including India's Digital Personal Data Protection Act, 2023, and the EU General Data Protection Regulation where it applies):

- **Data fiduciary / controller:** Evin John, the developer of Natively.
- **Contact:** privacy@heynatively.com
- **Grievance Officer (India IT Rules 2021):** Evin John — privacy@heynatively.com — we acknowledge complaints within 72 hours on weekdays and aim to resolve them within 30 days.

If you're using Natively on behalf of an organisation (under a bulk or team licence), that organisation is a separate data controller for the data of its own users, and you should also consult its own privacy policy.

---

## 2. The short version

We've designed Natively to keep as much of your data on your device as possible. In practice that means:

- **Audio you capture, screen content, transcripts, notes, and meeting history are stored locally on your device** in a SQLite database. They are **not** uploaded to a Natively-operated server, unless you choose to share meeting transcripts to improve Auto Answer (§3.7). When you use Natively speech-to-text (the Natively API or the Free Trial), our server's own log keeps short excerpts of the transcript for up to 30 days (§4.4).
- When **Apple Speech** is selected, microphone and system audio are transcribed by Apple's on-device speech framework. The audio is not sent to Natively or a cloud speech provider. macOS may contact Apple to download the selected language's speech asset.
- When you use a cloud AI, speech-to-text, or search feature, **the relevant text or audio leaves your device only to be processed by the provider you've chosen** (e.g., OpenAI, Anthropic, Google, Groq, DeepSeek, Deepgram, ElevenLabs, Azure, IBM, Soniox, Alibaba Cloud (Qwen ASR), Tavily). The result comes back to your device.
- For **paid products** (Natively Pro, Natively API), we **do** store a small amount of operational data on our servers — your license key, hardware identifier, plan, billing email, and quota counters. We need this to make billing and licensing actually work. We do not store the content you generate, apart from the short transcript excerpts in our server log described in §4.4.
- For the **Free Trial**, we additionally store anti-abuse signals (rate-limited IP, trial tokens, basic usage counters). The trial **starts by itself** the first time you start a meeting with no AI of your own set up, and the meeting overlay tells you when it does. It then runs for 30 minutes on the clock, across meetings. While it runs, your meetings' audio and your questions are processed through the Natively API (§4.4).
- **Every installation**, paid or not, reports **product-usage events** to our own servers: that the app was opened on a given day, that a meeting was held, which features were used, that a trial was started, that a plan page was opened, and the like. They are **linked to your device and, if you have one, your trial, Natively key or Pro licence**. They cannot contain anything you say, see or type. They are on by default, and you can turn them off. See §3.2.1.
- Installed copies also send **diagnostics** to our servers: timings, errors, which provider and model answered, how much sound each audio channel picked up in a meeting, how the app is set up (your settings, the models you picked, which on-device models are installed) and what kind of computer it runs on. They are **linked to your device and account**, so we can find them when you contact us, and our server passes them to our log, error-tracking and analytics services (Axiom, Sentry, PostHog). They are built so they don't contain anything you say, see or type, and they never contain a key; error messages are sent with personal details removed. They are on by default, and the same switch turns them off. See §3.2.2.
- When you buy or activate a licence, we keep your IP address, country and browser or app details for **180 days** to protect against card fraud and chargebacks. See §3.3.1.
- We **do not sell** your data. We **do not use your content to train AI models**, except the meeting transcripts you choose to share to improve Auto Answer (§3.7). The desktop app also sends anonymous usage events to **Google Analytics**: that the app was opened or closed, which feature or AI model was used, and how long a session lasted. These events never contain anything you say, see or type, and IP addresses are anonymised. We don't use advertising or marketing trackers inside the desktop app.

The rest of this document explains those flows in detail.

---

## 3. What we collect, store, and process

Different categories of data are handled in different places. This section is the source of truth for what goes where.

### 3.1 Stays on your device — never sent to us

These never leave your device unless you choose a feature that sends a specific portion to a third-party provider (see §4), or you choose to share meeting transcripts to improve Auto Answer (§3.7):

- **Audio captures** (microphone and system audio).
- **Screen captures** (when you take or trigger one).
- **Transcripts** generated by speech-to-text.
- **Meeting notes, summaries, exports**, and anything you generate inside the app.
- **Settings &amp; preferences** (stored via `electron-store` in the standard OS application-support directory).
- **Your custom context files** (resumes, notes, JDs, knowledge base).
- **Your local Git folders**, when you select some in Settings › Retrieval. They are searched on your device. The lines that match a question are sent only to the AI providers you turn on for them there; every provider is off until you do. Before it answers, such a provider can also get the names and first comments of up to 80 files that share words with the question, to say which ones to read, even when the answer then uses no code. An answer can be prepared a moment before you ask for it, as with your reference files. An answer that names or quotes the code, or that is to a question about it ("our code", "which file"), is shown on your screen, on your phone while Phone Mirror is on, and on the saved meeting's own page. Everything else that reads the conversation or the meeting (the next prompts to other providers, notes, exports, share links, integrations) gets a note in its place. Any other answer is treated like the rest of the conversation, even when it retells the code in ordinary words. When a question is not in English, it may first go to one of your AI providers, never with any code, to be put into English for the search; with it goes the question before, when the new one only makes sense after that one.
- **Local SQLite database** containing meeting history.
- **Crash reports**: when one of the app's processes crashes, Electron's crash reporter writes a report in the app's own folder. It can hold a copy of some of the app's memory at that moment, so it never leaves your computer: the app reads it there and sends only the content-free summary described in §3.2.2. Uploading these reports to any crash server is turned off.
- **Your bring-your-own-key (BYOK) provider API keys** when you use the desktop app outside the Natively API. These are stored locally on your device. We do not transmit them to our servers, and we strongly recommend keeping your computer protected by full-disk encryption — `electron-store` itself stores its data as readable JSON, so anyone with file-system access to your device could otherwise read those keys.

### 3.2 What we store on our servers — only for paid products and the Free Trial

For Natively Pro, the Natively API, and the Free Trial we maintain a small operational record. Specifically:

| Data | Purpose | Retained for |
|---|---|---|
| License key | Activate &amp; validate your Pro license | Duration of the licence + tax-record retention period (typically 7 years under Indian GST &amp; income-tax rules) |
| Hardware identifier (device fingerprint) | Bind a Pro licence to your device(s); enforce per-licence device limit; tell which device a request, a diagnostic or a review came from | Same as license key |
| Plan / product / order ID | Operate billing, refunds, and support | Same as above |
| Billing email | Send order confirmations, renewal notices, security &amp; terms updates, and support | Until you ask us to delete the account, plus any period required by tax law |
| Quota counters (AI / STT / search) | Enforce plan limits and bill correctly | Rolling — counters reset per cycle; aggregate history kept for accounting |
| Usage ledger — a record of each AI, search and speech-to-text request we run for you: timestamp, endpoint, provider and model name, token and duration counts, and whether it succeeded or failed | Bill correctly, investigate billing disputes and refunds, diagnose failures, and meet statutory accounting-record obligations | 8 years from the date of the event (Companies Act 2013 record-keeping; GST records for 72 months from annual-return filing) |
| Licence activity — a timestamped record, at most once every 6 hours, that your licensed application contacted our servers to check its entitlement | Confirm a licence was in active use, investigate billing disputes, detect licence sharing | Same as above |
| Pro licence link — a one-way hash of your Pro licence key (bought through Dodo Payments or Gumroad), matched to your purchase. For a licence bought on Gumroad, the app sends the key itself to our server once so we can look the purchase up with Gumroad; for this link we keep only the hash. Two features also send the licence key itself to our server, with each request they make, so it can check the licence: the repository brief, and the download of the on-device Auto Answer model when you have no accepted Natively key | Know which customer an event, a diagnostic or a review comes from, as we already can for a Natively key | Same as license key |
| Devices on your account — which devices and installations have used your Natively key or Pro licence, and when first and last | Join a device's history, including the time before you entered your key or licence, to your account, so we can answer a support question | 13 months |
| Request log — one line for each request your app makes to the Natively API (AI, speech-to-text, search, documents, key and licence checks): the time, the endpoint, the result code, how long it took, which provider served it, which Natively account or trial it was for, and your device | Diagnose failed or slow requests and answer support questions about a particular customer | 90 days |
| Feature activity reported by the app — which built-in feature ran (for example Technical Interview or Meeting Copilot), whether it completed, failed or was cancelled, how long it took, and a category for any error | Understand which features are used, diagnose failures, and evidence usage in a billing dispute where the work ran on your own device and our servers therefore never saw it | Same as above |
| App context — application version, operating system, and a random installation identifier generated on your device | Tell one installation of your licence apart from another, and reproduce version-specific bugs | Same as above |
| Diagnostics — timings and counts from the answer pipeline (how long a step took, how many documents were consulted, whether re-ranking ran), errors and crashes, how the app is set up, and what kind of computer it runs on (§3.2.2) | Diagnose slow or failing behaviour | 30 days in Axiom; error events up to 90 days in Sentry; the short list sent to PostHog for as long as our PostHog plan keeps data (§3.2.2) |
| Free Trial token, started_at / expires_at | Provide and time-limit the trial | Until 90 days after trial expiry |
| Anti-abuse signals (rate-limited IP, multi-account heuristics) | Prevent trial farming, refund-rebuy abuse, license sharing | Up to 12 months from last signal |
| Purchase and licence security records: IP address, country, user agent, times (§3.3.1) | Prevent card fraud and answer payment disputes | 180 days, then deleted |
| Support correspondence | Answer your questions and keep a record of what we agreed | Up to 3 years from the last message in the thread |

We do **not** store the audio you capture, the screen content you capture, your transcripts, your prompts, or your generated outputs on our servers, except the meeting transcripts you choose to share to improve Auto Answer (§3.7) and the short transcript excerpts our server logs when you use Natively speech-to-text (§4.4).

This applies to the usage ledger too. The ledger records **that** something happened — when,
through which endpoint, on which model, whether it succeeded, and how much of your quota it
used. It never records **what** it was about. No prompt text, answer text, résumé or
job-description content, meeting transcript, document content, clipboard content, keystroke
or screenshot is written to it, and neither is any provider API key: your Natively key
appears only as a one-way hash that cannot be reversed back into the key.

**Reviews.** When you rate Natively in the app, we store the rating and anything you write, the
app version and operating system, your device identifier, and your Natively account or Pro licence
if you have one. If you have neither and choose to add your email to the review, we use that email
only to reply to you about your review.

The installation identifier is a random value generated on your device the first time the app
runs. It is not derived from your hardware. One licence may have several installations, and we
record them separately so we can tell them apart. The hardware identifier is a different value:
it does identify your computer, and the app sends it for the purposes listed in the table above
and in §3.2.1 and §3.2.2.

Where the app reports its own feature activity to us, we label those records as
**self-reported by the application** and keep them separate from what our servers observed
directly. We do not present the two as the same kind of evidence, because they are not: the
first is a report from software running on your computer, and the second is something our own
systems executed and measured.

### 3.2.1 Product-usage events — what every installation reports, and who it is linked to

The desktop app reports product-usage events to our own servers, whether or not you have bought
anything. We use them to follow how people move through the product: who installs it, who holds a
first meeting, who tries it, who pays, where the others stop, and who comes back. They go to us
only, not to an analytics company. (The diagnostics in §3.2.2 are separate events, and are
passed on to the services named there.)

**These events are linked to you, not anonymous.** Each one is tied to your device, and, when you
have a trial or an account, to that trial or account.

| Data | Purpose | Retained for |
|---|---|---|
| Hardware identifier (the same device fingerprint used for trials and licences) and a random installation identifier | Recognise the same device across launches and reinstalls, and tell installations apart | 13 months |
| Your trial or your Natively account, worked out by our server from the trial token, Natively key or Pro licence (a one-way hash of it) the app sends with the request (through the account: your billing email and plan) | Know which trial or customer an event belongs to | 13 months |
| Usage events — the app was opened for the first time; the app was used on a given day; a getting-started step was shown or completed; a meeting started or ended (including one cut short because the app was closed), how many whole minutes it lasted, how many answers it produced and how many lines of transcript (a count, never the text); when Auto Answer ran in it, counts of the questions it considered, answered by itself, stayed silent on while you pressed for an answer, and had replaced by your own press, how many it decided on your device, which built-in mode type was active (or that it was one of your own modes) and which on-device model build was installed, never the questions or the answers; an answer could not be given, and the kind of reason, chosen from a fixed list (for example: no AI is set up, a key was refused, the request timed out) and never the provider's message; live transcription stopped, and the kind of reason, chosen from a fixed list (the speech service refused the key, the speech minutes or credits ran out, it kept failing, or an on-device model could not start), never the provider's message; which features you used that day; a card or a locked feature was shown, and what you chose; a free trial was started, or could not be and why; a checkout page was opened, and from which screen; on Settings › Plans & Billing, which plan cards a mouse or pen rested on and for how many whole seconds, and how many times Monthly / Yearly was switched; your answer to the card *What's stopping you?*, one of eight fixed choices, or that you closed it or chose *Don't ask again*; your answer to the card *Where did you find us?*, one of twelve fixed choices, or that you closed it or chose *Don't ask again*; a licence key or API key was entered, and whether it was accepted | Understand how the product is used, where people give up, and what leads to a purchase | 13 months |
| The state of the installation at that moment, as yes/no values — whether it is on a trial, has a plan, has a Pro licence, or uses its own AI keys — with the application version and operating system | Compare those groups | 13 months |
| Country — a two-letter country code that our server works out from the network address the request arrives from | See roughly where in the world the app is in use, and show it per country on our website (see below) | 13 months |
| Connection check (Usage statistics on) — only when a request to our servers (a key you saved, the Pro check, transcription or another call) cannot reach them: the error code of each step (name lookup, secure handshake with and without your computer's own certificates, our server's answer), whether two public connectivity-check sites loaded, whether a proxy is set (never its address), how many minutes your computer's clock differs from the internet's, how many system certificates were read and added, and, if something re-signed the connection, which security product it is — from a fixed list such as Kaspersky, ESET, Zscaler, or "other"; and the kind of error that started the check, from a fixed list (for example a timeout or a connection that was reset), never the error's text | Tell a blocked connection from a broken one, fix it for you where we can, and count how many people are affected | Same as the events above; at most one report every 30 minutes |
| How the app ran (Usage statistics on) — when the app starts, how its previous run ended (you quit it, it updated or restarted, the computer shut down, it crashed, or it stopped without a word), how many whole minutes it ran, whether a meeting was still running, how many of its own window or helper processes failed, and, from fixed lists: where in the app's code a crash happened, which of the app's files failed to load at start-up and the kind of failure (for example a missing file or a file an antivirus blocked, never the file's location on your computer), the last thing the app recorded, the computer's last sleep, wake, lock or unlock signal and how many minutes before the end it came, how many app windows were open, whether the app ran with graphics acceleration turned off after its windows kept crashing, which kinds of on-device model it had loaded (speech-to-text, document search, the question router, the Auto Answer model), how much memory it used at its last check, whether it had stopped responding when it ended and for how long, the processor type and the operating system version. And, at the moment one of the app's own windows or helper processes fails while the app keeps running: which kind of process, the kind of failure, which app window it was (from a fixed list such as the launcher or the meeting overlay), whether a meeting was running, and how many minutes the app had been open | Find and fix crashes, including the ones after which people stop using the app | Same as the events above; at most five failure reports per run |

Every event is a fixed name with fixed choices, whole numbers, or yes/no values. No field in it
can hold text, so an event cannot contain anything you say, see, type or paste, a file name, a
meeting title, the name of a model, or a key. A count of answers is a number; the answers are
never sent. We do not store your IP address with usage events.

**Country.** Our server reads the address a request arrives from once, to look up the country in
a database it keeps on its own disk (IP geolocation by [DB-IP](https://db-ip.com)), and stores the
two-letter country code with the event. The address is not stored with the event and is not sent to anyone for
this lookup. Nothing finer than the country is kept: no region, city or network.

**Plans & Billing and the purchase question.** While Settings › Plans & Billing is open, the app
notes which plan cards a mouse or pen rested on (from 0.6 seconds; touch is not counted) and
reports, when you leave the page, the whole seconds per card, which card held it longest, and how
many times you switched between Monthly and Yearly. Never where the pointer was, and nothing you
typed. If you opened a checkout page while you had no paid plan and, at least 2 hours later, still
have none, the launcher may show a card asking *What's stopping you?* It is never shown during a
meeting, at most once every 14 days and 3 times in all, and **Don't ask again** stops it for good.
Each tap sends one event with the plan and screen of that checkout: the answer you pick, one of
eight fixed choices (for example "Too expensive" or "Still trying it"); or that you chose **Not
now** or closed the card; or that you chose **Don't ask again**. There is no text box. To know when to ask, the app
keeps on your device the time, plan and screen of the last checkout it opened, and whether you
already had a paid plan then. It records that only while Usage statistics is on. If you turn Usage
statistics off later, the stored checkout stays on your device but is no longer used or sent, the
card is not shown, and the plan-card seconds are not reported.

**Where you found us.** In the first 7 days after installing, and only while Usage statistics is
on, the launcher may show a card asking *Where did you find us?* It is never shown during a
meeting, at most twice (2 days apart after **Not now**), and **Don't ask again** stops it for
good. Each tap sends one event: the answer you pick, one of twelve fixed choices (Google, ChatGPT,
Claude, Perplexity, Gemini, Reddit, YouTube, X, GitHub, Instagram, a friend, or elsewhere); or that
you chose **Not now** or closed the card; or that you chose **Don't ask again**. There is no text
box: never a link, a name or anything you type.

**Connection check.** When a Natively key, the Pro check or any other request to our servers fails because they cannot be reached,
the app runs a short check to find out why and tells you the result on your own screen. If the cause is
a stale certificate stored on your computer, it also undoes that for the session and tries again, and takes the undo back if that did not help. With
Usage statistics on, the check also asks two public connectivity-check addresses (Cloudflare and Google)
for nothing but their response, to tell "our servers are blocked" from "your internet is down", with no
key, no header and no body, and sends the result to us as one more of these fixed events. With Usage
statistics off, the check makes no request to anyone but Natively and sends us nothing. The report holds
names from fixed lists and whole numbers only: no address, no host name, no certificate text, no key and
nothing you typed. The name of a security product is looked up from a fixed list in the app; anything not
on the list is reported as "other".

**Diagnostic report (only if you click it).** When the connection check finds something it could not fix,
Settings › Plans & Billing offers **Send diagnostic report to Natively**. Nothing is sent unless you click
it. **What's sent** shows the exact text first, and **Copy report** lets you e-mail it to us instead. The
report is the connection check's result (the same fixed-list names and numbers as above) and the last 400
lines (at most 60,000 characters) of the app's own log file, `natively_debug.log`. If you have switched on
detailed logging (Settings › General › Advanced), which can put meeting text in that log, the log is left
out and only the connection check's result is sent. The app already hides
keys and tokens when it writes that log; before sending it hides them again, and also e-mail addresses,
identifiers, network addresses, and your user name in file paths. The log can still contain other text the
app wrote, such as error messages, feature names and the host names it contacted; read the preview. It is
stored with your installation identifier, app version, operating system, a country code and a one-way hash
of your network address (never the address), is used only to work out why the connection failed, and is
deleted after 30 days. At most five reports a day per installation. You can ask us to delete one earlier,
quoting the reference shown after sending, at **privacy@heynatively.com**. This works whether or not
Usage statistics is on, because it is your decision each time.

**Shown on our website.** Our website shows where the app was open in the last 24 hours. For each
country it shows a whole percentage and a shade of colour, and never a number of people. Nothing
about a single installation is published, and nothing is shown at all when fewer than 50
installations reported in that time.

**Registering the installation.** Before it reports anything, the app registers its installation
with our server once: it does a short calculation in the background (about a second on most
computers, never during a meeting) and receives a token that it sends with later events. This
exists to stop made-up installations being reported to us; it sends nothing about you.

**What gets linked.** Events from one device are joined into one history, so we can see the steps
one person took. When you start a free trial or use a Natively key, those events are linked to that
trial or account, and the same happens when the app holds a Pro licence. Once a key or licence has
been used on a device, that device's earlier events, from before you entered it, are linked to the
account too, including when you bought on our website and not in the app. When you open a checkout page from the app, the link carries your installation
identifier and the screen you came from, and Dodo Payments returns both to us with the purchase, so
a purchase is linked to the installation it started from. Your purchase history is part of the same
record: the purchase, each renewal, a cancellation, a failed renewal payment, and any refund or
chargeback, with the product, amount, currency and billing country. It is tied to your account, and
through your account to the devices it has been used on. This includes free trials and purchases made
before this version of the app. We can look up one person's history by their email or device when we
need to, for example to answer a support question.

**Turning it off.** Open **Settings › General › Advanced** and turn off **Usage statistics**. That
stops these events and discards any that had not been sent yet. It is on by default. It also stops the diagnostics in §3.2.2. It does not stop the request
log, device links and Pro licence link in §3.2: those are part of running the service. Checkout links from the app and licence check-ins carry your install id even when Usage statistics is off. If you email **privacy@heynatively.com**, we will also
delete the events already reported for your device and account.

The switch does not change the records described in §3.2 (the usage ledger, licence activity, the
feature activity a licensed app reports, the request log, the devices on your account and the Pro
licence link). Billing, support and dispute handling depend on those, so they continue whatever the
switch says.

### 3.2.2 Diagnostics from the desktop app

Installed copies of the app also send **diagnostic events** to our own servers, whether or not you
have bought anything, so we can see when something breaks or is slow and fix it, often before anyone
reports it, and so we can see what happened when you contact us. They are linked to your device and,
when you have one, your trial, Natively key or Pro licence.

- **What they contain:** which part of the app ran and how long each step took (for example how long
  the first words of an answer took to appear); which AI, speech-to-text or search provider and model
  were used; errors and the kind of error (for example a key was refused, a connection dropped, or a
  fault in the app itself, with its type, its code, the file and line in our code where it happened, the provider's status and error code when there is one, and the error's own message with keys, passwords, email addresses, file paths, network addresses and web-address parameters removed, at most 300 characters);
  counts and sizes (how many documents were consulted, how many tokens a request used); for each
  answer, what started it (your press, Auto Answer or a chat message), whether Natively, your own key
  or a model on your computer answered, how long the first words and the whole answer took, and how it
  ended (answered, nothing to answer, or the kind of error); for each meeting and each audio channel
  (your microphone and your computer's sound), how many seconds were captured, how many had sound in
  them, how many transcript lines came out (a count, never the text), which speech service was used
  and the kind of audio device; when a setting changes, which one (the AI or speech service, Auto
  Answer, the mode, Undetectable) and what it changed to, never a key; whether the app has permission to use the microphone and to record the screen, and when that changes; the kind of audio devices in use (never their names), when they change, and when capture starts, stops or fails; when app windows open, close, stop responding or crash, when one of the app's helper processes crashes (which helper, such as the on-device speech model's own process, the reason and the exit code), and when click-through or Undetectable is turned on or off; whether each keyboard shortcut could be registered; the results of key, licence and update checks; a summary of how much memory and processor time the app used during each meeting and each run, and a note when memory use gets very high, both with how the memory was divided between the parts of the app, how busy the whole computer was and how much memory it had left; when one of the app's processes crashes in native code, a summary the app reads from the crash report on your computer (the kind of crash, the names of the program files involved and the positions in them, the crashing thread's name, which on-device models were loaded, the names of the last events the app recorded and whether a meeting was running; never the crash report itself, which stays on your computer and holds a copy of some of the app's memory); when the app stops responding for several seconds, how long, which window request began just before it, which on-device models were loaded, the names of the last events and whether a meeting was running; an identifier for each launch of the app and each meeting, and the order of events within a launch; the app version, the operating system and its version, the processor type, the random installation identifier, your hardware identifier, and the country your
  connection comes from (worked out from the address, which is not kept with the event).
- **How the app is set up**, sent once each time the app starts and again when something in it
  changes, so we can tell which setup a fault belongs to:
  - *your computer:* the version of macOS or Windows; the processor and, on a Mac, the model; how much
    memory and disk space there is and is free; the graphics card and whether it draws the windows; how
    many displays, their size and scale; whether it runs on battery; the system language; and the kind
    of folder the app runs from (such as Applications or a disk image). The system version, processor,
    memory and graphics card are also attached to the reports about crashes, freezes, memory, models,
    answers and meeting audio, so we can see when a model was too large for the computer;
  - *your settings:* the switches and choices in Settings that you changed from their default;
  - *AI, speech-to-text and search:* the provider and model you picked for each, their options (such
    as the language and time limits), which services have a key or login saved (that there is one, never
    the key), which providers you switched off, and how many endpoints of your own you added;
  - *models on your computer:* which are installed, their size and precision, and when one is loaded,
    fails to load or stops: how long it took, why, and how much memory was free. For Ollama, also how
    much of the model your graphics card holds, and whether Ollama runs on another computer (never which);
  - *counts:* how many words your dictionary has, how many modes there are, and how many files the
    active mode has, with their sizes and types (such as PDF or CSV).
  When the app did not close normally, the next start also says so: how long it had run, its memory
  use, how much memory was free, the on-device models loaded and the names of the last events.
- **What they never contain:** anything you say, see or type: no audio, transcript, prompt, answer,
  note, document, résumé, screenshot or clipboard content, and no API key, password, licence key
  or hash of one. That includes what you typed into Settings: not your "About you" text, the words of
  your dictionary, the names of your modes, files or endpoints, or the address of a server of your own.
  A model you run yourself is reported as "custom", except a model from Ollama's public library, which
  is reported by its library name. The name of your computer, your user name and the names of your
  displays and audio devices are not sent. The app removes these before sending, and our server removes them again before
  passing anything on. The one-way licence hash described in §3.2 travels with each batch of events
  as a request header, not inside the events. An error message from a provider can occasionally repeat a few words of what was sent to it; we remove what we can recognise and keep at most 300 characters.
- **Where they go:** to our server, which passes them to the services we use to run Natively:
  **Axiom** (log storage, every event), **Sentry** (error tracking, error events only) and **PostHog**
  (product analytics, a short list of events such as the app starting, a meeting starting or ending,
  and errors). Sentry and PostHog receive the installation
  identifier only in a one-way hashed form; Axiom stores it, with your hardware identifier and which
  Natively account, trial or Pro licence it belongs to, so we can match a support request to the right
  person and installation. The app itself holds no key for any of these services.
- **How long:** Axiom, where every event goes, keeps them for 30 days. Sentry keeps the error events it receives for up to 90 days. PostHog keeps its short list of events for as long as our PostHog plan keeps data.
- **When:** in batches about every 30 seconds; while a meeting runs they wait and are sent after it.
  While they wait during a meeting, the app writes them to its folder every minute. What has not
  been sent when you quit the app, or when an error in the app's own code makes it close, is written
  there too. All of it is sent at the next launch. If the app is forced to quit, the computer loses
  power, or the app stops without a chance to save, what had not been written yet is lost: during a
  meeting at most the last minute of it, at other times whatever was still waiting to be sent.
- **Turning it off:** the same **Usage statistics** switch (Settings › General › Advanced), on by
  default, stops them and discards any not yet sent. It does not stop the request log, device links
  and Pro licence link in §3.2. They go to our own server, the one the app already uses, so they are
  also sent while the app is in Undetectable mode.

### 3.3 What payment processors handle

Payments are processed by **Dodo Payments**. Card details, bank details, and similar payment-instrument data are handled by Dodo and are subject to Dodo's privacy policy. We receive transaction metadata from Dodo (order ID, amount, currency, status, billing email, and the installation identifier and screen name the app attached to the checkout link — see §3.2.1) but we do **not** receive or store full card or bank details on our servers. Dodo Payments records your acceptance of our terms, with your network address and browser, when you buy.

### 3.3.1 Purchase and licence security

When you start a checkout, activate a licence, and once a day while a licence or Natively key is saved in the app, we store your network (IP) address, your browser or app details (the user agent), and your country. We keep this for 180 days and use it only to prevent fraud and to answer payment disputes. It is not used for analytics or marketing, and it is not shared, except with our payment provider (Dodo Payments) when a payment is disputed. Checkout links from the app and these licence check-ins carry your install id even when Usage statistics is off.

### 3.4 What software updates send

The desktop application periodically checks for updates. Update checks reach **GitHub's release infrastructure** and transmit:

- The application's current version;
- Your operating-system family and architecture (e.g., macOS arm64, Windows x64, Linux x64).

This is the standard data sent by any GitHub-hosted update check and is governed by GitHub's privacy policy. No personal identifiers are sent.

### 3.4.1 In-app messages

The app asks our server once a day (by default) which messages it should show, sending the same account details it sends for other requests, its version and platform. When Usage statistics is on, we record which messages were sent to, shown to and clicked by your account or install, to measure them. With Usage statistics off, nothing about messages is recorded.

### 3.5 Phone Mirror (Beta)

When you pair the desktop app with a phone via the Phone Mirror beta feature, a short-lived pairing token is generated and used to establish the connection. The session content (the mirrored screen and notifications) is **not** stored on our servers. You are responsible for the security of any device you pair and for the network on which the pairing happens.

### 3.6 Google Calendar (optional)

Connecting Google Calendar is optional. If you connect it, Natively asks Google for **read-only** access to your name and email address (to show which account is connected), the list of calendars you have turned on, and the events on those calendars. Natively cannot add, change, or delete anything in your calendar.

We use this data only for the calendar features you see in the app:

- showing your upcoming meetings, with a Join button that opens the meeting link stored in the event;
- linking a session you start to the calendar event it belongs to, so the saved notes carry that meeting's title, time, and attendees;
- naming the speakers in your notes: your own first name and, in a one-to-one meeting, the other attendee's first name;
- filling in the recipients of a follow-up email, which opens as a draft in your own Gmail. Natively never sends email for you.

The app fetches calendar data directly from Google to your device. The sign-in tokens are encrypted with your operating system's secure storage, and the details of an event are kept on your device with the meeting they belong to. Your calendar events are **not** stored on a Natively-operated server. Two things derived from this data leave your device:

- When Natively writes notes, answers, or a follow-up for a meeting, the text it sends to the AI provider you have chosen (see section 4.2; this can be Natively AI) can include the meeting's title and those speaker first names.
- To show attendee pictures, the app asks Gravatar for an image using a SHA-256 hash of each attendee's email address. The address itself is not sent.

**Limited Use.** Natively's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. The use of raw or derived user data received from Workspace APIs will adhere to the Google User Data Policy, including the Limited Use requirements. We do not use Google user data, whether raw, aggregated, or derived, to create, train, or improve foundational or generalized AI or machine-learning models, and we do not transfer it to anyone for that purpose. We do not sell it or use it for advertising.

You can disconnect at any time in Settings › Calendar, which deletes the stored tokens from your device. You can also remove Natively's access from your [Google Account](https://myaccount.google.com/permissions).

### 3.7 Sharing meeting transcripts to improve Auto Answer (optional)

Auto Answer is part of Natively Pro. You can also use it **without Pro** if you agree to share the transcripts of the meetings where it runs, so we can teach it when to answer and when to wait. Pro and Free Trial users can choose to share too; for them it is optional. Nothing is shared until you agree in the app, and the app shows you this list before you do.

- **What is sent:** the full transcript of each meeting in which Auto Answer was on, **including what the other people in the meeting said, what you typed to Natively during the meeting (your questions and anything you pasted), and Natively's AI answers**. Each line carries only whether it is marked as yours (what you said or typed) or as someone else's (what others said, and the AI's answers), and how far into the meeting it came. With it: the meeting mode, its length, the day (not the time), the app version, your operating system, your installation identifier, your licence or trial (if you have one), and the consent version and time you agreed.
- **Removed on your device before sending:** e-mail addresses, phone numbers, web links and long numbers, and the names the app knows for that meeting (yours, your calendar invitees' and the names shown in the call), which become "[name]". Other names, and everything else that was said or typed, are **not** removed, so the transcripts can still identify you or others.
- **Never sent:** audio, screenshot images, your notes, meeting titles and calendar events.
- **If you agreed before 17 November 2026:** the earlier version of this list said AI answers were never sent, but they and your typed questions were sent with the transcript. From Natively 3.2.1 the app asks you again with this list, and shares nothing more until you agree.
- **What we use it for:** only to train and test the models behind Auto Answer. We do not sell it, use it for advertising, or publish it. To label and train, we may process it with the service providers we use for that: Anthropic (Claude) to label examples and Modal to run training. Storage is in our database at Supabase (Tokyo region).
- **Legal basis:** your consent for your own data. For the other people in the meeting, our legitimate interest in improving Auto Answer, with the safeguards above; you must tell them where the law requires it (Terms §10.1).
- **How long we keep it:** at most **2 years** from when we received it.
- **Stopping and deleting:** turn off **Share transcripts to improve Auto Answer** in Settings › Intelligence. Nothing more is sent, and anything not yet sent is deleted from your device. If you use Auto Answer without Pro, it stops when you stop sharing. To have transcripts we already received deleted, email us (§9) with your licence key or the email you bought with, and we delete what we can match to you.

---

## 4. Where your data goes when you use AI / STT / search features

This is the most important section of the policy, so it's spelled out in detail.

When you use a feature that calls a third-party provider, the relevant input — usually a transcript, a prompt, or an audio chunk — is sent **directly from your device to that provider** to be processed, and the provider's response is sent back to your device. We do not relay this content through our servers (with one exception: the Natively API, where we relay through our infrastructure to provide a single managed endpoint).

The data sent to a provider is **not anonymised** — transcripts and prompts contain whatever you spoke or typed, including names, places, employer details, and the content of conversations. Please be mindful of what you send to a provider, just as you would be with any cloud service.

### 4.1 Speech-to-text providers

**Apple Speech** and the local Whisper models process captured audio on your device. Apple Speech uses the speech assets managed by macOS; the operating system may contact Apple to download a language asset the first time it is needed, but Natively does not send captured audio to Apple for transcription.

If you select a cloud speech-to-text provider instead, audio chunks may be sent to one of:

- **Natively STT** (operated by us, billed via the Natively API)
- **Google Cloud Speech-to-Text**
- **Groq** (Whisper via Groq)
- **OpenAI** (Whisper)
- **Deepgram**
- **ElevenLabs Speech-to-Text**
- **Azure Speech Services** (Microsoft)
- **IBM Watson Speech-to-Text**
- **Soniox**
- **Qwen ASR** (Alibaba Cloud Model Studio, Beijing region)

Each of these providers has its own privacy policy and data-retention behaviour. We encourage you to review the policy of any provider whose key you configure. By default, most of these providers do **not** use API audio for model training, but check the current terms before sending sensitive content.

### 4.2 AI / language-model providers

Depending on your settings, prompts and transcripts may be sent to one of:

- **Natively AI** (operated by us, billed via the Natively API; routes to one or more underlying models, mainly DeepSeek, and also Google Gemini)
- **DeepSeek** (the main model behind Natively AI) — processes and stores data in China; see DeepSeek's terms
- **OpenAI** (GPT family) — does not train on API data by default
- **Anthropic** (Claude family) — does not train on API data by default
- **Google** (Gemini family) — different defaults for free-tier vs paid; see Google's terms
- **Groq** (open-weights models hosted by Groq) — does not train on API data by default
- **Ollama** (local model running on your own machine — no data leaves your device)

By default, OpenAI, Anthropic, and Groq do not use API content to train their models. Google's behaviour depends on the tier. We encourage you to review the current terms of any provider whose key you configure.

### 4.3 Search providers

The search feature (where enabled) calls **Tavily** or, where you've configured it, another search provider. The query you've entered is sent to the search provider; the results are returned to your device.

### 4.4 Natively-managed services

When you use the **Natively API** (instead of BYOK), your inputs flow through our infrastructure to one or more of the providers listed above, and the response flows back. We do **not** persist the content of these requests, with one exception: when you use Natively speech-to-text, our server writes short excerpts of the transcript to its own log (up to 180 characters per log line, including lines still being transcribed), tagged with a one-way hash of your key, or with your trial. Our hosting provider, Railway, keeps that log for up to 30 days. It is used only to diagnose transcription problems and is not passed to Axiom, Sentry or PostHog. We do log request metadata (timestamp, endpoint, status, duration, provider, plan, quota usage, and which account and device it came from) for billing, support, abuse prevention and quality monitoring; that metadata is retained for up to 90 days (see the request log in §3.2). When one of our servers fails a request, the failure is recorded with our error-tracking service, Sentry: which endpoint, the status, a request id, and the error's own technical message and where in our code it happened, with anything that looks like a key or an email address removed. The request and the response themselves are never sent.

The **free trial** uses the Natively API in the same way. It starts by itself when you start a meeting and have no AI of your own set up (no provider key, no local model, no Natively key), and lasts 30 minutes from that moment, whether that is one meeting or several. The welcome screen says this before your first meeting, and the meeting overlay says it again at the moment the trial starts, with a button that opens AI Providers so you can use your own keys instead. If you have set up your own AI, no trial is started.

---

## 5. International transfers

The third-party providers listed above operate globally. Depending on the provider and your location, your data may be processed in jurisdictions outside your country of residence — most commonly in the **United States** (OpenAI, Anthropic, Google, Groq, Deepgram, ElevenLabs, IBM, Tavily), the **European Economic Area** (Azure where you've selected an EU region), **China** (DeepSeek, and Alibaba Cloud's Qwen ASR), and **India** (Natively-operated services).

By using the Service you acknowledge that your data may be transferred to and processed in these jurisdictions. Where a transfer is from the EEA / UK to a country without an adequacy decision, the receiving provider's standard contractual safeguards apply.

---

## 6. Cookies and the website

The Natively desktop application does **not** use cookies (it isn't a web app). The marketing website at **heynatively.com** may use:

- **Essential cookies** required for the site to function (e.g., session, CSRF, language).
- **Google Analytics cookies** (`_ga`) to count visits and see which pages are read.
- **Google Ads cookies** (`_gcl_au`, and the ad click identifier when you arrive from one of our Google ads) to learn when a visit from one of our ads leads to a download. Google may also use them to show our ads to people who have visited the site.
- **An affiliate referral cookie** for our affiliate program, run with **Affonso**. It is set only when you arrive through an affiliate's link, and it keeps a referral identifier for **30 days** so that the affiliate is credited if you buy. When it is set, the address you arrived from, your browser's user agent, any campaign tags in the link, and your IP address (from which Affonso works out your country) are sent to Affonso. These requests go through heynatively.com/r rather than to Affonso directly. If you then buy, on the website or from inside the app, the referral identifier is passed to Dodo Payments with the purchase, and Affonso learns of the sale from Dodo to work out the affiliate's commission. Visitors who did not come through an affiliate's link are not tracked by it.

If you visit from the European Economic Area, the UK or Switzerland, the Google cookies are not set until you accept them on the cookie banner. Until then Google receives only cookieless signals that carry no identifier (Google's Consent Mode). Elsewhere they are set when the page loads.

You can change your choice at any time with **Cookie settings** on the website. Declining removes the Google cookies already set. You can also block cookies in your browser, and manage how Google personalizes ads in [My Ad Center](https://myadcenter.google.com).

**Pricing analytics on this website.** On the pricing page, and wherever the website shows a plan or a checkout button, it sends a few events to our own servers so we can see how people weigh the plans. There is no name, email address or free text in them. They record:

- which plan cards were on screen and which one a mouse or pen rested on, and for roughly how many seconds;
- switches between Monthly and Yearly, and presses of a checkout button, with the plan it was for;
- that the refund answer in the pricing questions ("Can I cancel?") was opened;
- if you come back within 7 days of pressing a checkout button, your answer to *What stopped you from buying?*, which is one of eight fixed choices, or that you closed the question;
- the page it happened on and whether you use a desktop, phone or tablet, and the country, which the server looks up from your connection address. We do not store the address.

The events carry a random **visit id**, made for each browser tab and kept in that tab only. When you press a checkout button, the visit id is added to the checkout link, so that a purchase can be matched to the visit that led to it. A random **browser id** is also kept in your browser for **30 days**, so that a return visit can be recognised and the question above can be asked. Next to it your browser keeps two small notes for the same purpose: which plan's checkout button you last pressed, with the time and the visit id, and when the question was last shown, so that it is asked at most once every 14 days. The two notes stay in your browser and are not sent. The browser id and the notes are **not set** where the cookie banner asks for consent, until you accept. If you decline later, they are not used or sent, and they are deleted the next time you open a page with prices. Without the browser id we use the visit id alone, and the question is not asked. These events are kept for **400 days** and then deleted.

Apart from Google Ads and the affiliate referral cookie, we do not run third-party advertising trackers or remarketing pixels.

---

## 7. Permissions the desktop app requests

To function, the desktop app needs the following operating-system permissions. You can revoke any of them at any time in your OS settings — though the corresponding feature will stop working.

- **Microphone** — to capture audio from microphone-input meetings.
- **Screen Recording / Screen Capture** — to capture system audio (on macOS, this is bundled into the same permission) and to capture screen content for Vision features.
- **Accessibility** — required on macOS for global hotkeys, window-management, and certain capture paths.
- **Notifications** — to alert you when summaries are ready, when a session ends, etc.
- **Network** — to call AI / STT / search providers, verify your licence, and let macOS download an Apple Speech language asset when one is not already installed.

We request the minimum necessary set for the features you've enabled.

---

## 8. Security measures

We follow industry-standard practices for the limited data we do hold:

- **In transit:** all communication with our license server, the Natively API, and any third-party provider is over **HTTPS / TLS**. The desktop app rejects unencrypted endpoints for these services.
- **At rest (on our servers):** the metadata we store (license keys, hardware IDs, billing email, quota counters) sits behind authentication on managed infrastructure. Backups are encrypted at rest.
- **At rest (on your device):** local data (the SQLite meeting database, transcripts, settings via `electron-store`) is **not** encrypted by Natively at the application layer. Please use full-disk encryption (FileVault on macOS, BitLocker on Windows, LUKS on Linux) to protect your local data.
- **Secrets in code:** API keys and secrets are never embedded in shipped builds.
- **Access:** as a single-developer project, server-side data is accessible only to the developer, and only for legitimate operational purposes (handling support requests, debugging billing issues, fraud prevention).

For information on how to report a security vulnerability, see our [Security Policy](https://github.com/evinjohnn/natively-cluely-ai-assistant/blob/main/SECURITY.md).

---

## 9. Your rights

You have the following rights in respect of personal data we hold about you:

- **Access** — you can ask what data we hold about you and receive a copy.
- **Correction** — you can ask us to correct data that's inaccurate or incomplete.
- **Erasure** — you can ask us to delete your account and the data associated with it. Where a record must be kept by law (for example accounting and tax records), we **pseudonymise** it rather than keep it identifiable: your billing email, installation identifiers and licence-key hash are erased from the usage ledger, and the remaining rows are re-keyed to a salted hash so they survive only as an anonymous count for accounting. The salt is not stored, so the link back to you cannot be rebuilt afterwards. If a payment dispute is open when you ask, we hold the underlying records until it closes and pseudonymise immediately after.
- **Portability** — you can ask for a copy of your data in a machine-readable format.
- **Withdraw consent** — where processing relies on your consent, you can withdraw it at any time. (Note that this may require us to terminate paid services that depend on the data.)
- **Object** — you can object to processing that relies on legitimate interest (e.g., anti-abuse).
- **Complain** — you can lodge a complaint with the relevant data-protection authority (in India, the Data Protection Board under the DPDP Act 2023; in the EU/UK, your local supervisory authority).

To exercise any of these rights, email **privacy@heynatively.com** with your order ID and a description of your request. We aim to respond within **30 days**.

If you're in California, you may have additional rights under the California Consumer Privacy Act (CCPA) — including the right to know, the right to delete, and the right to opt out of "sale" of personal information. **We do not sell personal information.** You can exercise CCPA rights by emailing the same address.

---

## 10. Children's privacy

The Service is **not directed at children under 18** and we do not knowingly collect personal data from anyone under 18. Use of paid products requires you to be at least 18 (see Terms &amp; Conditions §2.1). If you believe a child has provided us with personal data, please email us and we'll delete it.

---

## 11. Communications from us

By using paid products you'll receive **operational emails** related to your purchases, licence, security incidents, terms changes, and billing. These emails are part of the Service and you cannot opt out of them while the relevant relationship is active.

**Marketing emails** (product updates, feature announcements, promotions) are optional and you can opt out at any time using the unsubscribe link, or by replying to the email.

---

## 12. Source transparency

The desktop application source is available on GitHub at <https://github.com/evinjohnn/natively-cluely-ai-assistant> under the Natively Personal Use Source License v1.0. You are welcome to audit the code to verify the claims in this policy.

A small caveat: source availability does **not** by itself guarantee that the binaries we distribute are byte-for-byte produced from that source — reproducible builds are a separate effort we don't currently provide. If you require reproducible binaries, build from source.

---

## 13. Changes to this policy

We may update this policy from time to time. Material changes will be announced in-app, on the website, or by email, with a revised "Last updated" date at the top of this page. Continuing to use the Service after a change means you accept the updated policy.

We don't make adverse changes (e.g., expanding what we collect or share) without giving you prior notice and a chance to opt out by stopping use of the Service.

---

## 14. Contact

For privacy questions, data-rights requests, complaints, or anything else covered by this policy:

**Email:** privacy@heynatively.com

**Grievance Officer:** Evin John — privacy@heynatively.com — acknowledgements within 72 hours on weekdays, resolution targets of 30 days.

We may not respond on weekends or Indian public holidays — if you write in over a weekend, please expect a reply early the following week.
