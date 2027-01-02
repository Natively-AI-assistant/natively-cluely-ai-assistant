# Changelog

## [4.0.1] - 2027-01-02

Word files open again on Intel Macs

### Fixed

- **Word files on Intel Macs** — the Intel package of 4.0.0 had no `@xmldom/xmldom`, which mammoth needs, so a .docx could not be added. A link inside `node_modules` that led back to it made `npm list` lose libraries at random, and electron-builder only warns about that.
- **Packaging** — stops before signing when a library in the package lacks one it needs, on macOS and Windows, and `verify-packaged-local-assets.mjs --app` looks for the same in a finished package.

## [4.0.0] - 2027-01-01

Small speech models for 45 languages on the user's own computer, a much faster app, answers that stay true to the user, and a sharper Auto Answer: less than half the size on disk, less memory, live text that comes back sooner after a lost connection, and fixes for the crashes and freezes reported since 3.3.3. 3.3.4 was public for two days (29 to 31 December, macOS only) and 3.3.5 was never released; this entry holds both. Full notes: docs/releases/v4.0.0.md.

### Added

- **TinyASR, optimized for Natively** — Telegram's small speech models, in Settings, Audio, Local Models: 23 language packs of 32 to 42 MB each for 45 of the app's languages, with automatic detection between the languages of a pack. They run on one processor core, never the graphics card. Two changes to the library take about 40% off the processor time of a finished sentence and stream the live text in one pass. Each downloaded file is checked against its published SHA-256. Both channels share one copy of about 95 MB, and nothing stays loaded between meetings (PR #882).
- **"I have a key"** — on the Trial ended card, for a key that came later.
- **Meetings without a window** — when all of the app's windows were ended from outside, the running meeting ends after 30 seconds through Stop, notes included. Opening the app in that time keeps it going.
- **Phone-only output** — a switch in Settings, Companion, Phone Mirror and in the phone's menu, off by default. From the first phone that connects, answers no longer bring the overlay up and a meeting starts and ends hidden, also while that phone is away. A new pairing link waits for a phone again (PR #887 by @tszyuileung).
- **Default Speakers** — the first row of Output Device in Settings, Audio. A saved device that is not connected counts as none, so the meeting follows the system output (PR #875 by @bestworld91).
- **Set-up diagnostics** — while Usage statistics is on, reports carry the settings and models in use, how the last run ended, and the computer's system version, processor, memory and graphics. Never content, keys, device names or the computer's name.
- **Reasons in error reports** — update checks, on-device speech and microphones that could not be opened say why. A freeze report says whether the app was busy or waiting, names the call it was stuck in and where the main thread stood; a crashed window or helper says how long it had lived.

### Changed

- **Answers go by what the user said** — when the user answered aloud in other words than the app had suggested, their words decide the next answers, and "it" in a follow-up is what they named. On 12 calls with the real service, 28 of 28 follow-ups were right; before, 24.
- **"Can you ...?" is a yes** — one plain yes in every mode but Seminar and Lecture. Prices, discounts, product features, company rules and skills still follow the material.
- **No invented experience** — Looking for work and Technical Interview without a résumé: 30 of 32 answers claimed or denied something about the user before, none now. A job posting is left out of questions about the user's own work.
- **No invented facts about the user's life** — in General, a heard yes-or-no about it gets two options to choose from.
- **Seminar** — a fact the paper does not mention is unknown, not a "No, we didn't".
- **No second AI check of finished answers** — it cost 0.5 to 1.4 seconds and one more request each.
- **Installed size** — 722 MB instead of 1,949 on a Mac, 839 MB instead of 2,973 on Windows. The packages name the built files the app opens and leave out native libraries of other systems and processors, the CUDA and Vulkan builds of llama.cpp the app could not use, and an unused end-of-turn model.
- **Search models** — the bundled search model and the reranker run in processes of their own, which end after 5 unused minutes (15 in a meeting) and are back in 0.4 and 0.2 seconds. The search model wakes when the question field is opened.
- **Local speech models** — one that nobody uses is unloaded after 15 minutes and loaded again when a call is detected. Nemotron stays loaded.
- **Cohere Transcribe 2 Nano** — one loaded copy for both channels by default, 0.63 GB instead of 1.27. A saved choice is kept, and the 2B model still loads one copy per channel.
- **Ollama** — a model is held through a meeting and given back five minutes after it, at once when the app quits or another model is chosen.
- **Windows of the app** — the five small windows share one page process, the overlay loads a page of its own, and a page nobody can see gives its memory back.
- **Start** — main.js ships with its V8 code cache, and the main process loads only what a start needs. On a GitHub Windows machine the launcher is ready in 3,041 ms instead of 3,660 (median of 6).
- **First start** — the splash waits until the graphics process has built what the app is drawn with. On an M4 with nothing built yet the landing missed 81 screen ticks in 3.3.3 and none now, and past meetings, search, the chat, Plans, Unlock Pro, Connections, Setup & Help and the light theme open without a stop. The logo leaves after about 8 seconds, on the very first start only. Measured on macOS only.
- **Antigravity** — the model picker shows the names and efforts of Google's catalogue, one row per effort, and sends the picked effort. Saved picks are kept or move to the matching row (PR #883 by @narayanan-web).
- **Antigravity and Codex logins** — Settings, AI Providers says under them that they are used at your own risk and that only the Natively API is recommended, in every app language.
- **Apple Speech** — offered only on macOS 26 or later.

### Improved

- **Memory** — at rest on a GitHub Windows machine 428 MB in 7 processes instead of 737 in 11. On one Mac in a meeting, 3.3.4 against the 3.3.5 build: 1,004 to 881 MB.
- **Live text after an outage** — 1.1 seconds after the network on average in 756 simulated outages, 4.2 at worst; before, 4.2 and 18.
- **Own AI key, cost** — the cache marks stand where the prompts of a session part. Computed in input token prices from a recorded session of 12 questions with whole documents, one every 2 to 4 minutes: Claude 68% less, GPT-5.6 62% less; with 6 minutes between questions Claude 24%. A paid Gemini cache is made only for a prompt that comes back: 25 to 35% less in two recorded sessions of 20 questions.
- **Connections** — the one to Natively AI is kept between questions (286 to 97 ms to the first byte, measured from India), and so is the one to an own provider, up to four minutes.
- **First question** — the answer path is prepared when the overlay or the question field opens. On a Windows laptop the first question leaves the app after 45 ms instead of 209.
- **Questions about a finished meeting** — another kind of question reuses the transcript already paid for.
- **Screenshots on Windows** — 155 ms instead of 1,213, and the app stands still for 44 ms instead of 1,077 (medians of 20). Pictures are packed on a side thread, and the windows come back as soon as the picture is taken. Also on scaled screens whose size is no whole number of points (PR #881).
- **Stop on Windows** — the main window no longer waits for the audio stream to close (PR #881).
- **Device lists** — made on a worker thread on macOS and Windows; the microphone list on Windows takes 2 ms instead of 0.2 seconds.
- **Documents** — PDF and Word files are read in a thread of their own. A 600-page PDF held the whole app for 3.3 seconds; now the longest pause of the upload is 0.14.
- **Large files** — no freeze at the end of a meeting; a question over files without a search index takes a third less time; in a mode with many files, the best file's whole section reaches the answer.
- **Local speech, processor time** — waiting threads sleep and long sentences are not transcribed from the start each time: 26 seconds of talk cost Cohere Nano 21 seconds instead of 38 to 41, Whisper Tiny 15 to 16 instead of 20 to 24 (M4).
- **Local speech, long talk** — cut at a quiet place instead of after 14 seconds: wrong words 8.7 to 3.8% with Whisper Base EN, 7.3 to 3.7% with Small.
- **Auto Answer** — of 45 first interview questions in 15 languages, 39 are judged when said alone instead of 18. Short English requests such as "Define polymorphism." are judged in 30 of 34 cases instead of 7. The on-device model is the one of 3.3.3. The on-device model is freed when the meeting ends.
- **Job descriptions** — company research no longer holds up the other steps, reads the best page of every search, and takes 13 to 15 seconds instead of 34 to 39.
- **Japanese, Chinese and Thai** — search, speaker names and echo handling work on text without spaces.
- **Groq's free tier** — an answer refused for its size is sent again within the limit Groq names.
- **Used-up search allowance** — is asked for once, not three times with waits of up to 30 seconds between.
- **Popups** — a card that has never been open is drawn by the page first, and pours out as designed.
- **Less work in the background** — the snow rests under Settings, Modes and Profile, the offer card while another app is in front, and the live search index is not brought up to date right before it is deleted.

### Fixed

- **Overlay crash** — the answer area appearing beside a caret or a selection crashed the window, on macOS and Windows.
- **Crash on macOS 13** — ScreenCaptureKit can report a stopped audio stream without an error; its text was read all the same and the app ended.
- **Windows start** — an install folder whose permissions name one AppContainer package ended the app before its first window. The missing permission is added at the start.
- **Slow sound devices** — listing devices and opening, starting and closing the microphone no longer run on the main thread. A microphone that took 1 second per question held the app for 6.1 seconds at a meeting's start and 7.1 at a switch.
- **Settings on a new Mac** — with the microphone permission still undecided, listing the microphones asked macOS for it and the app stood still until the user had answered (8 to 177 s in four reports).
- **Headphones that join and leave** — the microphone that is already open is not opened again, which stopped system audio for about 1.8 seconds.
- **Lost devices** — a default microphone or a picked output that goes away in a meeting is noticed, and Test Sound plays on the picked output.
- **Lost speech** — sentences survive a dropped connection, a failed upload, sleep, a changed key, a change of language and a service that falls silent.
- **Wrong speaker** — on a new microphone connection the other side's words out of the speakers were taken for the user's (PR #881).
- **ElevenLabs** — an endless loop while its session started froze the app.
- **Capture Screen & Ask AI** — the question could leave without its screenshot, and one pressed during an answer was never asked (PR #874 by @bestworld91).
- **Screenshots and the window in front** — a screenshot no longer takes the keyboard from the app the user is in. On macOS the area picker held it until the area was picked (1.6 to 3.1 s) and the first full-screen one after a start took it for about 15 ms; on Windows both could when the keyboard hook is blocked or a Chinese, Japanese or Korean keyboard is active (#853, PR #861).
- **The user's own question** — when its text lands just after the press, it is answered instead of the question before it (PR #873 by @bestworld91).
- **Microphone in Settings** — the level meter stops after the window has been hidden or minimized for 10 seconds, and starts again when it is back (#886, PR #889).
- **Screenshots** — all pictures of a question are read and, on custom endpoints, sent. Removed and old ones are not sent again.
- **Answers** — text after a pause flows on; a button press no longer cuts off another answer; Stop ends the answer and not only its card; dollar amounts and number ranges show as written; a heard question is not rewritten into another one; a remark after a question does not replace it; "Verify coding answers" judges only what it tested.
- **Long résumés** — from about 12,500 characters the AI's reading was cut off after 8 seconds and a simple parser took over: one job with 120 lines instead of 15 jobs in one test.
- **Role Insight and stories** — degrees, certificates, years and usual wordings are judged by exact rules, and a story is matched to a company value under its own employer (42 of 119 matches named another one).
- **Interviews** — "No, I haven't" no longer replaces a true yes when the résumé names a tool in another way.
- **Meetings ended too early** — a closed launch tab, a mute near the end of the event, or a change from the browser to the Zoom app no longer counts as the end of the call. A call that was stopped or declined is not offered again, and the next one is.
- **Saved meetings** — a database another program holds for a moment is waited for instead of losing the newest meetings; edits and renamed speakers survive Regenerate.
- **Meeting notes** — attached pictures reach the notes, text of screens kept on this device stays out of cloud notes, no tasks nobody set, and notes in non-Latin scripts keep their decisions and action items.
- **Meeting search** — short turns and words like "right" and "sure" are kept. In Japanese, Chinese and Thai about 7% of the text had reached the search.
- **Notepad** — what was typed comes back as typed, late results stay with their own meeting, and it needs far less processor time.
- **Files** — text files that are not UTF-8 are read as written, very long tables are split with their header, commented code in Markdown stays whole, and a scan with a stamped line on each page is not shown as Indexed.
- **Saved keys and licence** — a denied or locked keychain no longer deletes the stored keys, and one unreadable moment no longer locks Pro until a restart.
- **Free trial** — judged by the server's clock, so a computer that runs ahead gets all 30 minutes; a trial never replaces what was paid for.
- **Privacy** — Usage statistics off also stops Google Analytics and stays off while the settings file cannot be read; deleted and "do not save" meetings leave nothing behind, and picture copies kept by 3.3.3 are removed.
- **Settings** — a refused change is shown and rolled back, and what was being typed is kept.
- **Custom endpoints and local models** — templates with a picture slot work, Ollama and Anthropic formats are read, LM Studio's models are found, and a failed Ollama download says so.
- **Follow-up emails on Windows** — one too long for a link is copied, and the mail window opens with the people and the subject.
- **Calendar** — one invite in two calendars is one meeting, and links with more than 5,000 events list what is to come.
- **Phone page** — catches up after it was away, and a failed answer says why.
- **Extensions** — an update the user declines is not installed.
- **Dead windows** — pages ended from outside are loaded again when the app is opened or shown.
- **Restart and update on macOS** — works after the notes window was opened.
- **Quit** — a helper process that the app itself ends no longer closes the database during the quit.
- **Welcome** — the first screen's entrance plays again, after the splash has lifted.
- **Self-built copies** — no automatic update check that can only fail.
- **Homebrew script** — starts again.

## [3.3.3] - 2026-12-24

A holiday sale and a steadier app: up to 35% off the first month of Max, Ultra and Unlimited, a Text size setting, active window screenshots, and fixes for crashes at start-up and in meetings. 3.3.2 was never published, so this release also brings everything in its entry below. Full notes: [v3.3.3](docs/releases/v3.3.3.md).

### Added

- **Holiday sale** — a home screen card with live artwork: Christmas until 30 December 2026, New Year from 31 December to 10 January 2027. First month only: Max 25% off ($18.75), Ultra 30% ($24.50), Unlimited 35% ($29.25), then the regular price. The checkout link carries the discount and has no box for another code. It opens 4 seconds after the home screen, ahead of other offers, one card at a time and never in a meeting. Not shown on a free trial, on a yearly API plan, or to Max, Ultra and Unlimited subscribers. The Pro Yearly and Lifetime sale labels change to New Year on 31 December too.
- **Text size** — Settings → Overlay, 12, 14, 16, 18 or 20 px for answers, code, the transcript, the question and the question box. 14 px is the default and unchanged. Buttons, the model picker and banners keep their size (#673).
- **Active Window Screenshot** — a keybind that captures only the window in front (macOS and Windows), with no keys set until you choose them in Settings → Keybinds. The desktop, taskbar and Natively's own windows are never picked, and a failure says why instead of taking the full screen (#849).
- **Keep the answer's start in view** — Settings → Overlay, off by default. An answer you asked for is followed only until its first line reaches the top (#854).
- **Christmas theme** — the home screen until the end of 6 January 2027, with a switch in Settings → General while it runs. It pauses while another window has focus and stops with reduced motion.
- **In-app messages** — the home screen can show a message signed by us. Checked about once a day, never during a meeting. PRIVACY.md §3.4.1.
- **Native crash and freeze reports** — while Usage statistics is on, the app reads its own crash reports and sends a summary without content; the reports stay on the computer. A freeze of the main process is measured. PRIVACY.md §3.2.2.
- **Failed start-up notice** — says what to try (restart, reinstall, antivirus, Visual C++ runtime) with a reference line for support. Not shown while Undetectable is saved on.
- **Purchase and licence security** — checkout links go through heynatively.com/checkout with the install id, and licence activations and a daily check-in are recorded with IP address, country and app details for 180 days. Not under Usage statistics. PRIVACY.md §3.3.1.

### Changed

- **Custom buttons** — a press sends the full description (up to 2,000 characters) after the short version Natively writes from it, and the final check reads it too.
- **Local speech models** — run in their own process, "Natively Speech", where that works, and in a worker thread otherwise. A native crash there ends only that process.
- **Technical Interview** — an open design prompt with no stated requirement gets clarifying questions first; the interviewer's reply then brings the full design and its diagram.
- **Seminar** — answers speak as the presenter and never say "my notes" to the audience.
- **Builds without premium/** — build and run, and point to the official build where Pro would be. Packaging still refuses them.

### Improved

- **Worked out in code** — weekdays next to dates, days since a dated item, date windows, times across time zones, delivery days with their order deadline, percentage changes, per-second rates, and an age on a date.
- **Questions put to someone else** — a colleague called by name, someone who introduced themself, or a person said to be joining is no longer answered for.
- **Interviews** — a résumé loaded is read as the full record: work, tools and languages it does not show are not claimed, and a year-only date is not shown as January.
- **Typed questions during a meeting** — "Did I tell him the price?" is answered from what you said aloud, and more new questions are no longer tied to the previous answer by mistake.
- **Small talk** — a short reply that claims nothing about you.
- **System audio warning on macOS** — shown when a known call app plays on another device, as on Windows.

### Fixed

- **macOS 14.4.1** — the app closed at every meeting start, because that version lacks a Core Audio call the app used. It now checks for the call itself, any such failure falls back to another way of capturing, and a start that still ends the app moves system audio to ScreenCaptureKit.
- **Second launch on Windows** — opening Natively again during start-up built the app twice and ended it with no message.
- **Intel build on Apple Silicon** — refused to start under Rosetta. It starts, and offers the Apple Silicon build once per version.
- **Window crash loops on Windows** — the next launch turns graphics acceleration off, until the app moves to a new Electron version.
- **System audio on macOS** — the tap hears only the chosen output (#870), follows a headset into call mode, and captures the output half of a Bluetooth headset.
- **Stopping audio** — a stop during set-up no longer blocks the app, a chosen microphone is released on macOS, and three faults in the native module that could end or freeze the app are guarded.
- **Real-time prompt** — standing rules against tables, diagrams and charts are read in more wordings, and a word cap is a ceiling (#855).
- **Marked notes** — a note line marked "Confidential" or "Do not quote" is said when asked for.
- **Follow-up emails** — the résumé stays out of them.
- **Refused Natively key** — reads "Not accepted" in Plans & Billing after a restart, and "Connected" again once a working key is saved.
- **Quit** — no 15-second wait for a local speech model that has already stopped.
- **Windows** — the shortcut recorder shows Windows key names, and the key card draws Japanese in one font.
- **Deepgram** — its current logo and brand colour (#872).

## [3.3.2] - 2026-12-19

Tagged but not published; released as part of 3.3.3.

Answers that wait for the question: Auto Answer that decides first on a sharper model, earlier answers that stay, your own AI first, and WeChat Pay in China. Full notes: [v3.3.2](docs/releases/v3.3.2.md).

### Added

- **Auto Answer decides first** — Auto Answer no longer drafts an answer while the decider is still ruling or on interim speech; it starts the answer when a "yes" verdict is held to the end of the turn. Replayed on 8 recorded interviews and calls (89 questions): as many answers shown, and none written from an unfinished question.
- **Auto Answer model in the background** — the on-device decider (~151 MB) installs in the background for a Pro licence, an accepted Natively API key, or a free user who shares transcripts, never during a meeting, and stops after two meeting cancels in a run; a free trial can install it from Settings. A Remove made before 2026-12-12 is respected.
- **Decider student v6** — the on-device Auto Answer model (2026.12.18-student-v6), the same recipe as v5 on 2,363 more cleaned shared meetings, every label by Claude Opus 5.5. Held-out test against v5: right 83.1% vs 78.9%, real questions caught 934 vs 841 of 1,117, decided alone 66% vs 63% with 80 costly mistakes vs 92; gold 33 of 34 questions caught vs 29, 152 of 187 decided alone vs 136. Cut-offs answer 0.84, silent 0.61, wait 0.775, fitted on calib only. Same size and speed.
- **Still in a meeting?** — an OS notification with a Keep listening button comes with the one-minute notice before the silence stop. Never while Undetectable or a disguise is on.
- **Earlier answers stay** — a question asked in the overlay while an earlier one is still being answered no longer aborts it; both stream, and the overlay keeps following the newest answer when earlier content changes height.
- **Natively AI as backup** — a switch in AI Providers. Off, Natively's own AI never answers for you; on, it answers only when your own AI cannot. Your other own providers back up a slow or failing Active Model before Natively, for answers, screenshots, Codex and Antigravity.
- **Meeting notes on your own model** — your own provider writes meeting notes when it takes at least 64k tokens of input and output, OpenCode included; a failing own model waits behind Natively for 10 minutes instead of stalling the notes.
- **One-time WeChat Pay plans** — for buyers who look like they are in mainland China (time zone, Simplified Chinese, or a China internet address from heynatively.com/geo), each monthly plan offers a one-time 30 days and Pro Yearly a one-time year, beside the subscription. Dodo offers WeChat Pay for one-time payments only.
- **Hide Dock icon (macOS)** — hides the Dock tile alone, without Undetectable. Settings → General → Show advanced settings (#786).
- **Português (Brasil)** — Brazilian Portuguese in the language picker.
- **Crash and speech reports** — process_gone when a renderer, GPU or helper process dies, speech_failed when live transcription stops (fixed causes only, never the provider's message), and Auto Answer and transcript line counts on meeting_ended. Only while Usage statistics is on.
- **Diagnostics through our server** — installed copies send error diagnostics (error type, code and bundle file:line, never the message) to natively-api, which forwards them to Axiom, Sentry and PostHog; only while Usage statistics is on, held during meetings, kept at most 13 months. PRIVACY.md §3.2.2.
- **Switch report** — when the Natively key switch moves your settings to Natively API, puts them back, or holds back (a meeting is running, the key was refused, no answer), the app now sends one anonymous count of that decision with yes/no flags for which settings moved. No setting value, key or provider name is sent.
- **Review email** — the review card takes an optional email address from someone with no Natively key or Pro licence, so a reply can reach them; checked and capped at 254 characters.
- **Per-answer and per-meeting diagnostics** — under Usage statistics (on by default): one answer_finished event per answer (which AI answered, how fast, how it ended, a failed chain names the last AI really asked), meeting_audio per channel (how much sound was heard and by which engine), settings changes, window trouble, refused shortcuts, permission, licence and update results, renderer errors, and memory and CPU as one summary per meeting and per run. Every event carries a launch id, meeting id and sequence number; one enforced catalogue says which fields each event may hold; error text is scrubbed (codes plus cleaned messages, never what was said, typed or seen). An AI the user runs never sends its own error text or the name the user gave it.
- **Device and licence on requests** — requests to natively-api carry the device id and, for a Pro licence, a licence header so the server logs which customer a request came from (by internal id; never the raw key on a log line). Not under Usage statistics; PRIVACY.md updated 18 December 2026.
- **Cohere Transcribe 2 and Transcribe 2 Nano, on this computer** — two new local speech models in Settings › Audio. Both cover 14 languages (Arabic, Chinese, Dutch, English, French, German, Greek, Italian, Japanese, Korean, Polish, Portuguese, Spanish, Vietnamese) and detect the language when it is set to Auto Detect. Nano is a 790 MB download and transcribes a 10 second clip in under a second on an Apple M4; Transcribe 2 is 2.2 GB, slower, and the more accurate of the two. Interim text in Japanese and Chinese from the local models is now shown up to the last character two passes agree on; before, one differing character held the whole line back.
- **One copy for both channels** — a switch in Settings › Audio › Speech Engine, shown when both channels use the same Cohere Transcribe model, and off by default. Microphone and system audio then share one loaded copy of the model, which saves about 0.5 GB of memory with Nano and 1 GB with Transcribe 2. When both sides talk at once, the second transcript arrives later. With the switch on, the copy is given back a minute after a meeting ends, so the memory is free between meetings; a meeting started within that minute uses the copy that is still loaded, and a later one loads the model again.
- **Cohere Transcribe settings in five more languages** — the new switch and the model family line are translated into Russian, Chinese, Japanese, Spanish and Portuguese.
- **Your key after checkout** — back in the app after opening a checkout, a card that looks like the one in your key email takes the key right there. Shown once per checkout, and not when the purchase goes onto the key already saved.

### Changed

- **Background model retries** — trial and install credentials use at most 2 of their 3 daily download links in the background; a 429 waits for its Retry-After instead of counting as a failed try; disk and folder errors (full, read-only, no permission, busy) end the retries; the final rename waits out a Windows lock for up to 5 seconds.
- **Auto Answer model updates** — after an app update the older download keeps deciding until the new version is installed, when it reads the same input (model id, labels, token room, lengths, tokenizer) on this machine's runtime; then it is removed (a folder Windows still holds open goes at the next launch). The new one downloads in the background for the usual users and for a trial user who had the older one. A failed or interrupted background download tries again after 1, 5, 15, 30 and 60 minutes, at most six tries a run, each re-checking the meeting and Remove rules; a retry within 10 minutes reuses its download links, and the daily download cap ends the retries for the run.
- **Technical Interview** — on a problem missing a detail, the answer is one or two clarifying questions; the interviewer's reply then brings the full solution, tied back to the problem. A reply is only what the interviewer says after the questions appear.
- **Prompt size** — the part of the prompt that changes every turn is about 30% smaller, and the "only the user knows" section rides in the cached system prompt.
- **Auto Answer drafts** — no drafting ahead after a run nobody saw, no drafts on interim speech while Auto Answer is off, and a draft's claim check runs only if it is adopted.
- **General mode** — an answer to a heard question stops once it has answered.

### Improved

- **Meeting notes** — 5.6 model calls for a typical meeting instead of 6.6, with 21% fewer input and 26% fewer output tokens; the notes are sent once in the polish, title and follow-up calls.
- **Antigravity** — Gemini 4 and Gemini 3.8 Flash listed, safe catalog aliases, and account verification in the app.
- **macOS installer** — the disk image opens on a "drag Natively to Applications" window.
- **Checkout from Russia, Belarus and Ukraine** — Dodo does not accept them as billing countries. Someone whose time zone or internet address is there, and who comes back to Natively after opening a checkout, is asked whether the payment failed and given support@heynatively.com. The country is named only when the internet address says it. Not shown during a meeting, nor again after "No, it worked".

### Fixed

- **Silent meetings under Undetectable** — the silence stop was off under Undetectable, so a meeting with no call app could run until the app quit. It now stops after 30 minutes (or the longer setting) with the same notice, and quietly: the launcher stays hidden.
- **Real-time prompt** — cautions, prohibitions, conditions and permissions are no longer read as their opposite or as a binding request ("Avoid overly brief responses." forced detailed answers, #855).
- **Speech logs** — a REST speech chunk that produced no transcript logs why (silence, dropped segments, a prompt echo), never the words (#852).
- **Codex models with a ChatGPT sign-in** — the Codex model list now comes live from ChatGPT when you are signed in through Natively (or through `codex login` with Codex turned on), instead of the four built-in presets for anyone without the Codex CLI. It falls back to the CLI's cached list, then to the presets (#837).
- **White window after leaving Undetectable (Windows)** — switching from Undetectable back to Detectable no longer leaves a blank white window on screen that could not be clicked, moved or closed (#847).
- **Click-through** — the exit key stays live with global shortcuts off, and click-through is refused when its exit shortcut cannot fire; the refusal names another app only on Windows.
- **Overlay** — concurrent answers, diagrams of any size, voice Stop and spoken-question routing.
- **Speech-to-text** — rebuilt when the Natively key changes, and when a Groq or OpenAI speech key is saved; an ended trial no longer leaves speech dialling with no credentials.
- **Natively plans** — an upgrade on the same key ends the "no credit" block at once; a paused Pro pack says why, and Fast Response no longer pauses it.
- **Claude** — a reply that ends with no answer (refusal, or thinking that used up max_tokens) falls back instead of returning empty.
- **Stale model id** — every reader of a leftover model id behind an Ollama, custom or cURL pick now follows the selection.
- **Meeting notes** — a failed custom endpoint's error sentence is never saved as the notes.
- **Calculation notice** — kept for pay sums from the job description and price comparisons from an uploaded sheet.
- **Typed chat** — a typed coding answer is checked against the mode its prompt was built with.
- **Technical Interview, two code reviews** — the end of the problem heard just after the questions appear is not read as the reply; "Do you want me to return the indices or the values?" and a sentence naming the options being weighed count as clarifying questions; a regenerated answer after a non-answer ends the questions state; an adopted Auto Answer draft records the questions from its first paint, in the mode it was built in.
- **Checkout link** — the one-time link names WeChat Pay only; Dodo offers Alipay (AlipayHK) only for Hong Kong.

## [3.3.1] - 2026-12-07

Pro on your own keys: Project Intel with a Pro licence, Profile Intelligence on every AI provider, the Unlimited plan, and Keep running when closed. Full notes: [v3.3.1](docs/releases/v3.3.1.md).

### Added

- **Project Intel with a Pro licence** — the app sends the Pro licence beside or instead of the Natively key, and natively-api confirms it, so Pro buyers with their own model keys can build repository briefs. Repos left waiting on 3.3.0 are tried again at the next launch, and the free trial builds them under a daily cap per trial.
- **Unlimited plan** — $45 a month or $450 a year, a fifth card on Settings → Plans & Billing (Monthly and Yearly) with its own periwinkle band. All-day meetings and AI under the fair use policy, one meeting at a time; no hours on the card. It includes Pro, and its daily limit has its own "Daily Limit Reached" message.
- **Keep running when closed** — Windows and Linux, Settings → General, off by default. With it on, closing the launcher in Undetectable mode hides Natively, but only while the Toggle Visibility shortcut is registered; otherwise it still quits, so nothing invisible is left without a tray. Dev builds always quit (#831).
- **"Where did you find us?"** — a one-tap card in an install's first 7 days, after the onboarding cards, never during a meeting, only while Usage statistics is on.
- **"What's stopping you?"** — a one-tap card after a checkout opened without a paid plan, at most once every 14 days and 3 times in all; it waits until the plan is known.

### Changed

- **Review card** — opens only right after a meeting ends, once five meetings are saved (the demo meeting does not count). Five stars may be sent without a note; one to four stars need one, and the main process refuses a low rating with no note.
- **Plan allowances** — the trial modal and the upgrade toaster say Pro 2.5x, Max 4x and Ultra 8x Standard.
- **Christmas sale** — the Yearly and Lifetime pill reads "Christmas −24%" from 3 December, same prices.
- **Profile Intelligence Pro page** — its bottom-left card is Project Intel instead of Talking Points.

### Improved

- **Yearly prices** — "Save 17%" beside the monthly share and "2 months free" beside the yearly price, each fading with its face; Hourly's prices roll in slot by slot.
- **Auto Answer help** — Help lists the three steps (the on-device model decides, the Background Model checks, the Active Model answers unless Fast Response Mode is on), and the AI Providers caption matches, in es/ja/ru/zh too.

### Fixed

- **Profile Intelligence** — runs on OpenRouter, NVIDIA NIM, LiteLLM, 9Router, Sidrune, OpenCode and Groq keys instead of "No reasoning model available"; a last rung runs the selected model on its own provider.
- **Project Intel** — ready briefs reach answers only with Pro or the trial and Profile Intelligence switched on, like the résumé and job description.
- **Screenshots** — a PNG or JPEG no encoder can read is counted in images_failed instead of being sent raw, so the spoken question is still answered; Direct Assist reports it as an invalid attachment.
- **Overlay** — the answer no longer jumps 6px when it finishes streaming.
- **Licence** — Activate's "subscription not active" error links heynatively.com/pricing, not the dead natively.software/api.
- **Plans** — Yearly's price row no longer wraps, and Ultra's blurb fits two lines.
- **Pro pages** — a hovered card's shadow on the Profile Intelligence and Modes gates fades out instead of stopping in a line.

### Technical

- natively-api at 24db552, premium at 52a41bc.
- Funnel: plan card attention on Plans & Billing, the purchase question with the stored last checkout, and found_us (PRIVACY.md updated).
- Three Windows-only test hangs fixed; the Vite dev server no longer watches dev:agent's userData.

## [3.2.1] - Unreleased

One Natively key runs everything: AI, speech, reranker, embeddings and search move to Natively API, plus a diagnostic report option, cleaner local speech, a trial that starts on more machines, and Pro on Windows. Draft notes: [v3.2.1](docs/releases/v3.2.1.md).

### Changed

- **One Natively key** — entering a Natively key, for a pack or a monthly, yearly or Standard plan, moves the AI model, speech-to-text, the reranker, pinned embeddings and web search to Natively API (#767). A pack gives Pro only while the AI and speech use Natively API, so this is what makes a pack work on a setup with its own keys.
- **Existing customers are switched on update** — anyone who already has a Natively key and uses their own AI, speech, reranker or embedding provider is switched to Natively API the first time 3.2.1 starts, once per key. Their own keys stay saved. Clearing the Natively key, or the server refusing it, puts their settings back, and a pack that ends puts back what it moved. A plan key is checked with the server first, an allowance already used up stays where it is, and the switch waits for a running meeting to end.
- **What this costs** — someone who pinned an embedding provider has their notes re-indexed once on Natively, and again if their settings are put back. The reranker and embeddings stay on the device when Settings keep reference files local.
- **Web search** — with a Natively key, searches use Natively API first and your own Tavily key answers once the plan's research runs out. Without a key, Tavily still comes first.

### Added

- **Send diagnostic report** — when Natively can't reach its servers it says why and offers an opt-in report with a masked log tail, in Settings → Natively API (#763).
- **Connection help** — the app works out the likely cause of a failed connection and tells you what to try.

### Improved

- **Held pack keys** — a pack key you already hold is used first and your plan carries on afterwards (#761). A pack's Pro goes with its key, and yearly plans move up in place.
- **Pro licence box** — a pack key pasted there is saved as your Natively key so the AI uses it too. A second, different pack key while one is in use is refused with a message and your current licence stays.
- **Trial start** — when the native module can't give a device ID, it is read from the system (macOS ioreg, Windows registry MachineGuid, Linux machine-id) and gives the same ID, so the free trial starts on machines where it was refused (#768).
- **Crash details** — the report says where a run crashed, how far startup got and what it last did.
- **Yearly prices** — the yearly price on plan cards takes turns with the monthly one, and every plan card is as tall as the packs (#756).
- **Auto Answer sharing** — the consent text says typed chat and AI answers are shared along with transcripts.

### Fixed

- **Windows Pro** — Pro activates on Windows: the app trusts only usable roots from the system certificate store (#759, #760).
- **Local speech** — Auto Detect no longer returns empty or gibberish text in Spanish, French, German or Hindi, invented phrases such as "Thanks for watching!" and sound labels are dropped, and Whisper's silence checks now run (#764).
- **Windows taskbar** — shows the Natively or disguise icon, not Electron's default (#762).
- **Network errors** — a failed Pro or licence request says why, instead of only "fetch failed".
- **Search embedder** — picks up a new Natively key as soon as you change it (#757).
- **Launcher** — the search box no longer opens by itself when ⌘B brings the window back.
- **Funnel counts** — answer-button presses are counted by what came back, so silent answers show up in the funnel report.

## [3.2.0] - 2026-11-15

Eleven days of work since v3.1.0: a guided first run, a smarter Auto Answer, faster screenshot answers, Answer length, every answer on your phone, and Natively plans by the month, the year or the hour. Full notes: [v3.2.0](docs/releases/v3.2.0.md).

### Added

- **First-run guide** — new users walk through two short meetings (overlay, then notepad), their notes, and plans or keys, in five languages. The first meeting plays a demo film and Stop waits 30 s. Shown only to first users; Settings → Setup & Help → Show the guide again runs it for anyone.
- **Smarter Auto Answer** — an on-device model decides which questions are meant for you. Its settings are in Settings → Intelligence (the switch stays in General), with a card the first time you turn it on and one when you stop sharing.
- **Answer length** — Shorter, Smart or Longer answers, one setting in Settings → Overlay for every mode. Shorter and Longer are Pro.
- **Every answer on your phone** — each overlay answer (buttons, Auto Answer, Direct Assist, spoken follow-ups) streams word by word to the paired phone.
- **Screenshot question** — choose what a screenshot asks when you type nothing, in Settings → Overlay (#726).
- **Newer speech models** — BYOK Soniox stt-rt-v6 and ElevenLabs Scribe v3, and Nepali in the language picker where the provider supports it (#736).
- **Yearly plans and packs** — Natively plans can be paid yearly (two months free). One-time Light ($5, 2 hours within 2 days) and Heavy ($10, 5 hours within 5 days) packs include Pro while AI and transcription both use Natively API, with a meeting clock. Plans & Billing has an Hourly, Monthly and Yearly switch, and Unlock Pro opens a plans page inside the panel.
- **Lost your key** — "Bought a key but no email?" sends the key again, from the activation card in Plans & Billing, in English, Russian, Chinese, Japanese and Spanish.
- **Keep overlay size** — Settings → General → Advanced, on by default: the overlay keeps its size between answers.

### Changed

- **Auto Answer** is part of Natively Pro, or free when you share the transcripts of the meetings where it runs (scrubbed on your device). It now lives in the premium module.
- **Connectors** are part of Natively Pro (the free trial includes them), and Pro locks when a licence or trial ends.
- **Pro Yearly** is $30 against a struck $39 during the seasonal sale.
- **Open at login** is on by default for fresh installs.

### Improved

- **Screenshot answers** — the first word arrives in about 4 s instead of about 10 s, and screenshots are remembered in typed chat, What to answer, Code hint, Brainstorm, your own buttons and phone questions.
- **Auto Answer** — waits for announced lists and scenarios, answers back-to-back questions in one answer, never answers a bare transition, and spends fewer judge calls.
- **Live answers** — follow the Real-time prompt, skills and Cue Cards on every path, carry the source badge their evidence earns, and resolve a follow-up against the previous answer.
- **Speed** — the answer path warms up at meeting start, small talk gets no speculative answer, the claim verifier runs only with documents attached, and the question goes last so the prompt cache reuses the rest.
- **Search** — heard questions also search files with the on-device embedder.
- **Banners and cards** — one full-window card per launch, calmer meeting banners, the auto-stop warning above every other banner, and notices that wait their turn.
- **Calendar** — reminders refresh themselves and fire only when right, one offer per call.
- **Packs** — a pack that has ended says so, and the meeting resumes after a top-up.
- **Look** — lavender accent with periwinkle switches, every Settings title in Inter Semibold, darker Settings cards in dark mode, Liquid Glass Unlock Pro.

### Fixed

- **Overlay** keeps your place when an answer you didn't ask for arrives (#723).
- **Coding questions** — "show it in python" keeps the right problem (#737, #738, #739), and "Java 3" is no longer read as a language rule (#740).
- **System audio** restarts after a failed init (#729); on Windows, capture falls back to the communications output when loopback can't use the console default.
- **Speech** — speaker bleed on the mic no longer counts as the user, no silent Google fallback when the chosen provider has no key, Natively speech keeps the sentence spoken just before Stop, and questions heard around an STT outage reach Auto Answer once.
- **Local speech models** switch without a restart, and rewritten partials no longer stay on the transcript bar.
- **Timeouts** — long Natively answers get 30 s instead of 8 s; an exhausted provider chain says the providers failed, not "none set up".
- **Chat** — a question typed while an answer streams is sent, and the replaced stream's late tokens are dropped.
- **Screenshot question** field keeps spaces and reaches the overlay.
- **Interview answers** — a design problem stated over several sentences routes to a design answer (#741); an image promotes a question to code only when its words allow code (#742); a cut-off answer stays out of the conversation ring (#743); "40M deliveries" is a count, while pay sentences are still withheld (#744).
- **Privacy** — question and answer text leave the trace logs, and premium generation honours the Profile & history scope.

### Technical

- Auto Answer's on-device decider is a paid download (Natively API key or Pro), not in the repo or installer: int8 on onnxruntime 1.24.3 in a utility process (Windows x64/arm64, Apple Silicon on macOS 14+), 4-bit on onnxruntime 1.22 in a worker thread (Intel Macs, macOS 13).
- The core/premium boundary is typed and tested for drift; the source-available build knows it has no profile feature.
- Per-turn LLM call budget and per-provider circuit breaker; live judge and answer calls get priority over background compiles.
- app_run_ended telemetry records how the previous run ended.
- Native fault-injection code stays out of the shipped .node.
- Electron 43.7.7 and Node 22.13 or later, unchanged.

## [3.1.0] - 2026-11-04

Includes 3.0.0 (2026-11-01). Five weeks of work since v2.9.2: a meeting notepad, your own overlay buttons, Connectors, notes you can share as a link, follow-ups in your style, and Resume for a meeting that has ended. Full notes: [v3.1.0](docs/releases/v3.1.0.md) · [v3.0.0](docs/releases/v3.0.0.md).

### Added

- **Notepad** — type your own notes while Natively listens, with the live transcript beside them. Recipes such as What did I miss, Write tldr and List my todos run from chips or "/" in Ask, and after Stop your notes are written up line by line.
- **Resume a meeting** — record more into a meeting that has ended, and it stays one meeting. Resume is on the meeting page for overlay meetings and in the notepad for notepad meetings; at Stop the notes are rewritten over the whole meeting.
- **Chat carries on after Resume** — the overlay reopens with the meeting's earlier answers instead of starting empty.
- **Same speaker after Resume** — a voice that comes back as a new Speaker N is offered its saved name ("Same as Lars?") in one click.
- **Open a meeting in the notepad** — a notepad button on the meeting page opens the notepad on that saved meeting, with its notes.
- **Your own overlay buttons** — describe a button in plain sentences and Natively turns it into an overlay action. Pick the five the overlay shows in Settings → Overlay.
- **Connectors** — send meeting notes to Gmail, Slack, Notion, Zapier, webhooks and CRMs such as HubSpot and Salesforce, with browser sign-in and auto-send rules. In Settings → Connectors.
- **MCP server and API** — a local MCP server and API let your own tools and AI assistants read your meetings. In Settings → Connectors.
- **Share notes as a link** — a link to a meeting's notes and transcript, from the meeting's Share menu.
- **Follow-ups in your style** — a compose sheet in the meeting header writes the follow-up email in your tone, for older meetings too. Style per mode in Modes Manager.
- **Setup & Help, rebuilt** — 21 searchable guides in four groups, each with a new screen recording in dark and light, and a 9-minute setup & demo film from the Welcome screen, Setup & Help or the card on Home.
- **Edit shortcuts while stealth typing** — Ctrl/Cmd+V, A, C, X and word-by-word delete in the overlay and the notes window.
- **Click-through pill** — the click-through button opens into a pill that shows the hotkey to leave click-through.
- **Lavender overlay style** — a new look, and the Default in light and dark.
- **More speech options** — Qwen realtime speech, Indian languages in the picker, and Parakeet v2 for English. On Apple Silicon with macOS 14 or later, Parakeet runs on the Neural Engine.
- **Shared screens** (off by default) — what someone shares in Zoom or Teams is described in the notes. In Settings → Calendar.
- **Attendee details** (opt-in) — look up attendees' title and company. In Settings → Connectors.
- **Web search in chat** — typed chat can look something up and show its sources. Live answers never search.

### Improved

- **Meeting apps** — Natively reads Zoom and Teams for the meeting ID, who is on the call and whether you are muted, follows the meeting app's microphone, and detects more meeting apps.
- **Room speakers** — people sharing one microphone are told apart on Natively, Deepgram and Soniox speech.
- **Model lists** — each provider's models are fetched live.
- **Screenshots** — screenshots and page captures are remembered across hotkeys, quick actions and typed chat, and images can be pasted or dropped into the overlay.
- **Long meetings** — the whole transcript is kept and no AI answer is lost.
- **Meeting notes** — a short meeting title, the meeting app and the people on the call; an empty model reply is no longer saved as a summary; notes fade under the pinned header.
- **Compare** — picking a winner deletes the losing version and its tab; an older winner becomes the meeting's notes; "About the same" keeps both.
- **Resume** — a resume that adds nothing leaves the meeting and its notes exactly as they were.
- **About you** — at the top of Profile Intelligence → Cue Cards, read by live answers in every mode. Pro or trial.
- **Free trial** — starts by itself at a meeting with no AI set up; ends when its AI allowance runs out as well as at 30 minutes, with a "Free trial is almost over" warning; a refused answer says the trial ended instead of "check your API keys".
- **Speech** — failover skips providers that cannot handle the meeting's language; when your provider stops your key for quota, the banner says so and names the backup; local speech models say why they stopped (memory, download or engine).
- **Capture and screen answers** — Cmd/Ctrl+Y keeps HackerRank's statement and formulas, and a refused screenshot answer is retried with the page cropped.
- **Code checks** — Go is checked on Windows too, and an answer the toolchain could not check is never "corrected".
- **Reference files** — thirty or more PDFs index in batches and resume, and Spanish searches match accented text.
- **Home** — the meeting list shows meeting names only, and a meeting is deleted with one click on a Delete pill.
- **Settings** — a new Overlay tab, Connectors rebuilt, Skills folded into Intelligence, the Dictionary as word pills in Audio, one text size scale; Ambient AI Chat in General and Do not save meetings under Advanced.
- **Chat sheets** slide in and close smoothly.
- **Display** — restoring Natively brings it to the display under the pointer.
- **Ambient AI Chat** — shows "Mic is off" when it hears nothing, with Turn on mic. Turned off once on upgrade to 3.0.
- **Pro lifetime** — $60, with $79 struck through during a named sale.

### Fixed

- **Windows system audio** — capture that never started, went silent or played on another device works, and antivirus HTTPS scanning (Kaspersky and similar) no longer breaks connections.
- **Transcription** — meetings with no words transcribed on macOS and Windows, local models on a fresh machine, and Soniox going deaf after a silent start.
- **Speech language** — Auto follows the speaker for the whole meeting on Natively speech instead of locking onto the first language.
- **Garbled transcripts** — English no longer comes back as nonsense in another alphabet on microphones whose audio could not be converted to 16 kHz.
- **Speech errors** — a wrong key, expired plan or empty account says so and stops instead of "reconnecting"; ElevenLabs shows Out of Credits and no longer stays silent after a session ends.
- **Groq speech** — longer pieces, so its per-request minimum no longer inflates your bill.
- **Local models** — a memory reading the OS fails to take no longer blocks every local model.
- **Overlay** — the first quick-action answer no longer leaves the window too short; copy buttons work on Windows; a banner whose text changed twice quickly no longer goes blank; light-mode code blocks lose the white bar behind each line.
- **Windows** — the notes window takes clicks after a second notepad meeting; the launcher no longer goes see-through after the splash and keeps its rounded corners; overlay banner buttons open the right settings.
- **Codex** — held-back answers are no longer cut off, and the default model works with a ChatGPT account.
- **Phone Mirror** — the Answer chip shows while recording, and photos from the phone no longer pop the overlay up.
- **Free trial** — the end-of-trial card shows what the trial used instead of zeros.
- **Meetings** — meetings left in the old Natively folder are copied into the current one.
- **Calendar** — a failed sign-in ends cleanly and says why.
- **Follow-ups** — Shorten and Rephrase say why they failed instead of spinning.
- **Debug log** — opening Natively while it is already running no longer wipes the running app's log.
- **Sidrune** — Get API key opens the global sign-up with the NATIVELY promo.

### Technical

- The app is called Natively again on both platforms; 2.9.2's system process names are gone and the data folder moves back on first launch. Process Disguise still presents the app as Terminal, System Settings or Activity Monitor.
- Source maps are no longer shipped inside the app.
- The native audio module builds on macOS 27 with Xcode 27; the shipped module is stripped as before on macOS and Windows.
- The debug log records the microphone format ("Mic format: declared X Hz, device Y Hz").
- Electron 43.7.7 and Node 22.13 or later, unchanged from 2.9.2.

## [Unreleased]

### Reverts

- **Revert "fix(provider-state): senior-review follow-ups" (commit `a524329`, reverted in `9b7f84d`)**: The senior-review-fix commit landed with a commit message and changelog entry that described fixes it did the opposite of — the diff was a silent, near-total revert of the entire `context-os-evidence-execution-repair` series (typed EvidencePack prompt governance, EvidenceResolver single-canonical retrieval, explicit source-switch handling, clarification short-circuit, producer-metadata embedding plumbing, Groq/OpenAI model-id ordering, IPv6 / numeric SSRF guards, FK cascade test coverage). It also deleted a previously-passing regression test (`KnowledgeIngestSpaceMetadata.test.mjs`) and rewrote a surviving test (`EmbeddingFallbackSinglePath.test.mjs`) to assert the regressed behavior, while claiming "71/71 focused tests pass". A post-merge `code-reviewer` pass caught the contradiction (7 CRITICAL, 2 HIGH) and recommended **BLOCK**. Reverting restores the parent `97daeba` state where every claimed-but-not-shipped feature already lives: `EmbeddingPipeline.getEmbeddingWithFallback()` returns producer metadata; `main.ts` wires the orchestrator through the metadata-returning path; `PRAGMA foreign_keys = ON` is enabled unconditionally on the shared connection; the FK cascade suite covers the full `mode_reference_files → knowledge_sources → knowledge_packs → knowledge_cards + entities/relations/index_versions` chain and bare `deleteMode`; `ipcHandlers.modelAvailable` matches Groq (`llama-`/`mixtral-`/`gemma-`/`meta-llama/`/`qwen/` + Groq-hosted `openai/gpt-oss-`) before the broad `includes('openai')` catch-all; `validateUrlForSsrf` blocks `::1`, `fc00::/7`, `fe80::/10`, and pure-numeric / `0x`-prefixed hostnames that some stacks silently re-interpret as `127.0.0.1` after DNS canonicalization; the Context OS H1 typed-EvidencePack path, EvidenceResolver single-canonical retrieval, explicit-source-switch resolution (`resolveExplicitSourceRequest` / `toLegacyUserExplicitSource`), and the `sourceOwner='clarify'` short-circuit that logs the exact `finalAction` (not a hardcoded `'answer'`) are all present. This revert commit has no other intent.

### What's New

- **Local speech models stop inventing words, and Nemotron Auto Detect works** (PR #764 by @Brosski224, with review follow-ups): Local models gave gibberish or made-up text ("You're", "Oh Whoa", "[?", "(upbeat music)") on clicks, coughs, noise and quiet voices. The Whisper-family worker now computes the silence checks transformers.js 3.8.1 ignores (no-speech probability, a repetition check, and, on Windows, a mean log-probability floor of −4 that drops a final the model itself scored as invented), decodes finals in timestamp mode, caps the token budget by audio length, and raises quiet segments to a normal level. On Windows the voice detector follows the room's noise floor instead of a fixed 0.008, keeps 300 ms before each phrase and waits 600 ms (1.2 s for a phrase under 1.5 s) before closing it. macOS keeps its previous voice-detector settings and has no confidence floor: they are per-platform (`localSttTuning.ts`) and the new values were not tuned on a Mac, where a live run dropped one-word answers ("Yes", "No") and delayed short phrases by about 4 s. Nemotron's **Auto Detect**, the default, was sent as English and returned empty text or romanised gibberish for Spanish, French, German and Hindi; it now uses the model's own Auto prompt and is offered in Settings. Slow models show a final before the next partial instead of 12–25 s late, glossary-prompt echoes are dropped, and the hallucination filter also drops punctuated outros ("Thanks for watching!"), letterless output, parenthesised sound labels and interjection-only lines; "uh-huh" and "mm-hmm" are now dropped too. One log line per final shows its audio length, inference time, no-speech probability and log-probability.

- **Google Calendar: a failed sign-in says why, in the browser and in Settings** (PR #639 by @markdudov, with review follow-ups): When the token exchange failed, the page in the browser always said "Google didn’t accept the sign-in code. It may have expired.", whatever had gone wrong, while Settings showed something else. For a failed exchange both now give the same reason: Natively's own sentence when event access was left unticked on Google's screen, Google's own sentence when Google sent one, "Google couldn’t finish the sign-in. Try again in a minute." when it sent none, and "Natively couldn’t finish signing in. Check your connection and try again." when Google could not be reached. Broader calendar permissions (`calendar.readonly`, `calendar.events`, `calendar`) now count as event access. Review follow-ups: a Google error reply in an unexpected shape left the browser page blank and Connect spinning for five minutes; Settings showed raw text such as "fetch failed", "access_denied", "invalid_client: … (HTTP 400)" or "Calendar auth timed out — port released."; a 200 reply with no token in it connected a calendar that never synced; and a token file that could not be saved turned a working sign-in into a reported failure, where the calendar now stays connected and the tokens are saved at the next refresh.

- **First-launch welcome and a shortcut tour** (PR #620): A fresh install now opens on a welcome screen after the splash and, on Get started, a three-step tour of the shortcuts that matter: Toggle Visibility, What to Answer and Take Screenshot. Each is tried for real against a working miniature of the overlay over a demo call, using your own bindings (⌘ on macOS, Ctrl on Windows). While the tour is up, main routes those global shortcuts to it as practice presses, so Toggle Visibility cannot hide the launcher the tour is drawn in and Take Screenshot captures nothing real; the routing is dropped the moment that window reloads or closes. The welcome is marked seen when the tour ends (finished or skipped), and an install that already went through the permissions card never sees it. Keys are matched on the physical key when Shift or Option changes the produced character, and holding a chord counts as one press. `npm run dev:agent` instances report the welcome as seen so the launcher stays reachable; set `NATIVELY_AGENT_WELCOME=1` to test it.

- **Meeting notes keep a renamed title in sync and the caret in place; Esc goes back; plan card, Settings and search bar polish** (PR #610 by @Brosski224, with review follow-ups): Renaming a meeting on its Summary page now updates the Home list. `Launcher` stays mounted behind the Summary and never re-read its list, so the old title stayed until the next refresh; `MeetingDetails` now calls `onTitleSaved` after `updateMeetingTitle` and the launcher re-reads the database. The title caret no longer jumps to the start while you edit: `EditableTextBlock` rendered its text as a React child, so the 600 ms autosave re-rendered the text node under the caret. The text is now written imperatively and only while not editing, which also covers the overview and action-item fields. The Summary has its own back button and **Esc goes back to Home**. It yields to anything that claims Esc first: the meeting chat, a field being edited, the search pill, Settings and any open dialog. The launcher header's back/forward arrows, and the forward history behind them, are gone. Windows stealth typing: the caret mirror no longer veils the typed text (it carried the input's translucent background on top of it), no longer drifts about 1.5px per character (`font: inherit` overrode its 13px size), and scrolls with text longer than the box. Plans & Billing: the Natively API plan card has no hover state and its blueprint grid always shows at full strength (in light it was barely visible at rest), and the price rolls digit by digit between plans; reduced motion shows the new price at once, and any price two 0-9 reels cannot show renders as plain text. Settings > General: the Advanced toggle reads **Show / Hide advanced settings** with `aria-expanded`, and the Windows-only *Protect Natively shortcuts* description fits on one line. The new strings, including the back button's label, are translated for es, ja, ru and zh. The launcher search pill takes the "My Natively" surface: opaque at rest, it blends into the same colour at 90% with its frost while open (250 ms in, 150 ms back). `src/components/**/__tests__` ran in no npm script and no CI job, so six of its tests had been failing on main unseen. It now runs as `npm run test:components`, in `test:ci` and as an enforcing Build Smoke step on both macOS and Windows. Of the six: the light plan-card shadow is padded back to the four-slot list its contract requires (two tests; the added slots are transparent, so it looks the same); `.t-tabs-pill` drops a `will-change: width` hint that can never be composited; two assertions are updated for a renamed meter class and for a provider mark that moved to the raster map; and the one assertion that reads the private `premium` submodule now skips in the fork-safe core scope.

- **Apple Speech: on-device transcription on macOS 26+, no API key** (PR #570 by @coocostory): Adds **Apple Speech** as a speech-to-text provider that runs entirely on the device through Apple's `SpeechAnalyzer` / `SpeechTranscriber`. Audio never reaches Natively or a cloud speech provider; macOS may contact Apple once to download the selected language's speech asset, and `PRIVACY.md` now says so explicitly. Transcription is isolated in a small Swift helper process (`native/apple-speech/main.swift`) that converts Natively's mono Int16 PCM to the analyzer's preferred format, drains `AVAudioConverter` tail frames before flush/end-of-input, and speaks JSON lines over stdio, so a crash in Apple's framework cannot take the Electron main process with it. `electron/audio/AppleSpeechSTT.ts` adds stdin backpressure, ordered deferred finalization, locale mapping, and terminal `local_stt_unavailable` errors; changing the recognition language mid-session restarts the helper on the new locale. While an asset is downloading the UI shows a **Preparing Apple Speech…** state (a new `'preparing'` STT status threaded through main → preload → renderer) and buffering is bounded to the most recent 10 seconds. The helper is not built by ordinary Electron or Windows builds: `scripts/after-pack.cjs` compiles it per target architecture during `afterPack`, before the existing signing hook, and `npm run build:apple-speech -- --arch arm64|x64|universal` builds it for local development. macOS release CI moves to the `macos-26` runner for the macOS 26 SDK, and both the packaged and development plists gain `NSSpeechRecognitionUsageDescription`.

  Review follow-ups shipped on top of the merge. (1) **A forced flush could destroy the final it was asked to produce.** `finalize()` is wired to `finalizeMicSTT()` — the Answer button — and force-finalizes a still-volatile result; driving the real compiled helper with synthesized speech, 1 run in 8 returned a final of `"......."` and another truncated `"…hiring plans."` to `"…hiring."`, so the debris landed on the question the user had just asked. The adapter now drops an `isFinal` segment containing no letter or digit in any script; partials are untouched, since each is replaced by the next. (2) **The 120-second startup timeout was unreachable whenever audio was flowing** — the 10-second pending cap tripped the unrelated "could not keep up with the audio" failure first. Trimming to the bounded tail now applies while the helper is not yet `ready`, not only during an asset install, so `MODEL_START_TIMEOUT_MS` can actually fire; backpressure *after* ready is still a hard failure, which is the case that genuinely means the helper fell behind. (3) **Windows no longer receives macOS troubleshooting.** A carried-over credential store could select `apple-speech` on Windows (the settings tile is `isMac`-gated, the stored value is not) and the user was told to upgrade to macOS 26; the non-darwin branch now says Apple Speech is macOS-only and to pick another provider, per the repository's cross-platform contract. (4) User-facing locale strings are **BCP-47**: `Locale.identifier` yields ICU form, so the download notice read "…for `zh_CN`" and the `ready` line reported `en_US`; both now use `identifier(.bcp47)`, verified against the recompiled helper. (5) The provider tile description and the Settings explanation are wrapped in `t()` like every neighbouring string. (6) `scripts/verify-packaged-local-assets.mjs` now checks the macOS helper exists and is executable — it was the only packaged asset with no verification gate, because `afterPack` writes it directly rather than going through `files`/`extraResources`, so an unwired hook would have shipped a build that failed at runtime with a spawn `ENOENT`.

  (7) **A flush destroyed the recognition of everything spoken after it.** `SpeechAnalyzer.finalize(through:)` cannot be used to force a final mid-stream. Measured against the compiled helper with one sentence and a flush 1.6s in: `finalize(through: nil)` recovered **11.1%** of the utterance's words — the audio after the flush came back as punctuation debris (`",.........."`) — and in a second harness no final arrived within 20 seconds at all; passing an explicit boundary time instead (`finalize(through: fedThrough)`, with `AnalyzerInput.bufferStartTime` supplied) **deadlocked**. Draining the converter and the converter's lifetime were ruled out: keeping the converter across a flush scored worse (4.4%), and so did skipping the drain. The only finalization Apple honours without corrupting what follows is `finalizeAndFinishThroughEndOfInput`, which ends the session — so `flush` now ends the current analysis session (finish the input stream, finalize through real end-of-input, drain its results) and opens a fresh `SpeechAnalyzer`/`SpeechTranscriber` for the audio that follows. Word recall goes **11.1% → 77.8%** (deterministic over 6 runs; the residual loss is the word straddling the flush, which is inherent to cutting mid-utterance), and flush→final latency goes from *never* to **77 ms**. Live-confirmed in the real app: pressing Answer mid-sentence previously left `"in the....."` and `", of, the hiring plan and revenue."` in the transcript, and now leaves `"was number one about the hiring plan and revenue."`.

  Everything after that came from driving the real app rather than reading the diff, and two of them were only found because a check failed in a way the code review had not predicted. **(8) English — the most common choice — crashed both channels on every meeting start.** `RECOGNITION_LANGUAGES` has a plain key for all 29 other languages (`spanish`, `french`, `japanese`) but English exists only as `english-us`/`uk`/`in`/`au`/`ca`, so an install predating that split had a bare `english` persisted that matched nothing, and the adapter forwarded the settings key itself to Apple as a locale: *"Apple Speech does not support language english"*, `local_stt_unavailable`, both channels, every start. Probed against the framework, that fallback could never have worked for any unmapped key — `supportedLocale("english")` and `supportedLocale("spanish")` both return nil — and the obvious alternative was worse than the error: bare `en` resolves to **en-IE**, Irish English, so falling back to `iso639` would have silently mis-transcribed instead of failing loudly. Fixed at the source: `getSttLanguage()` now normalises the stored key once, which is also what **(9)** repairs — Settings was telling users *"english isn't available in Apple Speech"* and leaving Accent/Region blank while the provider transcribed en-US perfectly, because the renderer and the adapter had drifted into two different ideas of what the selection meant. Normalising where both read from makes them agree by construction, and un-breaks the other providers too: Google warns and returns on an unknown key and Deepgram skips it, so anyone who picked English expecting en-GB had been getting their default all along.

  **(10) The sixth language was a permanent dead end.** `AssetInventory` allocates at most five locales per app and an install takes a slot that is never returned, so after five languages every further download failed forever with Apple's own *"Too many allocated locales, 5 maximum"* and nothing in the app could recover it. The obvious fix — quietly release a slot to make room — was written, tested, and **reverted**, because the test showed it destroys data: after releasing `zh-CN`, Chinese was gone from `installedLocales` and a session on it failed outright. Releasing does not free a slot, it deletes the language. So the cap is surfaced instead of worked around: Settings shows **Downloaded languages N / 5** with a Remove per language, disables Download when full, and says plainly that removing deletes the model. **(11)** Settings now also marks each language INSTALLED or DOWNLOAD and hides the 20 of Natively's 30 that Apple cannot transcribe at all — picking Russian or Arabic used to produce the same hard failure English did — and offers the download up front with a live progress bar, so the wait happens in Settings instead of stalling the first meeting. No size is shown because Apple exposes none: `Progress.totalUnitCount` is 1, not a byte count. **(12)** Finally, only `main()` may now terminate the helper; the results task records its failure and returns rather than calling `exit(1)` from a detached task, past the error handler and every `defer`.

- **Google STT: selecting Chinese no longer kills transcription for the whole meeting** (PR #494 by @averatec0773, with a follow-up that closes the wider class): Picking **Google** as the STT provider and **Chinese** as the language produced zero captions for the entire session, silently, while English worked. Two independent mismatches lined up only for Chinese. `RECOGNITION_LANGUAGES` resolves Chinese to `zh-CN` and `GoogleSTT` forwarded that verbatim as Google's `languageCode`, but STT v1 has no `zh-CN` — Mandarin is `cmn-Hans-CN` (Traditional is `cmn-Hant-TW`); and `startStream()` hardcoded `model: 'latest_long'`, which v1 does not offer for Mandarin at all. Either one is rejected on the very first `streamingRecognize` with gRPC `INVALID_ARGUMENT` (code 3), which is in `PERMANENT_GRPC_CODES` → `isFatalError = true` → the guard at the top of `write()` drops every subsequent audio chunk with no retry. #494 translates `zh-*` → `cmn-*` inside the Google adapter (the shared map still exposes `zh-CN`, because Deepgram/Soniox want it) and falls back to the `default` model for the two Mandarin codes; every other language keeps `latest_long` byte-for-byte.

  The follow-up fixes the *class* rather than the instance. A static two-entry allowlist cannot be proven complete: Google retired the STT **v1** language × model table (`/speech-to-text/docs/languages` and `/speech-to-text/docs/speech-to-text-supported-languages` both now redirect to the v2 doc, which uses `chirp`/`long`/`short` and has no `latest_long` column), so any *other* locale lacking `latest_long` was still a silent total failure waiting to happen. `GoogleSTT` now treats the **first** code-3 rejection of a `latest_long` stream as a model problem rather than a permanent one: it downgrades to `model: 'default'`, lets `write()`'s existing lazy reconnect reopen the stream, and does **not** re-emit the error (main.ts's consecutive-error counter would tear the session down anyway — the same reasoning that already keeps the code-11 idle timeout quiet). The retry is bounded: a second code 3, or one raised while already on `default`, is permanent exactly as before, and codes 7/16 (`PERMISSION_DENIED`/`UNAUTHENTICATED`) are untouched since no model change can fix auth. The model choice moved into one `resolveModel()` helper so the static allowlist and the runtime downgrade apply at a single point, and a downgrade is cleared on `start()` and on a language change — it is a fact about one stream attempt, not a permanent property of the instance. A locale that is genuinely unsupported now costs one failed round-trip at the start of a meeting instead of the whole meeting's captions. New `electron/audio/__tests__/GoogleSttInvalidArgumentModelDowngrade.test.mjs` drives the real compiled `GoogleSTT` against a recording stub `SpeechClient` and asserts the model that actually goes on the wire across all six paths (supported → `latest_long`; known-unsupported → `default` with no round-trip; code 3 → downgrade, no fatal, no emit; second code 3 → fatal *and* emitted; 7/16 → immediately fatal; fresh `start()` → downgrade cleared); the two downgrade cases were verified to fail against the pre-follow-up build. #494's own `GoogleSttMandarinLatestLongFallback.test.mjs` was made location-agnostic in the same commit, since hoisting the decision into `resolveModel()` broke its assertion that the guard lived inside `startStream()`'s body while the contract itself still held.

- **Chinese meeting PDFs render instead of coming out as boxes** (PR #501 by @averatec0773, with review follow-ups): jsPDF's built-in Helvetica is WinAnsi/Latin-only with no CIDFont, so every CJK codepoint in an exported meeting was an empty box or was dropped outright, and long Chinese lines overflowed the page because `splitTextToSize` breaks on spaces and CJK has none. When a meeting contains CJK the exporter now embeds a GB2312 + Latin subset of **Noto Sans SC** (SIL OFL 1.1, `src/assets/fonts/LICENSE-NotoSansSC.txt`) and the output carries CIDFont + Identity-H + ToUnicode, so Chinese renders correctly and stays selectable and copyable; wrapping switches to per-character break units for CJK while keeping Latin words whole. The font is pulled as a lazy ~2.8 MB `import()` code-split chunk rather than `fetch()`ed, because the packaged renderer runs on `file://` where Chromium's Fetch API refuses local URLs — so English-only exports and app startup never load it. Two review follow-ups shipped with the merge: (1) the font is applied **per run** rather than document-wide, because the subset carries only 1 of the 96 Latin-1 Supplement codepoints and jsPDF's Identity-H encoder does not merely drop an unmappable `U+0080–00FF` character — it discards the rest of the string, so "José Müller said the room was 25°C" was silently exported as "Jos"; each run now keeps the font that can encode it (the two encoders split exactly at `U+00FF`), which also recovers `—` and `…`; (2) the CJK detection regex and the line-break regex spelled the same four ranges twice with literal characters and silently disagreed — one used 豈 `U+8C48`, the other 豈 `U+F900` — and with no `u` flag the wider range covered `U+D800–DFFF`, so every surrogate half matched on its own and split emoji into two break units while breaking Hangul per character; both are now built from one escaped source string with `u`. New `src/lib/pdfCjkText.mjs` holds the pure helpers with 17 tests under `npm run test:lib`; the two homoglyph guards were verified to fail against the original regexes. Still dropped (pre-existing, unchanged in kind): `•` and `“ ”`, which neither font can encode.

- **Windows: the shortcut guard is now on by default, with a Settings toggle (`Protect Natively shortcuts`)**: The guard is the always-on `WH_KEYBOARD_LL` hook that swallows and self-dispatches Natively's own global chords, so a `RegisterHotKey` registration the OS silently dropped (sleep/wake, display change, workspace switch) can no longer leak its completing character into whatever you were typing in — a stray newline from `Ctrl+Enter`, a digit from `Ctrl+1`. It was previously opt-in and off, which meant nobody got the fix. It now defaults on, and **Settings → Protect Natively shortcuts** is the opt-out for anyone whose antivirus/EDR objects to a persistent low-level keyboard hook (the original reason for defaulting off). The guard's chord table is now filtered by the active launcher/overlay mode and re-armed on every mode switch, so the hook can no longer dispatch a shortcut that is disabled in the current mode, and `Ctrl+↑/↓` plus `Ctrl+Alt+←/→` (the scroll binds) are now covered — they were previously dropped from the table and left to `RegisterHotKey` alone. Windows-only; macOS uses `CGEventTap` and has no `RegisterHotKey` drop to guard against, so nothing changes there and the toggle is not shown. Swallowing is still strictly limited to chords the app has actually registered: bare modifiers are never swallowed, `Win` combos return to the OS untouched, and `Ctrl+Alt` is accepted only with an arrow key so AltGr-generated text (`@ € { } \ ~` on EU layouts) can never be intercepted.

- **Opt-in native OOM evidence capture for launcher startup investigations**: Adds `NATIVELY_NATIVE_OOM_TRACE=1`, an inert-by-default local diagnostic session that writes a capped 5 MB NDJSON trace under `userData/diagnostics/`. The trace uses an allowlist-only schema: it records process memory, launcher process identity, OS memory totals, BrowserWindow lifecycle markers, and aggregate outbound IPC channel counts/estimated byte sizes — never message payloads, transcripts, prompts, URLs, credentials, screenshots, or tokens. `NATIVELY_NATIVE_OOM_CONTENT_TRACE=1` additionally captures one bounded 25-second Chromium trace after launcher load, scoped to the main and launcher renderer processes with Chromium argument filtering enabled. Launcher `render-process-gone`, window-close, and quit paths stop the content trace safely. Adds development-only `NATIVELY_LAUNCHER_ISOLATION=shell|global-surfaces` controls for controlled Windows/macOS bisection without changing packaged behavior: `shell` isolates the Electron/preload shell before React mounts; `global-surfaces` retains the launcher while excluding root-level banners, toasters, prompts, and promos. Six focused privacy/lifecycle tests cover disabled behavior, payload exclusion, IPC aggregation, disk cap, and content-trace gating/idempotency.

- **Context OS document-grounding benchmark, evidence execution, and retrieval hardening**: Added a parser-faithful 200-question real-PDF benchmark harness with a fixed 140-development / 30-validation / 30-sealed-holdout protocol, production Electron manual-chat lifecycle, safe benchmark audit/prompt-audit artifacts, deterministic scorer, and a distinct-invocation MiniMax-M3 semantic judge tier that upgrades wording-equivalent answers without overriding deterministic hard failures. Context OS now governs document-structure turns through one canonical typed `EvidencePack` and fixes three structural retrieval failures: ToC navigation confidence now retains the answerability signal (preventing false insufficient-evidence refusals), low-confidence/rerank gating uses that same positive answerability score (preventing a headless reranker stall), and leaderless Chapter 1 ToC entries are retained. Added structural-answer routing (`document_structure_answer`), ToC promotion only for structural questions, targeted section restoration before admission-floor loss, space-aligned PDF table row preservation, and OKF distinctive-term/IDF scoring so entity-parent cards do not silently hide a more-specific section. Removed pre-existing thesis-specific Mercury/Jetson/ESP32 controller ranking rules and added a production-source no-benchmark-leak guard. Final no-hardcode live development run: 104/140 deterministic (74.3%), 109/140 two-tier (77.9%), 140/140 lineage valid, 0 contamination, structure 8/8; validation and sealed holdout remain intentionally unrun pending the development gate. Full artifact report: `docs/context-os/200q-real-backend/BENCHMARK_REPORT_2026-07-13.md`.

- **Provider state-awareness — runtime ladders stop lying after credential removal**: Fixes the class of failures where the LLM/RAG/Settings stack continued to consult a provider whose key had just been cleared, producing wasted cloud calls (`403 PERMISSION_DENIED` from a deleted Gemini key), Codex "Not signed in" errors after OAuth sign-out, stale Settings dropdowns still showing the deleted default model, and embedding pipelines stuck on a stale cloud provider instead of degrading to Ollama/local. Five interlocking changes close each leak: (1) `LLMHelper.setApiKey/setGroqApiKey/setOpenaiApiKey/setClaudeApiKey` now null the in-memory client (and reset health/local-disable state) on an empty key, so every `Boolean(this.client)` / `Boolean(this.openaiClient)` gate becomes truthful the moment the user removes the key in Settings — `switchToGemini('')` no longer constructs `new GoogleGenAI({ apiKey: '' })`; (2) Codex is now gated through a single OAuth-aware helper `isCodexAvailable()` that requires `codexCliConfig.enabled` **and** `CodexOAuthService.getStatus().signedIn === true`, used at every structured-generation / direct-call / streaming / routeWithScopeFallback site; both Codex sign-out paths (`codex-cli:logout` and `codex:sign-out`) now broadcast `credentials-changed` and refresh a stale default model, so Codex disappears from Settings immediately on ChatGPT sign-out; (3) the embedding pipeline's change detector is bidirectional (`_isConfigChanged` now compares normalized prev vs next for `openaiKey`, `geminiKey`, `ollamaUrl`, the Gemini key-pool, model dims, data scopes, and `explicitKeyManagement`), so removing a key re-resolves the provider instead of silently keeping the previous cloud instance until restart — and Settings-triggered reinitialization passes `explicitKeyManagement: true`, which makes `EmbeddingProviderResolver.buildGeminiKeyPool` skip `process.env.GEMINI_API_KEY(_2.._6)/GOOGLE_API_KEY` so a cleared UI key can never be resurrected from the environment; (4) `getEmbedding()` and `getEmbeddingForQuery()` now fallback-and-promote to the local provider on primary failure (mirroring what batch embedding already did), persist `last_embedding_space`, and emit `embedding:space-persist-failed` if persistence fails — so JD/resume/reference-file ingestion and live query embeddings degrade to bundled local embeddings instead of storing unembedded nodes or lexical-only rows; (5) embedding auth failures now carry `permanentAuthFailure` + status + body, Gemini marks the offending key auth-dead and rotates within the pool while 429s remain bounded cooldowns, OpenAI's `embed/embedBatch` classify 401/403 as permanent, and `probeAvailable` short-circuits on permanent auth (no three-try hysteresis on a dead key). `src/components/settings/AIProvidersSettings.tsx` now subscribes to `onCredentialsChanged` and reloads credentials/default-model state on every IPC credential change, includes Codex only when `codexOauthStatus.signedIn && codexCliConfig.enabled` (the legacy `signedIn || enabled` is gone), stops re-inserting an unavailable `defaultModel` into the dropdown, clears LiteLLM runtime model + base URL + max-tokens form fields when another window removes the proxy, and resolves an unavailable runtime default to a safe ladder (Natively → cloud-by-key → signed-in Codex → LiteLLM-discovered → custom → Ollama → `natively`, never keyless Gemini). Live meeting indexing now embeds each live tick as one coherent batch via `getEmbeddingsWithFallback()`, so a primary→local promotion cannot store early chunks in the old cloud space while stamping the meeting with the new local space; `electron/rag/__tests__/LiveRAGIndexerSpacePromotion.test.mjs` proves every stored live chunk remains searchable under the stamped space. Five new focused regression suites: `electron/services/__tests__/ProviderStateAwareness.test.mjs` (LLMHelper setter empty-key clearing, switchToGemini empty-key delegation, Codex OAuth gating on every ladder, `codex-cli:logout` + `codex:sign-out` broadcast, all 7 IPC credential handlers refresh + broadcast), `electron/services/__tests__/AIProvidersSettingsState.test.mjs` (settings subscribes to `credentials-changed`, Codex requires signedIn+enabled, unavailable default is not re-inserted, LiteLLM models load/clear on proxy presence), `electron/rag/__tests__/EmbeddingConfigStateAwareness.test.mjs` (`_isConfigChanged` is removal-aware, `_isConfigImprovement` no longer survives, `explicitKeyManagement` plumbs through RAGManager → EmbeddingPipeline.initialize, Settings handlers do not OR removed keys with env vars), `electron/rag/__tests__/EmbeddingFallbackSinglePath.test.mjs` (`getEmbedding` and `getEmbeddingForQuery` fallback to `fallbackProvider`, promote it on success, persist `last_embedding_space`), and `electron/rag/__tests__/EmbeddingProviderAuthClassify.test.mjs` (Gemini 403 marks key auth-dead and rotates within pool; 429 stays a cooldown; OpenAI 401/403 carry `permanentAuthFailure`+status+body; resolver `probeAvailable` does not retry on permanent auth). 40/40 focused provider-state tests pass; `npm run typecheck:electron` and `npm run build:electron` clean.

- **Undetectable mode: Dock icon no longer leaks after "Stop meeting" (macOS)**: Fixes the intermittent stealth failure where, with undetectable mode ON, starting a meeting then pressing **Stop** *sometimes* revealed the Natively Dock tile. Root cause: `endMeeting()` swaps the visible window overlay→launcher via `WindowHelper.switchToLauncher()`, which does `launcherWindow.show()` + `.focus()`. The launcher is a **regular** macOS window (no `type: 'panel'`, no `skipTaskbar` — unlike the overlay NSPanel), so the activating show re-activates the app as a foreground app; macOS re-registers it and re-shows the Dock tile that `app.dock.hide()` had suppressed, with nothing re-asserting stealth afterward. It was intermittent because macOS asynchronously coalesces and sometimes drops dock/activation-policy calls, so whether the tile stuck depended on timing. Fixed at the single choke point every launcher show funnels through: `switchToLauncher()` now calls a new `AppState.reassertUndetectableStealth()` (gated on `darwin` + `getUndetectable()`) **after** the show, which drives the same self-verifying `_enforceDockState()` loop the toggle path uses — it polls `app.dock.isVisible()` (the OS ground truth) and re-applies `dock.hide()` + content protection until reality matches intent, so a dropped or late dock op cannot defeat it. The pre-existing startup convergence (`applyInitialUndetectableState()`) now delegates to the same hardened method, and `reassertUndetectableStealth()` clears any in-flight enforcement timers before starting so bursty Stop→Start→Stop cycles don't stack redundant loops. The one launcher-show that bypasses `switchToLauncher()` — the `settings:open-tab` IPC handler — was also closed: its undetectable arm keeps the non-activating `showInactive()` **and** now re-asserts stealth, so no launcher-show path can leak the tile. New regression suite `electron/audio/__tests__/UndetectableDockLeakOnLauncherShow.test.mjs` (source-contract guards that fail against the pre-fix source + a behavioral convergence model proving the loop reaches "dock hidden" even when the OS drops the first `hide()`); 63/63 across the stealth/dock/meeting/window/screenshot suites, typecheck clean.

- **JD / Resume JIT pipeline — job-description questions now reach the prompt**: Fixes the class of failures where a question about the *target role* ("what does this role require?", "what are the top skills for this JD?", "does the JD mention salary?") silently dropped the job-description before any prompt was built, so the model answered blind or said it "didn't have the JD". The active JD was always stored, structured, and fresh — the answer classifier simply never routed it. Six new **JD-source answer shapes** are added to `AnswerPlanner`: JD-only (`jd_summary_answer`, `jd_requirements_answer`, `jd_fact_answer`, source-owner `profile_jd`, `jd` layer primary) and resume+JD (`resume_jd_fit_answer`, `resume_jd_gap_answer`, `resume_jd_intro_answer`, source-owner `mixed`, both `resume`+`jd` layers). Routing is driven by a conservative `resolveJdSourceType` resolver placed *early* in the classify chain (before the negotiation/identity/skills/unknown branches that used to swallow these), keyed off **generalized shape cues** — a JD-reference cue (this JD / the role / job description / they require) versus a first-person candidate cue (my / I / should I) — never off any specific JD title, company, project name, or benchmark string. It defers to the proven `JD_FIT_PATTERNS` / `GAP_PATTERNS` branches wherever they already route resume+jd, so only genuinely missed or mis-routed shapes are claimed. Concretely: "tell me about yourself **for this role**" / "walk me through my resume **with this JD in mind**" stop collapsing to `identity_answer` (which forbade jd); "how would you explain your **lack of experience** in the JD requirements" stops collapsing to `technical_concept_answer`; "most relevant **project/internship for this JD**" stops dropping the jd layer; "skills **required for this role**" stops forbidding jd.

- **Full source-tagged JD evidence in the JIT prompt**: `selectManualProfileEvidence` now emits the *whole* structured JD — requirements, responsibilities, technologies, keywords, nice-to-haves, level, employment type, min-years, summary (source-tagged `profile_jd`, capped) — not just title/company. `ProfileJitPromptBuilder` renders JD and resume evidence in **separate labelled blocks** (`<target_job_evidence>` / `<candidate_resume_evidence>`) with an explicit `<source_separation_rules>` block: a JD requirement may never be presented as the candidate's claimed experience, and a JD requirement the resume doesn't show is a *gap*, never fabricated. JD-fact questions with an absent field (salary/relocation) answer honestly — "the JD does not specify that" — and never ask the user to upload a JD that is already loaded, and never pivot to salary negotiation unless the user explicitly asks how to negotiate.

- **Honest evidence diagnostics ("layers selected" ≠ "evidence present")**: The misleading `structured_jd_used = Boolean(jd) && layers.includes('jd')` is replaced by `jdEvidenceCount > 0`, measured from the source-tagged `EvidenceItem`s that actually rendered into the prompt. A new per-answer diagnostic object carries `activeJDId/Hash`, `activeResumeId/Hash`, `jdEvidenceCount`, `resumeEvidenceCount`, `hasProfileJDBlock`, `renderedEvidenceSourceTypes`, `exactQuestionIncluded`, `finalGenerationMode`, and `providerActuallyDispatched`. A new canonical `electron/llm/ActiveProfileContext.ts` read-model supplies the provenance (sourceId + content hash) so a JD question can be reconciled end-to-end.

- **Full-JIT law enforced — AOT prepares evidence, the provider writes every answer**: New `jitFinalAnswerEnforced` feature flag (default ON). The AOT-precomputed intro/identity string is no longer emitted verbatim as the final answer at either `LLMHelper` site (streaming + non-streaming) or via the legacy deterministic profile fast-path in `ipcHandlers`; it is demoted to a `<candidate_identity_fact>` evidence block and the provider generates the user-visible answer just-in-time. The AOT precompute is retained for latency; only the verbatim emit is removed. Bare social greetings ("hi") keep their instant canned reply (a new `isBareGreeting` flag on `PromptAssemblyResult` distinguishes them from factual intros). Flip the flag OFF to restore the legacy fast paths instantly.

- **Prior-answer contamination containment**: On the manual, non-document-grounded path, candidate/JD answers now wrap the rolling snapshot's prior assistant turns in `<previous_responses trust="low" authority="non_authoritative" purpose="conversation_continuity_only">` so an earlier wrong answer can never re-enter the next prompt as JD/resume evidence — a clean transcript is untouched, and document-grounded strip behavior is unchanged.

- **Tests & docs**: `electron/llm/__tests__/JdResumeJitPipeline2026_07_07.test.mjs` (37 tests across JD routing, JD evidence, honest absence, resume+JD, resume-only regression, coding regression, telemetry honesty, and an anti-hardcoding mutation block that renames the JD title/technologies, removes salary, renames projects/companies, and paraphrases every question — behavior must hold with zero code change) and `ActiveProfileContext2026_07_07.test.mjs` (6). Read-only verifiers `tools/jd-resume-jit-investigation/verify-jd-{routing,evidence}.mjs` (26/26 + 6/6) drive the real compiled pipeline. Core routing/evidence/policy regression suites stay green (261/261). Full write-up in `docs/JD_RESUME_JIT_IMPLEMENTATION_REPORT.md`; policy in `docs/PROFILE_INTELLIGENCE_FULL_JIT_POLICY.md` gains the "JD as target-role source" and "evidence is proof, layers are not" sections.

- **Skill deletion in Settings → Skills**: User-installed skills (e.g. `code-simplifier`) now have a per-row delete control — hover-reveal Trash2 icon (also revealed on keyboard focus, with a `[@media(hover:none)]:opacity-100` touch-device fallback that always shows the button on non-hover hardware). The hover-reveal animation matches the meeting-notes action-bar idiom at `MeetingDetails.tsx:696` (subtle `translate-y` slide-up + 160 ms `ease-out` reveal) — both consumers share the same animation contract so users see one consistent reveal pattern across settings panels. First click on the trash enters an inline 2-step confirm row (Cancel + red Delete) with Escape-key dismissal, 6-second auto-cancel, and `aria-live="polite"` for screen readers — replacing the original `window.confirm()` system dialog after a senior-review UX audit. Per-skill in-flight tracking via `deletingIds: Set<string>` prevents double-click races. The delete is TOCTOU-safe: `SkillsManager.deleteSkill()` calls `fs.realpathSync` on both the target and `skillsDir` at delete-time, then `fs.rmSync({recursive:true,force:true})` — meaning a symlink-swap between the initial `loadSkills()` read and the delete is closed by the realpath containment check. Sanitized error messages ("Could not delete skill.") — no internal-implementation detail leaks to the renderer banner. Built-in skills (e.g. `humanize-ai-text`) are protected at three layers and have no delete affordance rendered: (1) `skill.source !== 'builtin'` UI gate, (2) `SkillsManager.deleteSkill()` refuses with a clear error if a direct IPC call slips through, (3) `ensureBuiltinSkills()` would silently re-seed the folder anyway. (`76d531b`, `b1e4fc6`, `3950df8` — 1 file, +56/-112 net for the final shape.) See the **Code Review Fixes (2026-07-06)** section below for the senior review findings and the cumulative UX fixes that shaped this.

- **LiteLLM AI Gateway**: Added LiteLLM as a built-in provider, giving access to 100+ LLM providers (AWS Bedrock, Google Vertex AI, Azure, Cohere, and more) through a single OpenAI-compatible proxy. Configure the proxy URL and optional virtual key under Settings → AI Providers → LiteLLM Proxy; models are auto-discovered from the proxy and listed with a `litellm/` prefix. Max output tokens default to **Auto** — each model's real output budget is read from the proxy's `/model/info` registry (fallback 8,192) — with a manual dropdown override (4K–1M). Routes through the same data-scope gating, rate-limiting, and abort-aware streaming as every other cloud provider.

- **Native-module architecture guard (four layers)**: Closes the recurring Rosetta-poisoning bug where `better-sqlite3` / `keytar` `.node` binaries got built for `x86_64` on Apple Silicon Macs (silent `ERR_DLOPEN_FAILED` → "Local database is DISABLED" at startup). Layer 1: shared `electron/lib/nativeArch.{mjs,cjs}` — single source of truth, hardware-arch via `sysctl hw.optional.arm64` (Rosetta-immune). Layer 2: boot-time gate in `electron/nativeArchGate.ts` — module-load-time synchronous check that throws BEFORE any `init_DatabaseManager()` call, so the failure can no longer happen silently; uncaughtException handler renders a native modal dialog with the platform-correct one-line fix and exits 1. Layer 3: `patches/better-sqlite3+12.11.1.patch` + `patches/keytar+7.9.0.patch` — `patch-package` `preinstall` injection so even `npm rebuild <pkg>` / `npm install <pkg>` flows are guarded (re-applies automatically via the postinstall chain). Layer 4: `.husky/pre-commit` runs `verify-native-arch.js` on every commit (chained with the legacy `react-doctor` + `code-review-graph` hooks, which husky 9 had silently bypassed via `core.hooksPath`); CI gains a `Verify native module architecture` step. Drift guard: `electron/lib/__tests__/nativeArchParity.test.mjs` asserts the cjs/esm shims stay byte-equivalent (caught a real drift on first run). User-facing fix command: `arch -arm64 npm run rebuild:native`. (`15a3838` — 13 files, +973/-81.)

### Production launch hardening (2026-07-07) — "stuck at logo" on first start

Fixes for a production-only failure where new users were stuck on the black launch logo / a "Setting up AI memory… 0%" pill on first start, while dev and the developer's own machine worked. Root-caused from five clean reinstall boot-logs. Dev never reproduced it (no asar; the developer already had Ollama models + a warm ONNX runtime).

- **ONNX runtime peers were sealed inside the asar** (`package.json` `asarUnpack`). The prior fix unpacked `@huggingface/transformers/**`, but its bare-specifier peer dependencies — `onnxruntime-common`, `onnxruntime-node`, `onnxruntime-web`, and `@huggingface/jinja` — are **hoisted to top-level `node_modules`**, so they stayed packed inside `app.asar` while transformers ran from `app.asar.unpacked`. Node's ESM resolver couldn't cross the boundary, producing the every-boot `Cannot find package 'onnxruntime-common' imported from app.asar.unpacked/.../transformers.node.mjs` and breaking **every** on-device model in production (intent classifier, local embedder, Whisper, reranker). Added the full peer closure to `asarUnpack`. `electron-builder.signed.cjs` inherits it via `{ ...base }`.

- **Preloaded Model-Selector window `kill -9`'d a healthy Ollama on every boot** (`src/components/ModelSelectorWindow.tsx`). The hidden model-selector preload called `getAvailableOllamaModels()`, and on an empty list ran `forceRestartOllama()` — but an empty list is *also* the state of a perfectly healthy daemon with zero models pulled. New users with Ollama installed but no models had their daemon killed on every launch, which aborted the background `nomic-embed-text` embedding pull mid-stream (`[OllamaBootstrap] Pull failed: terminated`) and left the "Setting up AI memory" pill stuck at 0%. Now gated behind a new `is-ollama-reachable` IPC (`LLMHelper.isOllamaReachable()`, a 1.5 s `/api/tags` liveness probe) so a restart only fires when the daemon is genuinely unreachable — an older preload lacking the method degrades safely to never-restart.

- **`forceRestartOllama` is now non-destructive for user-managed daemons** (`electron/LLMHelper.ts`, `electron/services/OllamaManager.ts`). Even if some other path calls it, it no longer `kill -9`s a reachable daemon the app didn't spawn: it checks `isOllamaReachable()` + the new `OllamaManager.getIsAppManaged()` and skips the destructive path for a reachable, user-managed Ollama.

- **Ollama embeddings bootstrap is skipped when a cloud provider is configured** (`electron/main.ts` `bootstrapOllamaEmbeddings`). Pulling the 274 MB `nomic-embed-text` on first launch is pure waste for users with an OpenAI/Gemini key (the RAG pipeline resolves to that cloud provider anyway) and was the thing racing the `kill -9`. Plus an in-memory single-flight guard in `OllamaBootstrap` (a `static inFlight` Set, deliberately **not** persisted so a session killed mid-pull still retries next launch) prevents concurrent pulls; the guard release is inside the `try/finally` so a pre-pull DB error can't wedge it permanently.

- **Splash can never trap the user** (`src/components/StartupSequence.tsx`). Added a 5 s hard-cap fallback alongside the primary 2.2 s dismiss so the launcher is always revealed even if the primary completion is ever prevented.

- **Renderer diagnostics now reach the log file** (`electron/WindowHelper.ts`, `src/main.tsx`). The main process logged everything but the renderer logged nothing to `~/Documents/natively_debug.log` — which is exactly why the first three "stuck at logo" logs were silent about the renderer. Added `WindowHelper.attachRendererDiagnostics(win, tag)` (launcher + overlay) capturing `console-message` (warn+error), `render-process-gone` (crash + reason/exitCode), `unresponsive`/`responsive` (hang = "stuck at logo"), `did-finish-load`/`dom-ready` (bundle-evaluated proof), and `preload-error`; plus `src/main.tsx` global `error`/`unhandledrejection` handlers, a `[renderer] main.tsx evaluating` marker, and a try/catch around React mount with a `#root not found` fatal log. A future crash or hang on a user's machine now leaves a precise trace.

### Renderer console hygiene (2026-07-08) — clean startup logs for release

Renderer-side warnings surfacing on every dev boot that needed to be silent before the next production release. None are crashes or functional bugs, but together they make production logs look noisier than the app actually is. All fixes verified via `npm run build`, `npm run typecheck:electron`, and `npm run build:electron`.

- **`onConnect` no longer leaks onto the DOM `<button>`** (`src/components/ui/ConnectCalendarButton.tsx`). The custom callback prop was declared on `ConnectCalendarButtonProps` and consumed internally via `props.onConnect?.()`, but it was never destructured before spreading `...props` onto the native button, so React forwarded `onConnect` to the DOM and emitted `Warning: Unknown event handler property 'onConnect'. It will be ignored.` on every launcher mount. Now destructured alongside `className`/`variant`, with both call sites repointed to the local `onConnect`. The persisted-status mount check is intentionally pinned to `[]` with an `eslint-disable react-hooks/exhaustive-deps` so the unmemoized inline callback the Launcher passes (`onConnect={() => setIsCalendarConnected(true)}`) cannot cause repeated `getCalendarStatus()` IPC polls every render.

- **Stable attendee keys eliminate the blank/duplicate React-key warning** (`src/components/Launcher.tsx`). The Launcher's next-meeting avatar row was using `key={a.email}`, so calendar attendees with empty `email` (resource rooms, unnamed invitees, some Google/Outlook entries) collapsed to duplicate `''` keys and triggered `Encountered two children with the same key, ''` on every poll. Now keyed on `email:${a.email}` when present, otherwise `${identity || 'attendee'}:${i}`. Index in the fallback is safe because `visibleAttendees` is a static `slice(0, 3)` (no reorder/filter between renders). `colorFor` was hardened in parallel with `attendeeIdentity || String(i)`. Also hardened the matching `initialsFor(a)` helper so a fully-empty attendee no longer risks `undefined.trim()` at render time — falls back to `'?'` instead.

- **Shared theme subscription eliminates `MaxListenersExceededWarning`** (`src/hooks/useResolvedTheme.ts`). `useResolvedTheme` is called from ~25 sites (Launcher, NativelyInterface, SettingsOverlay, HelpSettings, meeting overlays, toasters, etc.), and each call was registering its own `ipcRenderer.on('theme:changed', …)` via the preload bridge — well past Node's default listener cap of 10, surfacing `MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 theme:changed listeners added`. Reworked to a single module-level subscription: one shared `MutationObserver` on `<html data-theme>` plus one shared IPC listener, fanning out to a `Set<setter>` of mounted hook consumers; the shared subscription tears down only when the last consumer unmounts. Live updates still fire on every theme change, the pre-React `data-theme`/`localStorage` write in the IPC handler stays in one place (single source of truth), and StrictMode mount→unmount→mount is idempotent via the existing guards. Net `theme:changed` listeners drop from ~27 (main.tsx + App.tsx + 25 hooks) to a small fixed count.

- **Vite production chunk warning suppressed for an intentional Electron-local build** (`vite.config.mts`). The deliberate vendor split leaves the main entry at ~1.32 MB minified / ~329 kB gzipped — comfortably under our real budget (we ship assets locally; the constraint is gzipped size, not minified bytes). The previous `chunkSizeWarningLimit: 1000` flagged every release build. Raised to `1500` with a comment explaining the gzipped budget so future regressions still surface without blocking the build on already-known noise.

- **Stable keys on every `<AnimatePresence>` child — 12+ duplicate-key warnings gone**. Five conditional `<motion.div>` blocks in `src/components/Launcher.tsx` (the profile-intel onboarding pill, modes onboarding pill, Ollama pull-status pill, per-meeting three-dot menu, and refresh-calendar toast) were missing stable `key` props. React 18 StrictMode's intentional dev-mode double-invoke caused AnimatePresence to emit duplicate-keyed siblings and flood the renderer console with `Encountered two children with the same key, '%s'` (12+ times during boot, more under hot-reload). Same pattern fixed in `src/components/SettingsOverlay.tsx` (provider dropdown + settings modal) and `src/components/MeetingChatOverlay.tsx` (chat modal). Per-meeting menu keys are now `meeting-menu-${m.id}` since `m.id` is stable across renders. No React dev console errors on boot anymore, and the next diagnostic pass will surface *real* warnings instead of this known noise.

- **StrictMode-safe mount effects — no more double-fire IPC, double-incremented counters, or clobbered session models**. `src/components/Launcher.tsx` mount-only effect was bound to `seedDemo()` (which logged `[DatabaseManager] V3 demo meeting already exists, skipping seed.` twice on every dev boot) and to `localStorage.setItem('natively_launch_count_v2.7', …)` (which double-incremented the "What's New" pill counter on each hard refresh). Gated behind a module-scoped `mountedOnceRef` so StrictMode's mount→unmount→remount cycle is a no-op on the second pass while subscriptions stay fresh. `src/components/ModelSelectorWindow.tsx` mount effect was issuing `forceRestartOllama` IPC twice on every boot (since `getAvailableOllamaModels` returning `[]` followed the safe-reachability gate on both invocations) AND re-firing `loadModels()` on every renderer `focus` event (high-frequency when toggling launcher ↔ overlay). Replaced with a `cancelled`-flag async guard and dropped the `focus` listener — live updates still flow through the existing `onModelChanged` IPC subscription. `src/components/NativelyInterface.tsx` mount effect called `setModel(result.model)` twice, which clobbered the user's session-only model pick (set via `handleModelSelect`) back to the persisted default on every overlay mount. New `cancelled` flag short-circuits the Promise resolution when StrictMode unmounts mid-fetch. Net effect on the npm-start log: zero duplicate `seedDemo` lines, zero duplicate `force-restart-ollama` no-ops, and `[LLMHelper] Switched to Model` appears exactly once on overlay mount instead of three times.

- **`AutoUpdater` feed URL now reports the real provider instead of `Deprecated. Do not use it.`** (`electron/main.ts`). `electron-updater@6.x` deprecated `getFeedURL()` — when no URL was explicitly set via `setFeedURL()`, the method returns the literal string `"Deprecated. Do not use it."` instead of resolving from `package.json`. The diagnostic log was telling us nothing useful. Reads `build.publish` (or top-level `publish`) directly from `package.json`, handling both object and array shapes (electron-builder allows a publish array for multi-channel), and renders e.g. `feed=github:Natively-AI-assistant/natively-cluely-ai-assistant`. A mis-pointed feed URL is now immediately diagnosable from the log and from any user bug report.

### Improvements & Fixes

- **Permissions toaster: X now dismisses it, and a granted permission stops re-prompting** (2026-07-10). Two defects in the macOS onboarding permissions toaster, sharing one root cause. (1) **Re-prompt for an already-granted permission**: the `permissions:check` IPC handler (`electron/ipcHandlers.ts`) returned the raw `systemPreferences.getMediaAccessStatus('screen')` string, but on macOS that API misreports a genuinely-granted Screen Recording grant as `'denied'`/`'not-determined'` until the process is relaunched. The renderer mapped that to `macTCCBlocked = true` (`src/App.tsx`), and the onboarding stage catalog re-fired the toaster forever via its `reEligibility`/`skipWhen` predicates (`src/lib/onboarding/stageCatalog.ts`). The handler now falls back to a `desktopCapturer.getSources({ types: ['screen'] })` probe whenever the raw status is not `granted`/`restricted`: if screens are enumerable (`id` starts with `screen:`) the permission is effectively granted and it reports `'granted'`, clearing `macTCCBlocked`. The probe is raced against a 5 s deadline because `getSources` can block indefinitely on TCC — a timeout or thrown error keeps the raw not-granted status — mirroring the signal + timeout policy of `resolveMacScreenCaptureCapability` in `main.ts`. `'restricted'` (MDM/policy block) is deliberately left untouched so a genuine block still surfaces. (2) **X button did nothing**: the close handler was wired correctly (`PermissionsToaster.tsx` → `orch.markDismissed('permissions')`), but the orchestrator's `requestAnimationFrame` drain loop re-raised the toaster on the very next frame because `shouldShowToaster` stayed true — driven both by the false `macTCCBlocked` above and by the permissions dismiss handler only writing `permsShown` to localStorage, never to the live orchestrator user-state (unlike `trial_promo`). The dismiss handler now calls `orch.setUserState({ permsShown: true })` (`src/components/onboarding/OrchestratedToasterHost.tsx`) so `skipWhen` flips true in-session, and the orchestrator gained a non-persisted `dismissedThisSession` guard (`src/lib/onboarding/orchestrator.ts`): an explicit X holds for the rest of the session even if the permission is genuinely revoked mid-session, while a fresh launch still re-prompts. Tests: three new `permissions:check` cases in `electron/test/tcc-edge-cases.test.ts` (misread-`denied`-but-probe-succeeds → `granted`; genuinely-denied → stays `denied`; probe-hangs → timeout → stays `denied`) and a new class-level `src/lib/onboarding/__tests__/orchestratorClass.test.mjs` that loads the real `OnboardingOrchestrator` and asserts `markDismissed('permissions')` does not re-raise within a session even when `macTCCBlocked` is true, that a fresh instance does re-raise, and that dismissing permissions never wedges downstream stages. Electron + renderer typechecks clean; TCC 16/16, onboarding 56/56.

- **Close Settings on outside click + Escape, matching Modes/Profile**: `SettingsOverlay` now closes when you click the dimmed area around the card, mirroring the `e.target === e.currentTarget` backdrop pattern that Modes Manager and Profile Intelligence already used (App.tsx:774/807). Pressing **Escape** closes whichever of the three center overlays is open (top-most-wins order: Settings > Modes > Profile) via a shared listener in App.tsx, plus an internal listener inside `SettingsOverlay` and `ProfileIntelligenceSettings` for consistency. The opacity-slider preview is guarded both with a JS early-return and `pointer-events: none` on the backdrop so dragging the slider can never dismiss Settings mid-drag. (`2299895` — 3 files, +121/-9.)

- **STT API keys no longer silently lost when Windows DPAPI throws after `safeStorage.isEncryptionAvailable()` returns true** (`electron/services/CredentialsManager.ts`, `electron/services/__tests__/CredentialPersistenceBehavior.test.mjs`). A real production bug where Deepgram, Groq, OpenAI, ElevenLabs, and other STT keys appeared to save successfully but vanished after restarting the app on Windows machines where DPAPI threw under policy restrictions, roaming profiles, or sandboxing — `isEncryptionAvailable()` returned `true` yet `encryptString()` threw on the actual call. The single `try` block in the previous `saveCredentials` jumped to `catch` and returned `false` without ever attempting the app-managed AES-256-GCM fallback, so the key was in memory but never reached disk. `saveCredentials()` now wraps the keyring write in its own try-catch: on a keyring throw it logs a warning and falls through to the `credentialFallbackCrypto.ts` encrypted fallback write (machine-bound via `os.userInfo`/machine-GUID, never plaintext at rest), and a successful fallback save unlinks any stale `credentials.enc` so `loadCredentials()` does not find it on next startup and silently overwrite the just-saved keys with old keyring data.

    - **Load-time stale-keyring defense**: `loadCredentials()` now compares mtimes of `credentials.enc` and `credentials.fallback.enc`. When the fallback is newer than the keyring, the stale keyring is unlinked before read — belt-and-suspenders for the rare case where save-time cleanup failed (locked file, `EACCES`) and the stale keyring would otherwise shadow the fresh fallback on next launch. The mtime-check invariant is documented in a comment block at the load site; the bounded mis-fire scenario (cross-machine backup-restore where the fallback has a different salt) is recoverable because GCM auth fails on decrypt and the user re-enters one key.

    - **Privacy/security tightening on the error path**: keyring catches now whitelist `error.message` only — DPAPI exceptions on Windows can include user SIDs and profile paths, and the original `console.warn(..., keyringErr)` would have leaked those to any downstream log scraper. Log phrasing in the reusable `removeKeyringFile` / `removeFallbackFile` helpers was also tightened (no more "fallback is authoritative" assertion in a helper that could be called from anywhere).

    - **Tests**: 4 new regression tests in `CredentialPersistenceBehavior.test.mjs` — save falls through to fallback when `encryptString` throws (the actual bug scenario); keyring-throws save leaves no stale `credentials.enc`; load detects stale-keyring via mtime and unlinks before read; load does NOT discard a fresh keyring when fallback is older (legitimate round-trip regression guard). `makeEnv()` gained an `encryptShouldThrow` knob for the first two. Full credential + STT suite 59/59 pass; `npm run build:electron` clean. Closes #369.

- **Launcher "stuck at logo" OOM crash — `quiet_window` onboarding stage missing `onceEver` (2026-07-19)**: The gate-only `quiet_window` onboarding stage was the only gate-only stage without `onceEver: true`. `OnboardingOrchestrator.evaluateAndDispatch()`'s `do { … } while (progressMade && !activeToasterId)` drain loop auto-completes gate-only stages, but `shouldShowToaster()` only suppresses a completed stage once `onceEver` is set — so once `quiet_window` became eligible (≥3 turns after `trial_promo`, including the crash's own auto-reload replaying persisted state), it re-completed on every pass, `progressMade` stayed `true`, and the loop spun synchronously forever, each pass calling `persist()` + `notify()` and driving launcher renderer RSS from ~2 GB to ~9 GB in ~90 s before an `exitCode 5` OOM crash and auto-reload repeat. Fixed by adding `onceEver: true` to `QUIET_WINDOW_STAGE` (matching the other gate-only stages, `profile_intelligence` and `modes_manager`) and bounding `evaluateAndDispatch`'s drain loop to `queue.length + 2` passes as defense-in-depth, so a future mis-configured gate-only stage degrades to a logged warning instead of a hang. New regression invariant in `stageCatalog.test.mjs` asserts every gate-only stage sets `onceEver`, checked against both the production TypeScript catalog and its `.mjs` test mirror. Also registers the `contextOsMultiFamilyEvidenceEnabled` flag in `intelligenceFlags.ts`, which was read in `ipcHandlers.ts` but never landed in the flag registry, failing `typecheck:electron` and blocking `app:build`. (#383)

- **Packaged local fallback + optional Ollama contract (2026-07-07)**: New `ProviderStatusRegistry` + `ProviderKind` / `ProviderHealth` / `ProviderStatus` shared contract (`electron/services/ProviderStatusRegistry.ts`, `providerStatus.ts`) broadcasts `provider-status-changed` over IPC; the renderer can poll `getProviderStatuses()` and subscribe to `onProviderStatusChanged`. New `LocalFallbackAssets` (`electron/services/LocalFallbackAssets.ts`) centralizes model path resolution (env / `process.resourcesPath/models` / `getAppPath()/resources/models` / dev-repo candidates) and a `Required Local Asset` list used by both the runtime preflight and the build-time verifier. New `LocalFallbackPreflight` (`electron/services/LocalFallbackPreflight.ts`) runs non-blocking ~1.5 s after window create, probes Transformers.js / `onnxruntime-common` / `onnxruntime-node` imports, the twelve required bundled model files (MiniLM + MobileBERT + BGE reranker q8), the Rust native audio module, `better-sqlite3`, `sharp` (arm64+x64), `sqlite-vec` (arm64+x64), and the optional Ollama probe; publishes `local-embedding` / `intent-classifier` / `local-reranker` / `native-audio` provider statuses; never throws. New `workerStatus.ts` provides a structured `LocalWorkerStatus` discriminated union and `classifyWorkerFailure` (module-missing / native-addon-missing / model-missing / memory-pressure / init-timeout / unknown); each ONNX worker emits a `status` message before any `ready`/`error` payload and the host latches `nonRecoverableLoadError` for non-recoverable failures so subsequent calls fail fast instead of retrying on every request. New bundled model: `Xenova/bge-reranker-base` (q8) shipped in `resources/models/` so smart-retrieval Phase 1 works offline on a fresh install (replaces the previous lazy-download path; the reranker download provider still acts as a no-op fallback for older installs). `OllamaManager` gating rewritten: `skipStartup()` / `ensureRunning({ reason })` / `probe()` with single-flighted `ensuringPromise`, ENOENT classified as `missing_optional_dependency` and downgraded to `console.warn` (was `[ERROR]`), and the `child.on('close', ...)` handler publishes `unavailable` with a 60 s backoff for app-managed spawns. `LLMHelper.forceRestartOllama` short-circuits to `false` when `!this.useOllama`, and the IPC handlers (`force-restart-ollama`, `restart-ollama`, `ensure-ollama-running`) gate on `llmHelper.isUsingOllama()` so a stray renderer mount cannot spawn a daemon the user never asked for. `package.json#build.asarUnpack` now explicitly names `better-sqlite3`, `keytar`, `sqlite-vec` (+ platform variants), `sharp`, `@img/sharp*`, `@napi-rs/*`, and the reranker download worker. New `scripts/verify-packaged-local-assets.mjs` (source + packaged mode), `scripts/smoke-packaged-local-fallback.mjs` (clean-machine launch), `docs/engineering/PACKAGING_GUARANTEES.md` (the single source of truth for the contract). 24 new tests across `OllamaManagerGating2026_07_07`, `LocalFallbackPreflight2026_07_07`, `WorkerStatusContract2026_07_07`, `IntentWorkerMidLoadLatch2026_07_07`, `NewUserPcHardening2026_07_07`, `AdversarialNewInstall2026_07_07`; all pass. (24 files, +1540/-178.)

### Fresh-profile install reliability (2026-07-08) — "works 10 min, then crashes, never opens"

Production failures specifically on a brand-new macOS profile (clean userData, no Ollama, no API keys) where the .dmg was installed, worked briefly, and then refused to launch. Dev never reproduced it; the prior five-boot audit surfaced three production-specific gaps. The packaged build is now production-safe on a clean install.

- **WAL checkpoint on shutdown is no longer missing** (`electron/db/DatabaseManager.ts`, `electron/main.ts`). The `DatabaseManager` singleton held a `better-sqlite3` connection in `journal_mode = WAL` and **never called `db.close()` or `PRAGMA wal_checkpoint(TRUNCATE)` in `before-quit`**. A force-quit (e.g. user ⌘Q during a meeting, macOS sending SIGKILL after a hang, or `kill -9` from the auto-update flow) left the `-wal` file mid-transaction. The next launch's `new Database(dbPath)` either hung on a kernel lock the OS believed was held by the dead process, or read partial data, failed a migration, and degraded to `db: null` silently — exactly the "never opens again" symptom. Two new public methods on `DatabaseManager`: `checkpoint()` (runs `wal_checkpoint(TRUNCATE)` synchronously, no-op if `db` is null) and `close()` (idempotent; checkpoint + close + clear the cached handle). `before-quit` now calls `checkpoint()` immediately after `setQuitting(true)` as the early safety net, and again with `close()` near the end as the durable flush. Test: `electron/db/__tests__/WalCheckpointShutdown2026_07_08.test.mjs`.

- **Preflight timer cannot keep the process alive past quit** (`electron/main.ts`). The recently-added `LocalFallbackPreflight` runs in a `setTimeout(..., NATIVELY_LOCAL_PREFLIGHT_DELAY_MS || '1500')` that previously could fire during `before-quit` and (a) read from `process.resourcesPath` / `app.getPath` which throw during teardown, or (b) keep the event loop alive after quit. Added an `appState.isQuitting()` short-circuit at the top of the timer callback (the preflight is meaningless during shutdown anyway) and `preflightTimer.unref()` so the timer does not keep the main process alive past `before-quit`. The `try`/`catch` around `require` and the `.catch()` on the Promise were already correct.

- **Release-gate quarantine check** (`.github/workflows/release-macos.yml`). A signed + notarized binary can still carry `com.apple.quarantine` if the build pipeline ran without re-signing; a fresh-macOS-profile first-launch then shows "Natively.app is damaged and can't be opened", and a force-quit mid-session can re-apply the flag. The signature/notarization step now also runs `xattr -l "$APP" 2>/dev/null | grep -q 'com.apple.quarantine'` and **fails the build** with an `::error::` annotation if either the `.app` bundle or the `.dmg` carry the flag. The `spctl -a` and `xcrun stapler validate` steps were already gated; this is the missing piece that catches a build pipeline regression.

- **Prompt caching for Claude Opus 4.8**: `getClaudeCacheMinChars` now matches the whole `claude-opus-4-` family instead of enumerating point releases, so `claude-opus-4-8` uses the correct 4,096-token (16,384-char) cache minimum. It previously fell through to the generic 1,024-token floor, which silently disabled prompt caching for prompts between those two sizes.

- **Custom Provider (OpenRouter + any cURL gateway) reachable on the typed-chat and voice-Answer paths**: Fixed a regression where the live typed-chat and voice "Answer" cascade silently bypassed the user's configured Custom Provider. The chain now consults `configuredCustomProviders` (preserved across model selections in `setModel`) as a last-resort rung before the "No AI provider configured" throw, and also adds it as a fallback rung in the Natively TTFT race so it can win under the 2.5 s first-token budget. Previously, selecting any non-custom model (e.g. Gemini) caused `setModel` to null out `this.customProvider`, leaving a paid OpenRouter key unused even when every other cloud key was exhausted — the chain only consulted `streamChatWithGemini`'s offline-RAG path, which is never reached from the user's typed-chat or voice path. Both rungs are gated on `!isLocalOnlyMode` and `!(isMultimodal && imagePaths)` so local-only mode and image-bearing requests are unchanged.

- **DeepSeek 402 Insufficient Balance no longer retries 4–5× per chat**: `streamWithDeepseek` now catches permanent key/billing errors via the existing `isPermanentKeyError` classifier and flips a per-session `deepseekPermanentlyDead` breaker so the chain stops re-attempting the dead endpoint across rotations. The flag resets on either branch of `setDeepseekApiKey` (empty wipe + new key). A one-shot `deepseekSkipWarned` flag suppresses the "permanently disabled" log line so it doesn't spam every chat after the trip.

- **Tests**: Added `electron/services/__tests__/CustomProviderFallback2026_07_05.test.mjs` with 10 regression tests covering the new fallback chain (`setModel` preservation, picker logic for cloud/custom/empty-curlCommand/no-config cases, DeepSeek 402 breaker, both `setDeepseekApiKey` reset branches, and the `isLocalOnlyMode` gate).

### Bug Fixes (2026-07-06 dev-loop hardening)

Five real bugs the user hit in one working session (live logs from `~/Library/Application Support/natively/logs`), plus a final pre-flight fix uncovered when verifying the dev-loop closed cleanly. All fixes carry regression tests; typecheck + the touched test suites are green. Net: every "not working / not indexing / responses failing" symptom from the original 2026-07-05 report is now closed end-to-end.

#### Critical

- **`processResponse` substring filter was throwing on real answers** (`electron/LLMHelper.ts:1202`). `processResponse` matched `I'm not sure` / `It depends` / `I can't answer` / `I don't know` as **substrings**, so any honest, useful answer merely *containing* one of those phrases (e.g. `"I don't know his exact title, but he's on the platform team"`) was thrown away — silently killing every `tryGenerateResponse` and `generateSummary` fallback chain, surfacing the "Filtered fallback response" error and producing 76-character canned replies. Tightened to an exact match on the entire trimmed/punctuation-stripped response via a new module-scope `isCannedFallbackPhrase()` helper. `SessionTracker.addAssistantMessage` (the same shape of bug, `electron/SessionTracker.ts:276`) got the identical exact-match fix using a local copy of the helper to avoid a cross-module import for one function. Without both fixes, every "honest partial answer" and every "session memory recall" was being silently lost. New regression: `electron/llm/__tests__/CannedFallbackPhraseFilter2026_07_05.test.mjs` (6/6 passing).

- **`@huggingface/transformers` not in `asarUnpack`, breaking IntentClassifier at runtime** (`package.json`). The four ONNX-worker `.js` files (`whisperWorker.js`, `intentClassifierWorker.js`, `localEmbeddingWorker.js`, `localRerankerWorker.js`) are already asar-unpacked, but `node_modules/@huggingface/transformers` itself wasn't — so a dynamic `import()` from an unpacked file couldn't reach back into the packed `node_modules`, producing the user's intermittent `[IntentClassifier] Failed to load zero-shot worker model: Cannot find package '@huggingface/transformers'` error. The naive "add to esbuild externals" fix is a no-op because the import is hidden inside `new Function('return import("@huggingface/transformers")')` specifically to dodge esbuild's static analysis (see `electron/audio/whisper/whisperWorker.ts:11-15` for the rationale). The correct fix is to unpack the package's `node_modules` directory alongside the worker scripts. Added `"**/node_modules/@huggingface/transformers/**"` to `package.json` asarUnpack. New regression assertion: `electron/rag/__tests__/OnnxWorkerIsolationHardening2026_07_05.test.mjs:286-298` (14/14 suite passing).

- **`set-gemini-api-key` / `set-openai-api-key` never told the embedder, so reference files stayed `lexical_only` until app restart** (`electron/ipcHandlers.ts:3580, 3644`). Both handlers updated the LLMHelper for chat but never called `ragManager.initializeEmbeddings(...)` after the key changed — only `ProcessingHelper.loadStoredCredentials` (boot) and `AppState.bootstrapOllamaEmbeddings` (Ollama-pull completion) ever did. A key entered live via the Settings UI never reached the embedder, so ModeHybridRetriever kept logging `[ModeHybridRetriever] Embedding provider unavailable, using lexical fallback` for the rest of the session. Mirrors the existing `AppState.bootstrapOllamaEmbeddings` pattern at `electron/main.ts:1176-1182`: after saving the key, also call `ragManager.initializeEmbeddings({...})` and `appState.scheduleModeReferenceIndexRetry()`, gated on `keyChanged` to avoid redundant work on re-saves. New regression: `electron/services/__tests__/ApiKeySetterEmbeddingRetry2026_07_05.test.mjs` (3/3 passing, plus explicit "Groq is not an embedding provider" test so reviewers don't add a needless re-init there).

#### High

- **`ModeContextRetriever.ensureHybridRetriever` was constructing a doomed retriever on a cold-start race** (`electron/services/ModeContextRetriever.ts:1513`). Whenever a query raced ahead of `AppState.initializeRAGManager()` (or that init threw), the previous code path constructed a brand-new `new EmbeddingPipeline(db, vectorStore)` with `provider === null` and cached it as `_hybridRetriever`. Nothing in the cached retriever was ever initialized, so `ModeHybridRetriever.isEmbeddingAvailable()` returned `false` forever for that one instance — `setSharedEmbeddingPipeline()`'s cache-invalidation only helps if it is ever called at all; if `RAGManager` init failed it never is. Fix: return `null` (and touch no DB) whenever `_sharedEmbeddingPipeline` is null, letting callers take their existing lexical-fallback path and try again cheaply on the next call. The `setSharedEmbeddingPipeline()` setter's null-out of `_hybridRetriever` is preserved as the "RAGManager did init, real pipeline is available" case. New regression: `electron/services/__tests__/ModeContextRetrieverPipelineRace2026_07_05.test.mjs` (4/4 passing).

- **`EmbeddingPipeline.isReady()` returned `true` during the local provider's cold-load window** (`electron/rag/EmbeddingPipeline.ts:159`). `LocalEmbeddingProvider` is assigned to `this.provider` the instant `_doInitialize()` resolves it (the constructor is cheap — no worker spawn, no ONNX load), but the actual model load happens lazily inside `ensureLoaded()` and can take up to 60 s cold. `isReady()` previously only checked `provider !== null`, so it reported `true` during that whole cold-start window. `ModeHybridRetriever.isEmbeddingAvailable()` gates on this synchronously inside a live per-query retrieval budget — during the cold window it took the hybrid branch and then stalled up to 60 s on `getEmbeddingForQuery()`. Fix: added an optional synchronous `isLoaded?(): boolean` to `IEmbeddingProvider` (only `LocalEmbeddingProvider` implements it, returning its real `loaded` field). `EmbeddingPipeline.isReady()` now reads `provider.isLoaded?.() ?? true` — cloud HTTP providers (Gemini/OpenAI/Ollama) have no warm-up state, so the `?? true` default preserves their existing behavior exactly. New regression: `electron/rag/__tests__/EmbeddingPipelineIsReadyColdStart2026_07_05.test.mjs` (3/3 passing — covers cold→warm→cold-again transition AND the no-regression cloud-provider case).

#### Dev-loop fix

- **`npm start` (→ `app:dev` → `electron:dev`) couldn't find `dist-electron/electron/main.js`** (`package.json`). The `build` script ran `clean && tsc && vite build` — the renderer build only — so after `clean` wiped `dist-electron/` nothing ever re-created it. `electron:dev` called `npm run build && electron .`, found nothing under `dist-electron/electron/`, and exited with the user's `"Cannot find module .../dist-electron/electron/main.js"` error. Fix: `electron:dev` is now `npm run build && npm run build:electron && cross-env NODE_ENV=development electron .` — `build:electron` runs AFTER `build`'s `clean` step (otherwise `clean` would wipe the just-built electron bundle). Matches the `electron:build` pattern already in use.

- **Dev Electron.app shows 3 Dock icons on `npm start`** (`scripts/patch-electron-plist.js` + `package.json:14` postinstall). Three icons appear because (1) the stock dev `node_modules/electron/dist/Electron.app/Contents/Info.plist` has no `LSUIElement=1` (macOS paints a generic "Electron" tile at process-spawn, before any JS runs), (2) `main.ts:5957-5958 applyInitialDisguise()` triggers a LaunchServices re-register that paints a "Natively" tile, (3) `main.ts:6098-6100 setActivationPolicy('regular')` after `createWindow()` promotes a third visible tile. The in-code fix (`accessory` clamp before rename, `regular` promotion after `createWindow()`, both in `e5edd87`) is correct but cannot prevent the OS from painting the spawn-time tile. The `patch-electron-plist.js` postinstall patch that injects `LSUIElement=1` was never run on this machine. The fix: run `node scripts/patch-electron-plist.js` once, which writes `LSUIElement=1` into the dev `Info.plist`. With that in place, dev launches show exactly one "Natively" tile (matching the prod signed-build behavior). If LaunchServices has cached a stale identity, the canonical macOS follow-up is `lsregister -f -R .../Electron.app`.

#### Out of scope after investigation (deliberately NOT changed)

- **`WhatToAnswerLLM` reference-files "ScopeFallback" / "Ollama unavailable, omitting from context"` was a deliberate privacy safeguard, not a bug.** Cross-verified against `electron/llm/ProviderRouter.ts:5-6` (type), `src/components/settings/AIProvidersSettings.tsx:1665-1704` (UI — "Cloud provider data scopes — fail-closed cloud share controls"), and the same exact pattern repeated verbatim in `MeetingPersistence.ts:265` for `post_call_summary`. A reference-file payload reaches the cloud embedding provider whenever a cloud embedder is active; routing around the Ollama-availability check when a cloud embedder is reachable would silently violate a user's explicit "don't send my reference files to the cloud" opt-out. Documented in this changelog as out-of-scope after the original "fix" was reverted, so future readers don't re-propose the same misdiagnosis.

### Seminar-mode (document-grounded) RAG hardening (2026-07-06)

Architecture-discovery pass followed by the top-5 fixes on the `hardening/v2.7.0` branch, addressing the recurring failure mode where seminar/custom-mode questions (e.g. "What are the two research questions?", "What GPU was used for training?", "What is a Vision-Language-Action model?", "What was the total cost of building the teleoperation system?") answered from the abstract / methodology / teleoperation section instead of the dedicated answer section. Root cause: the doc-grounded `lecture_answer` path was chunk-only with no OKF-card augmentation on the WTA path, no entity-anchor on the lexical rescue, no question-shape routing to `definitional_answer` / `list_answer` / `exact_numeric_answer` / `document_absent_fact_refusal`, and several production flag defaults at OFF (OKF, cross-encoder rerank, graph expansion, confidence gate). Five reports produced under `docs/` (`AI_ARCHITECTURE_MAP.md`, `SEMINAR_MODE_REQUEST_FLOW.md`, `RETRIEVAL_SYSTEMS_COMPARISON.md`, `FAILURE_ANALYSIS_BEFORE_FIX.md`, `FIX_PLAN_AFTER_ARCHITECTURE_REVIEW.md`); the 5 flag flips and 4 of the 5 plan fixes are now in code. Typecheck clean (no new errors vs HEAD). Functional test of `classifyDocumentQuestionShape` on the 6 benchmark questions confirms the expected AnswerType for each (Q1/Q3/Q4 → `list_answer`; Q2 → `definitional_answer`; Q5 → `exact_numeric_answer`; Q6 → `document_absent_fact_refusal`).

#### Production flag flips — always ON

Five `electron/intelligence/intelligenceFlags.ts` defaults flipped from `false` / `isInternalDevTestContext()` to `true` per user directive. SettingsManager overrides and `NATIVELY_*` env overrides still take precedence — these only change the default when neither is set. (5 files + 2 collateral, +20/-13.)

- `ragConfidenceGate` (`electron/intelligence/intelligenceFlags.ts:208`). Default OFF → ON. Emits the `confidence` field on every `ModeRetrievedContext` so downstream consumers (local rerank escalation, debug IPC) have a real signal.
- `ragLocalRerank` (`:211`). Default OFF → ON. bge-reranker-base cross-encoder re-orders the top-30 candidates on manual/follow-up queries whose confidence gate trips. Prewarmed at mode activation so cold-load cost doesn't gate TTFT.
- `ragSpeculativeRerank` (`:217`). Default OFF → ON. Extends the same rerank escalation to the LIVE WTA path inside the existing `raceWithBudget(1500ms)` envelope. Falls through to lexical on overrun.
- `okfHybridRetrieval` (`:224`). Default `isInternalDevTestContext()` (OFF in production) → ON. OKF Knowledge Cards augment retrieval; **synthesis-question types (`research_questions`, `objectives`, `main_topic`, `summary`, `problem_statement`, `conclusion`) return ALL cards in document order** — the dominant recovery lever for Q1 and Q3.
- `okfGraphExpansion` (`:227`). Default OFF → ON. Entity/relation BFS over OKF packs (depth ≤2) appends graph hints after cards. Provides related-concept disambiguation for definitional questions (Q2).

Collateral flips (same `isInternalDevTestContext()` pattern, flipped for consistency): `okfKnowledgePacks` (`:221`), `okfMarkdownExport` (`:222`).

Side effect: `docGroundedFalseRefusalRepair` is no longer inert. That flag (already default ON) was previously gated on `okfHybridRetrieval` for the `hasEntityEvidence` derivation that powers the false-refusal gate. With OKF ON, the false-refusal repair can now fire when the model says "I could not find that" despite strong retrieved evidence.

Not flipped: `ragRrfFusion` (no live consumer wired), all profile-side flags (`okfProfilePacks` / `okfProfileHybridRetrieval` / etc.), `hindsightMemory` / `hindsightLiveRecall`, `promptAssemblerV2` (shadow only), Profile Intelligence / Profile Graph wiring (gated by code, not flags).

#### Fix 1b — WTA path consumes OKF cards (`electron/services/ModesManager.ts`, `electron/llm/WhatToAnswerLLM.ts`)

Added `ModesManager.buildOkfAugmentedContextBlock(modeContextBlock, query, pinnedModeId?)` (~60 LOC) — mirrors the manual-path OKF block at `LLMHelper.ts:4640-4704`. Calls `queryOkfCards` per file (with `QuestionClassifier.classifyQuestion`), sorts scored cards across files, takes top-6, formats via `formatCardsForPrompt`, optionally appends graph hints via `GraphRetriever.expandGraph`, then prepends ahead of raw chunks via `buildOkfEvidenceBlock`. Returns `modeContextBlock` unchanged when the flag is off, when there are no reference files, or when no pack has cards yet (additive, never destructive). Threaded through the `ModesManagerType` type in `WhatToAnswerLLM.ts` and called at line ~333 right after the chunk retrieval. Guarded by `forceDocumentGrounding` and `typeof modesManager.buildOkfAugmentedContextBlock === 'function'` (backward compatible with older module shapes). Closes the synthesis-question gap on the WTA path; Q1, Q3, Q4 benefit on the manual path AND the WTA path.

#### Fix 2 — Identity-block suppression on entity queries (already in place, verified)

The fix-plan called for suppressing `<document_identity>` on entity-specific queries. Verified that both retrievers already gate identity on `isBroadDocumentQuery`: `electron/services/ModeContextRetriever.ts:849-850` and `electron/services/modes/ModeHybridRetriever.ts:1105`. The `classifyDocumentQuestionShape` heuristic in `electron/llm/documentGroundedPrompt.ts:320-332` already returns `broad_overview` only for true broad questions ("what is this document about", "summarize", "overview", "main topic", "high-level", "gist"). All 6 benchmark questions have question shapes other than `broad_overview`, so identity is correctly suppressed. No code change needed.

#### Fix 3 — Entity-anchor guard on the lexical synonym rescue (`electron/services/ModeContextRetriever.ts:1189-1227`)

The synonym rescue admitted any chunk containing a generic section word ("abstract", "methodology", "phase", "stage"), which let the abstract chunk beat the precise answer chunk whenever the answer chunk happened to not contain the synonym. Added an entity-anchor gate: when the query has entity terms (extracted via the existing `extractHighSignalEntityTerms`), a synonym-rescued chunk must ALSO contain at least one entity term (lowercased, pure-numbers filtered out). When entity-anchor is active, the synonym-hint weight drops from 0.40 → 0.30 so the base score + entity match dominates. Falls through to the original behaviour for entity-less queries (broad/vague questions) so the existing rescue is preserved. The abstract chunk no longer wins over the precise answer chunk on Q2 ("What is a Vision-Language-Action model?"), Q4 ("What objects were used in the robotic tasks?"), and Q5 ("What GPU was used for training?").

#### Fix 4 — Question-shape classifier surgical fix (`electron/llm/documentGroundedPrompt.ts:320-345`)

The AnswerTypes `definitional_answer`, `list_answer`, `exact_numeric_answer`, `document_absent_fact_refusal`, and `document_followup_answer` already existed (AnswerPlanner.ts:29-33) and were already wired through `requiredLayersFor` (AnswerPlanner.ts:1513-1519), `formatAnswerPlanForPrompt` (AnswerPlanner.ts:1458-1467), and the doc-grounded `planAnswer` dispatch (AnswerPlanner.ts:2264-2273). The templates `DOCUMENT_DEFINITION_TEMPLATE`, `DOCUMENT_LIST_TEMPLATE`, `DOCUMENT_NUMERIC_TEMPLATE`, `DOCUMENT_ABSENT_FACT_TEMPLATE`, and `DOCUMENT_FOLLOWUP_TEMPLATE` already existed (AnswerPlanner.ts:333-337). `planAnswer` already called `classifyDocumentQuestionShape` and routed to the new types when `documentGroundedCustomModeActive`.

The only real defect was in `classifyDocumentQuestionShape`: the definitional regex had an over-aggressive negative lookahead that excluded "model", which mis-routed "What is a Vision-Language-Action model?" to `lecture_answer` instead of `definitional_answer`. Replaced the broken regex with a clean 3-flag check: `looksDefinitional && !looksLikeList && !looksLikeSpec`, where:
- `looksDefinitional` matches `^define|definition of|what does .+ mean|what is (?:a|an|the)? ...|what are (?:a|the)? ...$` (allows hyphens in the noun so "Vision-Language-Action" routes correctly; no `\b` at the end because `-` isn't a word char)
- `looksLikeList` matches explicit number words (`two|three|four|...|\d+`) or list markers (`list|which|state rq|all the`)
- `looksLikeSpec` matches numeric/size/value probes (`how many`, `what gpu|memory|rate|size`, `used for training|inference`, etc.)

Functional test on the 6 benchmark questions after the fix: Q1/Q3/Q4 → `list_answer`; Q2 → `definitional_answer` (was `lecture_answer`); Q5 → `exact_numeric_answer`; Q6 → `document_absent_fact_refusal`. Q2 now routes through `DOCUMENT_DEFINITION_TEMPLATE` and `requiredLayersFor` keeps `reference_files` required.

#### Source-isolation and WTA close-out (2026-07-06)

Follow-up commit `27ab03a` closes the high-risk gaps from the seminar-mode architecture review and hardens all document-grounded custom modes, not just the original seminar fixture.

- **Document-grounded WTA now validates and repairs answers instead of trusting the first generation.** `IntelligenceEngine` calls the document-grounded validator on WTA answers, attempts a bounded repair when the answer is incomplete, rejects repairs that invent numeric values not present in the evidence block, and fails closed with a safe refusal when the repair is still untrusted. This directly closes the prior gap where WTA could still confabulate on absent facts or partial numeric/list answers even though the manual path was better guarded. Regression coverage: `electron/llm/__tests__/DocGroundedCompleteness2026_07_05.test.mjs`.

- **WTA retrieves by the planned/latest question, not by the whole transcript blob.** `WhatToAnswerLLM` now uses `answerPlan.question.trim() || cleanedTranscript` as the retrieval query. This prevents stale transcript context (profile projects, earlier answers, unrelated chat history) from pulling the retriever toward the wrong source when the active mode is a document-grounded custom mode.

- **Forced document-grounded retrieval is hybrid-first again.** `ModesManager.buildRetrievedActiveModeContextBlockHybrid` no longer short-circuits `forceDocumentGrounding` to the lexical-only path. It tries `ModeHybridRetriever.retrieve(...)` first and falls back to lexical only when hybrid reports `usedFallback` or throws. `ModeHybridRetriever.retrieve` now accepts `forceDocumentGrounding`, builds the document identity block itself, and keeps the identity block gated to broad overview questions only so fact/list/definition questions rank precise chunks above abstract metadata. Regression coverage: `electron/services/__tests__/HybridDocumentGroundingPath.test.mjs`.

- **Custom-mode source isolation is centralized and enforced.** New `customModeExecutionContract` logic defines which context layers each custom/document-grounded mode is allowed to use, suppressing profile/JD/resume/company/persona/custom-notes/coding-template leakage unless the active mode explicitly permits that source. This is the guard that prevents TalentScope/project/coding scaffold drift from leaking into seminar/thesis answers. Regression coverage: `electron/llm/__tests__/CustomModeSourceIsolation2026_07_06.test.mjs` and related WTA/source-isolation tests.

- **Seminar fixture now tests realistic document-grounded behavior end-to-end.** `SeminarPresentationAssistant.test.mjs` covers 17 uploaded-thesis facts (main topic, OpenVLA/OpenVLA-OFT, AutoGen, Mercury X1 DOF/sensors, ROS#/Unity/Meta Quest 3/cameras, LoRA, Success Rate/MSE, project phases, semantic/prompt-complexity/self-awareness benchmarks), stale-profile drift isolation, deletion cleanup, binary-like noise, and prompt-injection wrapping. The focused suite is green: `npm run build:electron` plus `ELECTRON_RUN_AS_NODE=1 electron --test ...` reported **46/46 passing** for the document-grounding close-out set.

- **Local ONNX/reranker worker hardening landed with the same pass.** Local embedding/rerank workers now isolate ONNX/transformers loading behind worker entrypoints, add thread/config hardening, and move bge-reranker assets to the download path instead of vendoring the huge tokenizer payload in the repo. This keeps the always-on rerank flags from turning first-use model loading into a live-answer stall.

#### Remaining gaps (deferred)

- **WTA-path OKF augmentation still depends on OKF packs being already generated.** The `KnowledgeManager.generateForFile` path is async + single-flight; on the first WTA turn after upload, the pack may not be ready and augmentation can fall through to chunk-only. Warm generation at upload/index completion remains the mitigation.
- **First-token latency needs live smoke coverage under a cold local model cache.** The deterministic worker/reranker tests cover the code paths, but a packaged-app smoke should still verify that a completely cold bge/ONNX cache degrades to lexical within the WTA budget instead of blocking the live answer.

### Code Review Fixes (2026-07-06)

Hardening pass from a launch-log code review on the `hardening/v2.7.0` branch. Eight items: two CRITICAL, two HIGH, two MEDIUM, two LOW.

#### Critical

- **Native module rebuild for Apple Silicon (better-sqlite3, keytar)**: Resolved `ERR_DLOPEN_FAILED` from an x86_64 `.node` binary on arm64 hardware (Rosetta-drift during a prior install). Rebuilt both modules from source against the real hardware arch via `scripts/rebuild-native-electron.js`. Verified arm64 via `file` + `lipo -info`. Smoke load test + `ReferenceFilePageCountPersistence.test.mjs` (5/5) green under `ELECTRON_RUN_AS_NODE`. Required version bump `better-sqlite3` 12.6.2 → 12.11.1 to compile against the current Electron V8 headers.
- **PhoneMirror LAN-bind confirmation dialog + bind-address UI**: Closing the plaintext-HTTP-on-LAN attack surface on `0.0.0.0:4123`. The first `phone-mirror:set-lan` flip to ON per session now triggers a native `dialog.showMessageBoxSync` ("Allow LAN access? This will bind Natively to 0.0.0.0:4123 so any device on this Wi-Fi network can connect with the pairing token. Continue?" — Cancel is the default button). On Cancel the toggle stays off and the UI does not flip optimistically. Phone token is regenerated on every `exposeOnLan` transition (already in place; now documented). Settings now surfaces the live bind address in the Enable row — `On — port 4123 · bound to 0.0.0.0 (LAN) · 0 phones connected` vs `bound to 127.0.0.1 (loopback only)`.

#### High

- **Vite dynamic-import warnings resolved**: Two modules were both statically AND dynamically imported, defeating code-splitting. Dropped the dead dynamic import of `analytics.service` in `ConnectCalendarButton.tsx` (use the static import — calendar button cannot render before the app shell). Dropped the dead dynamic import of `orchestrator` in `App.tsx` (already statically imported by both `App.tsx` itself and `OrchestratedToasterHost.tsx`). Vite build is now clean of dynamic-import warnings for these two modules.
- **Renderer bundle vendor split**: Added `build.rollupOptions.output.manualChunks` to `vite.config.mts`, partitioning deps into seven vendor buckets (`react-vendor`, `animation-vendor`, `icon-vendor`, `radix-vendor`, `markdown-vendor`, `media-vendor`, `data-vendor`). Renderer main entry dropped from **2.38 MB raw / 662 kB gzip** to **1.32 MB raw / 328 kB gzip**. Largest single chunk is now `markdown-vendor` at 628 kB (dominated by `react-syntax-highlighter` — orthogonal follow-up).

#### Medium

- **`ModelVersionManager` tier label split**: Operator-facing summary was collapsing T2 and T3 into a single slot (`T1=… | T2/T3=…`), which silently drops `tier3` from telemetry if a third tier is populated. Reformatted both the Vision and Text summaries to `T1=… | T2=… | T3=…`.
- **Whisper Apple Silicon dtype default**: Default per-module dtype on Apple Silicon flipped from uniform `fp32` to `WHISPER_SAFE_DTYPE` (fp32 encoder + q8 decoders) — ~4× size and latency win on CoreML-backed inference with negligible WER impact. New `whisperAppleSiliconDtype` setting (`fp32` / `q8` / `q4` / `int8` / `mixed`) lets users opt back to fp32 if a particular model's quantized variant regresses on their hardware.

#### Low / Verified

- **`HindsightManager` round-4 `isAppManaged` fix verified intact**: The debounced-Settings-save clobbering bug (orphan server tree, held port 8888) stays fixed. Guards at line 573 (`if (!isAppManaged) broadcastStatus('ready')`) and line 935 (`stopSync` bail-out) are present and correct.

### Skills Delete Subsystem (2026-07-06)

The skill-delete feature in commit `76d531b` was reviewed by the `code-reviewer` agent and the user's `/humanize-ai-text is deletable` report. Two real findings, plus a documented defense-in-depth path.

#### High

- **Builtin classification now checks the parsed id, not just the folder name** (`bbed668`): `SkillsManager.loadUserSkills()` was classifying a skill as `'builtin'` only via `BUILTIN_SKILL_IDS.has(entry.name)` — the on-disk folder name. The seeded `humanize-text` folder has `name: humanize-ai-text` in its SKILL.md frontmatter (the slug is what the user sees as the `/skill id`), so the parsed `skill.id` and the folder name diverge. The original logic happened to work for today's install but was fragile to any folder rename (a maintainer adding a version suffix, a user's manual edit via the "open skills folder" escape hatch, a migration) — the rename would silently re-classify the builtin as `'userData'` and make it deletable. Fix: `BUILTIN_SKILL_IDS` now includes **both** `'humanize-text'` (folder) and `'humanize-ai-text'` (parsed id); classification accepts a match against either key. New regression test renames the seeded folder to a non-builtin name and asserts the parsed-id fallback still classifies it correctly AND that `deleteSkill('humanize-ai-text')` is STILL refused. Locks the contract — a future contributor who "simplifies" the check back to folder-only will fail the test on the spot. The SkillsManager comment block now also documents the requirement to keep `SkillsManager.BUILTIN_SKILL_IDS` in sync with `SkillValidator.DEFAULT_BUILTIN_SKILL_IDS` whenever a new builtin ships (the upload pipeline uses the validator's set for collision detection; the manager's set for source classification — adding a builtin requires updating both).

- **TOCTOU window in `deleteSkill` closed via `fs.realpathSync`** (part of `76d531b`): The first version of `deleteSkill` resolved the path to delete via `path.dirname(skill.filePath)` and used `path.resolve()` for the containment check before `fs.rmSync(realTargetDir, {recursive:true,force:true})`. This was vulnerable to a symlink-swap between `loadSkills()` and the delete: an attacker with write access to the skills dir could replace the skill folder with a symlink pointing elsewhere, and `rmSync`'s `force: true` would happily follow the symlink and wipe an arbitrary directory outside `skillsDir`. Fix: derive the target from `path.join(this.skillsDir, folderName)` (independent of any prior stat), then `fs.realpathSync` both the target and `skillsDir` at delete-time and verify the resolved target still starts with the resolved `skillsDir`. Error messages are sanitized ("Could not delete skill.") — the resolved realpath is NEVER leaked to the renderer (would expose internal paths). New regression test plants a `victim` dir outside `skillsDir`, swaps the skill folder for a symlink to the victim, and asserts the victim file survives intact + the error message doesn't leak path information.

#### Verified / Documented Only

- **Defense-in-depth gate at `/skill-name` invocation site** (part of `76d531b`): Verified that `NativelyInterface.tsx:3838`'s `onGeminiStreamError` handler already calls `flushToken()` + `setIsProcessing(false)` + clears `chatStreamIdRef` (and `inputValue` is cleared on submit at line 4176 BEFORE the IPC call), so the disabled-skill error path leaves no stale chat-panel state. No fix needed; documented for the next reviewer.

#### UX Polish

- **Hover-reveal animation matches the meeting-notes idiom** (`084252d`): The Trash2 button wrapper originally used a plain `opacity-0 group-hover:opacity-100 transition-opacity` fade — functional but inconsistent with the rest of the app's settings surfaces, where the meeting-notes action bar at `MeetingDetails.tsx:696` establishes the canonical hover-reveal contract (subtle `translate-y-1` slide-up + 160 ms `ease-out`, gated on `[@media(hover:hover)]` for mouse-capable devices, `[@media(hover:none)]:opacity-100` always-visible fallback for touch hardware, plus `group-focus-within` so keyboard users can tab to the button and see it appear). Matching the same idiom means every settings panel that exposes a hover action reveals the affordance with the same timing and easing — users see one consistent reveal pattern across Settings panels. The test regex was widened from `[\s\S]{0,1600}` to `[\s\S]{0,6000}` between the click-trash button and the inline confirm handle to accommodate the larger block in the same conditional ternary.

- **Replace `window.confirm()` with inline two-step confirmation** (`b1e4fc6`): The original delete handler popped a system `confirm()` dialog — jarring in an otherwise modern settings panel (drop-target depth tracking, byte-counted preview card, animated file-tree disclosure) and a pattern that no other settings panel in the app uses (`PhoneMirrorSettings`, `LocalWhisperModelPanel`, `AIProvidersSettings` all use either inline confirm or a soft-delete pattern). Fixed by replacing the system dialog with an inline two-step confirmation row:
  - **First click on the trash icon** → row enters "confirm mode". The trash icon is replaced inline with a `Cancel` button + a red `Delete this skill` button, with the skill name echoed next to them ("Delete code-simplifier?"). Both buttons are *always visible* (no hover-reveal) because the user has already committed to the action.
  - **Second click on the red Delete** → invokes `skillsDelete` IPC (with the per-skill `deletingIds` in-flight guard + banner hygiene from the senior review still in place).
  - **Escape key** dismisses the confirm — `useEffect` keydown listener attached only while `confirmingId` is non-null.
  - **6s auto-cancel** if the user walks away mid-confirm — `setTimeout` cleared on commit + on manual cancel, so a fast user never sees the row snap out of confirm mode unexpectedly.
  - **Only one row can be in confirm mode at a time** (single `confirmingId: string | null` state, not per-row booleans) — matches the user's mental model and prevents the visual confusion of two rows waiting simultaneously.
  - **`aria-live="polite"` on the confirm group** so screen readers announce the new controls when the row enters confirm mode. `role="group"` + `aria-label="Confirm delete <name>"` give explicit context.
  - **Per-button `disabled={deletingIds.has(skill.id)}`** during the actual delete + label flips to "Deleting…" so the user gets visual feedback that the action is in flight (closes the existing TOCTOU window between click and IPC return).
  - **Test surface updated** in `SkillsIpcWiring.test.mjs`: swapped the positive `window\.confirm\([^)]*Delete/` assertion for three — `doesNotMatch` on the system dialog, positive match for `confirmingId` state machinery, positive match for the "Delete this skill" inline button. `Trash2` lookahead relaxed from 1600 → 6000 chars to accommodate the larger inline confirm block nested under the same conditional. 21/21 pass.

- **Standardized the Built-in/Local badge position to match `AIProvidersSettings`** (`1ea78fa`): The badge had been moved twice in rapid succession (commit `fa27a87` placed it at the very left of the row, commit `b6a23fa` placed it after the `/id` slug in the left cluster) — both reasonable choices but neither rooted in a convention, so the user cycled through both. Final position is now **anchored to the standardized convention used by the closest analog in the app**: `AIProvidersSettings.tsx:1364-1370` (Ollama model list — name on the left, type pill anchored to the right edge before any actions). The badge moved to the first child of the right cluster, so the row shape is now identical for every row regardless of `skill.source` — the only difference between Built-in and Local rows is the presence of the hover-reveal delete slot. Putting the pill in the same slot across all settings panels means the user's eye can find it without re-learning the layout per panel. 21/21 node --test pass, tsc --noEmit clean.

- **Aligned the Built-in and Local badge x-position across rows** (`f0f1bfb`): Despite the standardization above, the badge still sat at different x-coordinates between rows because of (a) text-length differences ("Built-in" is 8 chars, "Local" is 5 chars) and (b) the hidden-but-layout-occupying trash icon (~30px + gap-1) pushing the Local badge leftward. Fixed with two parts: (1) `w-12 text-left` on the badge span so both texts start at the same left edge within the 48px badge slot, (2) `minWidth: 60px` inline-styled wrapper around the delete affordance so its layout space is reserved uniformly across every row (including built-ins where the actual button content is omitted). The visible badge now sits at the exact same x-coordinate in every row.

- **Removed the Built-in/Local badge entirely** (`3950df8`): Following a request — 'remove the local built in thing' — after 5 commit-cycles positioning the badge (left edge of row, after `/id`, right cluster matching `AIProvidersSettings`, then a same-x-coordinate alignment), the badge itself was removed. The functional distinction is still enforced at three layers: (1) UI gate (`{skill.source !== 'builtin' && ...}` hides the delete button on built-in rows), (2) server-side `SkillsManager.deleteSkill()` refusal with the "Built-in skills cannot be deleted" error, (3) `ensureBuiltinSkills()` would silently re-seed the folder anyway. After the removal, every row has the same right-side structure (empty for built-ins, hover-reveal delete for user-installed) — the visual asymmetry between the two row shapes is now the only indicator of which is which. The 60px slot reservation that anchored the badge x-coordinate was also removed (it existed solely to align the badge); the natural button width is stable without it.

### Crash & Launch Fixes (2026-07-06)

Black-screen and silent-crash debugging pass on the `hardening/v2.7.0` branch, traced from the user's `MEASURE_LATENCY=true npm start` log. Three distinct root causes, all fixed and verified via Chrome DevTools Protocol.

#### Critical

- **`electron:dev` npm script was missing the `build:electron` step**: A prior onboarding commit silently dropped `node scripts/build-electron.js` from the dev script, replacing it with `npm run build` (which only compiles the renderer). Without `build:electron`, `dist-electron/electron/main.js` was never produced, Electron's Node bootstrap threw `Cannot find module ...` on `require()` of the missing entry, and the process exited with code 1 and zero stdout/stderr — manifesting as "the app crashed with no error message." Script restored to `npm run build && npm run build:electron && cross-env NODE_ENV=development electron .` so both bundles are always present.

- **Black-screen from `.mjs`/`.ts` module-shadowing (Vite extension precedence)**: Latent module-resolution landmine that surfaced the instant the renderer was actually reachable. Vite's default extension order (`['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json']`) silently resolves any unqualified import (no extension) to the `.mjs`/`.js` twin of a `.ts`/`.tsx` basename — including no-op test stubs and stale manually-compiled copies. The actual trigger was `src/lib/onboarding/orchestrator.mjs` (a no-op test stub with a non-referentially-stable `getSnapshot()`) being picked over `orchestrator.ts` (the real `OnboardingOrchestrator`); feeding the unstable snapshot into React's `useSyncExternalStore` triggered "Maximum update depth exceeded" during the commit phase, unmounting the entire React tree, and leaving the window blank while the main-process log stayed completely green. Fixed all current instances and closed the whole bug class:
  - `src/App.tsx`, `src/components/onboarding/OrchestratedToasterHost.tsx`, `src/lib/onboarding/orchestrator.ts` — unqualified orchestrator / persistence imports now use explicit `.ts` extensions.
  - `src/components/NativelyInterface.tsx` — explicit `.ts` on the `rollingTranscriptState` import (was silently resolving to a stale hand-compiled `.js` sibling instead of the live `.ts` source).
  - `premium/src/RemoteCampaignToaster.tsx` — explicit `.ts` on the `useAdCampaigns` import.
  - `electron/utils/rollingTranscriptState.js` — deleted (stale committed build artifact; its only test consumer reads from `dist-electron/` output).
  - 11 stale `.js` build artifacts in `premium/src/` deleted (`JDAwarenessToaster.js`, `MaxUltraUpgradeToaster.js`, `ModesSettings.js`, `NativelyApiPromoToaster.js`, `NegotiationCoachingCard.js`, `PremiumPromoToaster.js`, `PremiumUpgradeModal.js`, `ProfileFeatureToaster.js`, `ProfileVisualizer.js`, `RemoteCampaignToaster.js`, `useAdCampaigns.js`) — zero live consumers; all references in `src/premium/index.tsx` already use fully-qualified `.tsx`/`.ts` globs.
  - `vite.config.mts` — added `resolve.extensions: ['.mts', '.ts', '.tsx', '.mjs', '.js', '.jsx', '.json']` so `.ts`/`.tsx` always win over `.js`/`.mjs` project-wide as one-line defense-in-depth.
  - `src/lib/onboarding/orchestrator.mjs` — hardened the no-op stub's `getSnapshot()` to return a single cached module-level snapshot (referentially stable across calls) so any future unqualified import that still hits the stub cannot trigger the React infinite-render cycle.

- **`src/main.tsx` referenced the undeclared global `process`**: `document.documentElement.setAttribute('data-platform', window.electronAPI?.platform ?? process?.platform ?? '')` ran at module top-level inside the renderer (`contextIsolation: true` / `nodeIntegration: false`). `process` isn't `undefined` here — it's literally undeclared — and optional chaining `?.` does not protect against referencing an undeclared identifier, so the line threw `ReferenceError: process is not defined` synchronously, aborted the module before `ReactDOM.createRoot(...).render(<App/>)`, and produced a black window with no renderer-side diagnostics. Replaced with `typeof process !== 'undefined' ? process.platform : ''` (the only safe check). Repo-wide sweep confirmed no other unguarded `process` / `require` / `__dirname` / `__filename` / `global` / `Buffer` references in `src/` or `premium/src/` (`process.env.NODE_ENV` hits are safe — Vite inlines them at build time).

#### Side effect (silent dead-code surfaced)

- **Onboarding orchestrator was silently `no-op`'d in the running app**: Before the module-shadowing fix, every `getOrchestrator()` call resolved to the `.mjs` stub, meaning the entire onboarding feature (permissions toaster, browser-extension toaster, profile/modes onboarding gates, trial promo, support/donation toaster, ad rotation gating, review prompt) had been wired up correctly in source but produced zero effects in the running app for weeks. It only became visible once `useSyncExternalStore` was introduced, which is why this "hardening" branch's headline onboarding feature had appeared to land cleanly while users never actually saw any of the toaster flows. Explicit-extension fix restores the real orchestrator in production.

### Local-Reranker SIGTRAP & Multi-ONNX Hardening (2026-07-06)

A 16 GB MacBook Air (`Mac16,12`) running live transcription + LLM streaming crashed with `SIGTRAP / EXC_BREAKPOINT` inside `onnxruntime::BFCArena::Extend → posix_memalign` in a Node.js `worker_threads.Worker`, traced through `InferenceSession::Run → ExecuteKernel → Add<float>::Compute → Tensor::Tensor → BFCArena::Alloc → CPUAllocator::Alloc → posix_memalign` (live crash report at `~/Library/Logs/DiagnosticReports/Electron-2026-07-06-034833.ips`). Root cause: the `ragLocalRerank` flag had been flipped to `default: true` (in `electron/intelligence/intelligenceFlags.ts:211`) while the bge-reranker-base cross-encoder model was **not yet bundled** — the cold-load + cold-inference of the 266 MB q8 ONNX model on a 16 GB box under peak multi-ONNX + LLM streaming pressure tripped `posix_memalign`. The reranker was the immediate trigger, but the underlying race surface (concurrent `InferenceSession::Run` calls contending for the native BFCArena) spans all four local ONNX consumers: `LocalEmbeddingProvider`, `LocalReranker`, `IntentClassifier`'s zero-shot worker, and Whisper's STT worker. A senior code review surfaced 2 CRITICALs, 2 HIGHs, and 7 MEDIUM/LOWs on the per-loader band-aid; all are addressed below. Net: 8 files modified + 3 new files; typecheck clean; existing hardening test suite (`OnnxWorkerIsolationHardening2026_07_05.test.mjs`) green; ~288 MB removed from the installer (reranker is now lazy-downloaded).

#### Critical

- **Shared cross-loader ONNX gate (`electron/utils/onnxThreadConfig.ts`)** — replaces the per-loader memory check that previously masked the reranker crash surface while leaving the multi-ONNX race intact. New exports:
  - `acquireOnnxSlot(priority?: 'normal' | 'high'): Promise<() => void>` — async semaphore with FIFO waiters. Default cap is **2 concurrent sessions** (`NATIVELY_ONNX_MAX_CONCURRENT_SESSIONS`, live env re-read on every call); Whisper claims `'high'` priority so its streaming loop acquires before queued normal-priority consumers (RAG embeds, intent classification, rerank). Does **not** preempt a running session — only re-orders the waiters, so a session already executing will finish its current `Run()` cleanly.
  - `hasEnoughMemoryForOnnxSession(): boolean` — `os.freemem() / 1024^3 >= NATIVELY_ONNX_MIN_FREE_GB` (default `2.0` GB). Fails **open** if `os.freemem()` itself throws (rare sandboxed Linux configs).
  - `getMinFreeGBForOnnxSession()`, `getMaxConcurrentOnnxSessions()` — live env-aware getters for instrumentation and tests.
  - `__resetOnnxGateForTests()` — test-only reset of the in-flight counters + waiter queues.

  All four consumers (`LocalReranker`, `LocalEmbeddingProvider`, `IntentClassifier`, `LocalWhisperSTT` in both its cold-start path **and** the `modelPreloader` warm path) now `await acquireOnnxSlot(...)` + check `hasEnoughMemoryForOnnxSession()` before posting `init` to their worker, and release the slot in the worker's `error`/`exit` handlers (and `beginWorkerTermination` for Whisper's clean-shutdown path). A gate refusal is **non-fatal** everywhere — `LocalEmbeddingProvider` falls through to lexical retrieval, `IntentClassifier` falls to regex-only, `LocalReranker` returns `null` from `rerank()` (caller keeps the cosine top-K), `LocalWhisperSTT` stalls its streaming loop (which is already stall-tolerant via `pendingAudio` queue + backoff) and surfaces an error event so the UI can offer cloud STT. Critically, gate refusals do **not** latch the per-consumer `loadFailed` flag (which is reserved for actual load errors) — a later, less-pressured moment will retry automatically. Slot ownership transfers cleanly when `modelPreloader.takeWarmWorker(modelId)` hands a warm worker to `LocalWhisperSTT`: the preloader installs `__slotRelease` on the worker object, the consumer's own error/exit listeners release the slot via the same idempotent function (no double-release). The Whisper preloader silently skips on gate refusal (does **not** surface as a worker `error`, which would trigger `modelPreloader.ts:30`'s persisted 5-min failure cooldown and block future preloads of the same model).

- **Reranker lazy-download replaces the unconditional 283 MB bundle** — the bundled `resources/models/Xenova/bge-reranker-base/` directory has been deleted from the install (`extraResources` still ships `all-MiniLM-L6-v2` + `mobilebert-uncased-mnli`, both small + always used). The 266 MB q8 ONNX model now downloads on first document-grounded mode activation via the existing `LocalModelDownloadService` infrastructure. **NEW** files:
  - `electron/rag/rerankerDownloadProvider.ts` — provider factory mirroring `createWhisperDownloadProvider` (`LocalModelDownloadService.ts:617`); `name: 'reranker'`; `isModelCached` checks `<userData>/local-models/Xenova/bge-reranker-base/onnx/model_quantized.onnx` (zero-byte guard); `deletePartial` is a recursive `fs.rmSync` on the model dir; `spawnWorker` constructs a small dedicated download worker speaking the service's `progress`/`ready`/`error` protocol (NOT the reranker's `requestId`-based inference protocol — they're different workers); `buildInitMessage` returns `{ type: 'init', modelId, cacheDir, dtype: 'q8' }`. Cache directory resolution has a `HOME`-based fallback for `ELECTRON_RUN_AS_NODE` test/probe mode where `app.getPath('userData')` isn't ready.
  - `electron/rag/rerankerDownloadWorker.ts` — separate worker that loads the model via `AutoTokenizer.from_pretrained` + `AutoModelForSequenceClassification.from_pretrained({ dtype: 'q8', progress_callback, session_options: getBoundedOnnxSessionOptions() })` and reports progress with byte-weighted aggregation across files. Uses the shared `getBoundedOnnxSessionOptions()` so the download itself can't pressure the BFCArena.

  Registered in `electron/main.ts` next to the whisper provider (in a try/catch — provider registration is non-fatal, so a missing `@huggingface/transformers` doesn't block app boot). `electron/services/ModesManager.ts:prewarmModeReferenceIndex` now branches: if `LocalReranker.isCached()` returns `true`, just `prewarm()` (existing path); if `false`, kick off `LocalModelDownloadService.getInstance().start('reranker', 'Xenova/bge-reranker-base#q8')` (idempotent — a parallel request from another mode activation just attaches to the same in-flight download). `LocalReranker.resolveModelPath()` now checks the user-data cache first, then bundled `process.resourcesPath/models` (legacy fallback for users with a prior v2.7.x bundle), then `app.getAppPath()/resources/models` at three relative depths — verified by the same `tokenizer.json` marker probe used in `LocalEmbeddingProvider.resolveModelPath`. `scripts/download-models.js` now **skips** the reranker download step entirely (was the bundle-source-of-truth) with a comment explaining the new lazy path.

#### High

- **Live env re-read for the memory floor** (`electron/utils/onnxThreadConfig.ts:readMinFreeGB`). The previous per-loader implementation captured the env var at module-load time (`const MIN_FREE_MEM_GB_FOR_RERANKER_LOAD = Number.parseFloat(...)`), breaking the sibling-flags convention where `readIntEnv('NATIVELY_ONNX_INTRA_OP_THREADS', ...)` re-reads on every call so a debug shortcut like `NATIVELY_RERANKER_MIN_FREE_GB=0.1` from the renderer console takes effect immediately. The shared gate re-reads on every `acquireOnnxSlot` / `hasEnoughMemoryForOnnxSession` call, matching the existing pattern. (Also: `>= 0` instead of `> 0` for the threshold so `0` disables the floor cleanly — the original `> 0` rejected `'0'` as invalid and silently fell back to the default `2.0` GB.)

- **`rag_rerank_unavailable` telemetry event** (`electron/services/modes/ModeHybridRetriever.ts`). When the reranker is requested (the `ragLocalRerank` flag is on, mode has reference files) but `LocalReranker.isAvailable()` returns `false`, emit a throttled (once per minute per process) telemetry event with `reason: 'not_cached' | 'load_failed' | 'unknown'`. This closes the silent-null-return failure mode where the reranker silently no-ops with no signal in telemetry — a single `rag_rerank_unavailable` event in the field would have surfaced the SIGTRAP root cause within one query rather than waiting for a stack-trace crash report. Telemetry never blocks the live answer path (guarded by an inner try/catch).

- **`LocalReranker.resolveModelPath()` mirrors `LocalEmbeddingProvider.resolveModelPath()`** — the same candidate-search pattern (env override, packaged `resourcesPath/models`, then `app.getAppPath()/resources/models` at three relative depths, with `tokenizer.json` as the existence marker) so the reranker works in every launch context (`electron .` from the repo, packaged prod, Playwright-driven `dist-electron/main.js`). Adds a `<userData>/local-models` candidate so the lazy-download cache is found. Falls back to `process.resourcesPath || appPath || process.cwd()` if nothing matches (worker gets *something* coherent, will try `local_files_only` in prod or `allowRemoteModels` in dev).

#### Medium / Low (driving test)

- `electron/rag/__tests__/OnnxWorkerIsolationHardening2026_07_05.test.mjs` — sets `process.env.NATIVELY_ONNX_MIN_FREE_GB = '0'` and `process.env.NATIVELY_ONNX_MAX_CONCURRENT_SESSIONS = '99'` at the top of the file so the gate stays permissive during worker-isolation tests (these tests validate isolation, not the gate). Without this, the test environment's <2 GB free would refuse every load and the suite would fail on a permission error rather than testing what it's supposed to. All 4 suite tests pass.
- 15+ related tests pass with no regression: `HeuristicExtractor.test.mjs`, `HybridDocumentGroundingPath.test.mjs`, `KnowledgeOrchestratorIngest.test.mjs`, `LocalRerankerModel.test.mjs`.
- Standalone gate probe `/tmp/gate-probe.mjs` (not committed) verifies: gate basics, blocks at the cap and unblocks on release, respects priority (high blocked by normal queue), live env re-read on `hasEnoughMemoryForOnnxSession`, `isCached` returns false on empty cache + true on populated cache with HOME-fallback. All 4 sub-tests pass.
- Worker probe `/tmp/reranker-probe.mjs` (from earlier, before bundle was deleted) confirmed: 30-pair batch inference completes in 2195 ms with semantically correct scores — the same forward-pass shape that crashed the live app, but now running cleanly through the worker-thread isolation + bounded `getBoundedOnnxSessionOptions()` (intra/inter-op = 1).

#### Verified properties

- Crash forensics from `Electron-2026-07-06-034833.ips` — the worker is `WorkerThread` (Node's `worker_threads`, not an OS pthread spawned by ORT), so the crash was actually inside the `localRerankerWorker.ts:22-39` host. The gate closes that surface: at most 2 ONNX sessions alive simultaneously, and any session refused under `<2 GB` free memory falls back to non-ONNX behavior.
- `Mac16,12` (16 GB M4 Air) at the time of the crash had 7 worker threads + 59 total threads; current `vm_stat` shows ~185 MB free, well under the 2 GB floor — meaning on this machine, `LocalReranker.ensureLoaded()` would refuse the model load outright. The retriever falls through to cosine top-K ordering, the user sees correct retrieval, and the app stays alive.
- Bundle size: `resources/models/` was 518 MB → 230 MB after deletion (288 MB removed). On a packaged installer that's a ~280 MB download shrink for the >80% of users who never invoke a custom document-grounded mode.

### Known Follow-ups (not fixed in this pass)

The review surfaced pre-existing structural issues that this commit intentionally does **not** change. Flagged for a follow-up commit:

- `package.json` at repo root has no `devDependencies` block. `electron`, `@electron/rebuild`, `@types/electron`, `@types/ws`, `@types/better-sqlite3` are all missing, so `npm ci` does not install them and `tsc --noEmit` produces hundreds of phantom module-not-found errors. A fresh clone will break the rebuild step.
- No `preinstall` guard against running `npm install` under Rosetta on Apple Silicon — a future contributor would silently regress the native module ABI mismatch fixed here.
- No `scripts.build` at repo root. Build is invoked via `scripts/build-electron.js` + `vite build` directly. Worth adding for CI parity.

### Full-JIT Profile Intelligence Hardening (2026-07-08)

Converts the profile-intelligence path from deterministic final-answer rendering to **deterministic evidence selection + provider-generated just-in-time (JIT) final answers**. The durable law: AOT/deterministic code may only select evidence, compute metadata, resolve source ownership, and build compact prompts — it must never emit a user-visible final profile answer. Every user-visible profile answer is now one of exactly four modes: `jit_llm`, `jit_llm_repaired`, `source_safe_refusal` (a source-switch/insufficient-source line with no profile facts), or `provider_error_no_answer` (a provider-failure line with no profile facts, never stored as authoritative memory). The forbidden paths — `atomic_deterministic`, `deterministic_fast_path`, `aot_final_answer`, `cached_final_answer`, `template_final_answer` — are eliminated from the user-visible answer.

#### New modules

- **`electron/llm/FinalAnswerGenerationPolicy.ts`** — the final-answer law. `evaluateFinalAnswerPolicy`, `assertNoForbiddenFinalAnswerPath`, `legacyFastPathToForbiddenPath`, `finalAnswerRequiresProvider`, and `decideSessionWritePolicy` (which returns `store_conversational_only` / `store_non_authoritative` / `do_not_store`). Rejects user-visible deterministic/template/cached answers and blocks SessionTracker storage for provider-error/no-answer, critical unrepaired validator failures, and source-contract failures.
- **`electron/llm/ProfileJitPromptBuilder.ts`** — compact provider prompt builder. Emits the exact user question in a `<question trust="untrusted" data_only="true">` tag, a bounded `<allowed_evidence>` block with source labels/refs/confidence, a no-hallucination rule, and explicit missing-info/conflict instructions. Filters evidence by the source contract's `allowedSources` / `forbiddenSources`, and splits JD (target-role) evidence from resume (candidate) evidence into separate labelled blocks so a JD requirement can never be fused into claimed candidate experience.
- **`electron/llm/sourceOwnership.ts`** — resolves `SourceOwner` (`profile` / `reference_files` / `transcript` / `mixed` / `unknown`) from active-mode source authority and profile policy. Explicit profile asks in reference-file/transcript-only modes become a source-switch clarification rather than a profile leak.

#### Behavioral changes

- **Evidence selectors, not answer builders**: `manualProfileIntelligence.ts` now exposes `selectManualProfileEvidence` returning evidence with no final `answer` string; `profileAnswerBackend.ts` exposes `buildManualProfileEvidenceRoute` (deprecated alias kept, evidence-only). `buildLiveFallbackAnswer` always returns `null`, so provider stalls can never fall back to canned profile prose.
- **Manual chat (`gemini-chat-stream`)** plans the answer, resolves source ownership, selects evidence only when ownership permits, prepends a compact JIT prompt, and streams the final answer from the provider. Deterministic profile prose is no longer streamed on the fast path, provider-outage repair, sanitizer repair, or assistant-voice-misfire repair — those emit source-safe/provider-error lines instead.
- **WTA (What-to-Answer)** identity fallback now grounds on selected JIT evidence rather than `<candidate_identity_fact>` prose; the deterministic live fallback is removed.
- **Staged source-owner enforcement** via `NATIVELY_SOURCE_OWNER_ENFORCEMENT_STAGE` (`off` / `observe` / `soft_block` / `enforce`), consumed at the manual + WTA ownership gates: `off` restores the legacy permissive guard (opt-in only), every other stage honors the resolver, so live behavior is enforce-by-default and leak-safe.
- **Hindsight recall** is now owner-gated (permitted only for `mixed`/`transcript` owners; blocked for `reference_files`/`profile`/`unknown`) and wrapped in a `<long_term_memory trust="low" authority="non_authoritative">` envelope. Prior assistant responses are continuity/referent-only, never source evidence.
- **SessionTracker writes** are gated by the write policy on both the manual completion store (including `logUsage` + `conversationMemoryV2` record) and the WTA path (`addAssistantMessage` + `pushUsage`), so provider-error/no-answer artifacts never become authoritative memory or land in the saved meeting's usage.

#### Tests

New: `FinalAnswerGenerationPolicy.test.mjs`, `ProfileJitPromptBuilder.test.mjs`, `SourceOwnerEnforcement.test.mjs`. Rewritten evidence-only: `manualProfileIntelligence.test.mjs`, `profileAnswerBackend.test.mjs`. Updated: `CustomModeSourceIsolation2026_07_06.test.mjs`. Focused suites pass 37/37, source isolation passes 37/37 in `NATIVELY_SOURCE_OWNER_ENFORCEMENT_STAGE=enforce`, full `tsc --noEmit` clean. Two code-reviewer passes closed 1 CRITICAL (inert session-write gate on the main completion store) + 4 lower-severity findings (dead staged-enforcement accessor, ungated Hindsight recall, WTA `pushUsage` store-gate asymmetry, profile-evidence double-injection). See `docs/PROFILE_INTELLIGENCE_FULL_JIT_POLICY.md` and `docs/PROFILE_INTELLIGENCE_FULL_JIT_IMPLEMENTATION_REPORT.md`.

## [2.8.1] - 2026-07-08

Startup-crash hardening follow-up to v2.8.0. The v2.8.0 build never crashed, but it shipped **without a published `latest-mac.yml`** (no `v2.8.0` git tag was ever pushed, so `release-macos.yml` never ran), the `update-available` handler had no version guard, and the app had zero crash/quit observability — every `before-quit` cleanup looked identical to an OS-reaped crash. Plus four latent issues that previously fired on every fresh install: noisy `vec0 constructor error` from a broken sqlite-vec migration, `onnxruntime-common` was a transitive-only dep, Ollama was force-spawned regardless of user selection, and ENOENT noise every retry.

### Auto-updater safety

- **`AppState.isRealUpgrade(current, remote)` gates the production updater path** (`electron/main.ts`). Strips `v` prefix and pre-release suffix, parses strictly `X[.Y[.Z[.B]]]`, returns strict greater-than. The `update-available` handler now silently demotes non-upgrades (downgrade, equal, malformed) to `update-not-available { ignored: true, reason: 'non-upgrade', remote }` — never broadcasts the update UI, never queues a download. The `quitAndInstallUpdate()` path is also gated, so a stray renderer/UI call can't apply a downgrade. New startup log: `currentVersion=… channel=… feed=…` so a mis-pointed `latest.yml` is immediately diagnosable from the log. 8 unit tests (`electron/update/AppState.isRealUpgrade.test.mjs`) including the exact v2.7.0-vs-2.8.0 prod repro.

### ONNX runtime packaging

- **`onnxruntime-common` promoted to a direct `dependencies` entry** (`package.json`). It was a transitive-only dep of `onnxruntime-node`; a packaging pass that strips non-direct deps would have produced the exact `Cannot find package 'onnxruntime-common' imported from … app.asar.unpacked/node_modules/@huggingface/transformers/dist/transformers.node.mjs` failure from the user log. Pinned to `1.22.0` to match `onnxruntime-node`'s declared peer for ABI parity.
- **New `scripts/smoke-onnx-packaging.mjs`** (`npm run smoke:onnx-packaging`). Eight assertions: all three packages (`onnxruntime-{node,common}`, `@huggingface/transformers`) resolve from the packaged-app context, both are declared direct deps, ABI versions match, and `asarUnpack` includes the four required globs. Runs in <100 ms with no Electron boot.

### Ollama optionality & non-fatal spawning

- **`bootstrapOllamaEmbeddings` now consults `SettingsManager` for an explicit opt-out** (`electron/main.ts`). `disableOllamaBootstrap: true`, `localProvider: 'none'`, or `localProvider: 'cloud'` short-circuits the bootstrap with a clear log line, so a fresh install on a user who never selected Ollama no longer triggers `spawn('ollama', ['serve'])`.
- **`OllamaBootstrap.ensureOllamaRunning` throttles the ENOENT noise** (`electron/rag/OllamaBootstrap.ts`). A `MISSING_BACKOFF_MS = 60_000` per-process flag means the "Ollama binary not on PATH; skipping spawn" log line fires at most once per minute per process instead of every retry. The pre-existing `useOllama` gate on `forceRestartOllama` (added 2026-07-07) is unchanged.

### sqlite-vec v3/v4 — silent on fresh install

- **Migrations v2→v3 and v3→v4 are now no-op on the happy path** (`electron/db/DatabaseManager.ts`). The historical SQL `CREATE VIRTUAL TABLE vec_chunks USING vec0(..., embedding float)` (no dimension) was rejected by sqlite-vec on every fresh install with `vec0 constructor error: At least one vector column is required`. New `tryProvisionLegacyVecTables()` probes `sqlite_master` for orphan `vec_chunks` / `vec_summaries` from prior broken installs and DROPs them only if they exist, bumping a `_lastLegacyCleanup` counter. The v3/v4 migration blocks only log when that counter is non-zero. A clean fresh install now produces **zero log lines** for v3/v4 (was 2 errors + 1 warning). `user_version` still advances normally, so users mid-migration are unaffected.

### Crash / quit observability

- **New `electron/utils/lifecycleTracker.ts`** wires the previously-missing `will-quit`, `render-process-gone`, `child-process-gone`, and `gpu-process-crashed` handlers, plus a tagged `QuitReason` enum (`user-quit`, `window-close`, `updater-quit-install`, `manual-relaunch`, `fatal-main-error`, `renderer-gone`, `child-process-gone`, `gpu-process-crashed`, `os-signal`, `unknown`). The marker persists as `lifecycle-marker.json` in `userData/`. `setQuitReason(reason, meta)` is called before `autoUpdater.quitAndInstall`, the native-arch-gate fatal path, and any main-process crash; `markCleanExit()` is called at the end of `before-quit` cleanup so a Cmd+Q leaves the marker in `lastEvent='clean-exit'` / `quitReason=null`.
- **`installBeforeReady(consoleLog)` static method** wires `uncaughtException`, `unhandledRejection`, and `SIGTERM/SIGINT/SIGHUP` on `process` (not `app`). Called from `nativeArchGate.ts` as the very first thing its IIFE does, so a crash during native-binding dlopen — before `app.whenReady()` ever fires — still writes a marker to `os.tmpdir()/natively-lifecycle-${pid}.json`. The full `install()` (called from `main.ts` after the `second-instance` handler but before `whenReady()`) wires the `app.on(...)` handlers and is idempotent with `installBeforeReady`.
- **Next-launch crash detection**: `didPreviousSessionCrash()` reads the durable `userData` marker (tmpdir fallback markers are process-scoped and OS-cleared, so they don't help cross-launch detection). Returns true for any `quitReason` other than `user-quit` / `window-close`, plus the SIGKILL signature (`quitReason: null` AND `lastEvent !== 'clean-exit'`). On boot, `main.ts` logs `[Lifecycle] previous session ended unexpectedly: pid=… lastEvent=… reason=…` so the next user bug report starts with a known quit reason.
- **Meta sanitizer** strips `key|secret|token|password|auth|credential` fields from any object passed to `setQuitReason()` — a future maintainer can't accidentally log credentials, transcripts, or screenshots into the marker.

### Release gate / CI

- **New `scripts/release-gate.mjs`** (`npm run release-gate`) — 8 assertions that must all pass before tagging:
  1. `package.json#version` is well-formed semver.
  2. **Latest `v*` git tag ≤ current version** (the exact failure that caused v2.8.0 to ship without a published `latest-mac.yml`; the gate's error message names this explicitly: *"no v* git tags found. Tag the release with `git tag v${current}` before publishing — otherwise `latest-mac.yml` on GitHub Releases will keep pointing at the previous version"*). Hotfix bypass: `NATIVELY_ALLOW_UNTAGGED_RELEASE=1`.
  3. Delegates to `smoke:onnx-packaging`.
  4. `DatabaseManager.ts` contains no active reference to the broken `embedding float` vec0 schema.
  5. `LifecycleTracker.getInstance().install(...)` is wired in `main.ts`.
  6. `bootstrapOllamaEmbeddings` has the cloud-key skip guard.
  7. `isRealUpgrade(` is wired into the updater.
  8. Packaged `app-update.yml` (when present) points at `github/Natively-AI-assistant/natively-cluely-ai-assistant/release`.

### Verification

`npm run typecheck:electron` clean; 19 new tests in `AppState.isRealUpgrade.test.mjs` (8) + `lifecycleTracker.test.mjs` (11, including 2 for the tmpdir fallback when `userData` throws); the pre-existing `electron/update/**/*.test.mjs` (10/10) and `NewUserPcHardening2026_07_07.test.mjs` (5/5 Ollama regressions) still pass. `npm run smoke:onnx-packaging` and `npm run release-gate` both green.

### Ship checklist for this release

1. Confirm `git tag v2.8.1` is pushed and `release-macos.yml` published a fresh `latest-mac.yml` / `latest.yml` to GitHub Releases.
2. Run `npm run release-gate` locally.
3. Install the produced `Natively-2.8.1-arm64.dmg` on a clean macOS profile and walk the 8-step manual QA (clean install no Ollama spawn noise, Settings AI Providers Ollama section "Not installed" without spam, sign in to a cloud provider and confirm RAG tab shows "Embeddings ready" without any Ollama attempt, manual Check-for-Updates returns `Update not available: 2.8.1`, `kill -9` then relaunch surfaces the "previous session ended unexpectedly" warning).

## [2.7.0] - 2026-06-05

### What's New

- **Profile Intelligence Router (v2)**: Advanced domain classification (Coding, System Design, Behavioral, Negotiation) propagating constraints directly to LLM streaming paths.
- **DeepSeek AI Support**: Native integration of DeepSeek's advanced reasoning models via custom cURL OpenAI-compatible API providers.
- **Two New Meeting UI Themes**: Beautiful Liquid Glass and Modern Dark themes to completely redefine the real-time overlay visual experience.
- **Answer-Type Constraints & Follow-Up Resolver**: Context-aware follow-up resolution with strict output formatting layout constraints (short, detailed, bulleted, code-only).
- **Eager Code UI Expansion**: Growth-holds CSS elements to eagerly size overlays before React code-block mounting to prevent layout shifts.
- **PI Latency Tracer (`PiLatencyTracer`)**: Telemetry to track reasoning, validation, and routing latencies to guarantee sub-500ms responsiveness.
- **Evidence Validator & Live Deadlines**: Cross-validates claims made in meetings and displays real-time countdowns for live assessment deadlines.
- **Single-Click In-App Updates**: Seamless update loops directly inside the desktop application.

### Improvements & Fixes

- **Audio Stack & TCC Permission Hardening**: Hardened credentials management by eliminating racing set-provider IPCs and resolved macOS system audio process tapping/TCC permission gates to guarantee robust capture streams.
- **Production-Grade API Audit (server.js)**:
  - Resolved ElevenLabs open -> session_started audio gap on failover/reconnect.
  - Fixed mic-only billing bypass with active/recent system presence checks.
  - Fixed stream-abort billing leaks by moving billing triggers to the stream `finally` block.
  - Patched language regex prompt injection security vulnerablities on `/v1/chat/completions`.
  - Implemented webhook processing retries with 3-attempt exponential backoff.
  - Fixed fallback-seconds double counting on STT reconnect-after-failover.
  - Integrated HTTP keep-alive connection pooling via undici agent.
  - Resolved DNS lookup cache thrashing during key-rotation reconnect storms.
  - Sanitized admin endpoint `provider-health` key leak.
  - Added a 34-unit test suite (`unit-fixes.test.mjs`) to verify server logic.

## [2.6.0] - 2026-05-15

### What's New

- **Phone Link Integration**: Connect iOS or Android devices as remote mics or companion screens.
- **TinyPrompts™ Engine**: System prompts optimized for local SLMs (Ollama, Qwen 2.5:4B, Llama 3.2).
- **Codex CLI Integration**: Sandboxed code execution and terminal tasks via `gpt-5.3-codex`.
- **Auto-Calendar Sync**: Calendar connectors (Google Calendar, Outlook) for prep context.
- **Smart Task Sync**: Auto-extract action items and export to Jira, Linear, or Asana.
- **Speaker Identification**: Real-time speaker diarization tagging transcript names.

### Improvements & Fixes

- **Advanced Stealth Features**: Activity Monitor evasion, process name disguising, and strict timeout management.
- **Scroll & Layout**: Scroll keybinds for mouse-free navigation and horizontal layout code line rendering fixes.
- **OpenAI Realtime GA**: Upgraded OpenAI realtime streaming STT connection to the new GA session schema.

## [2.5.0] - 2026-04-25

### What's New

- **Modes Manager**: Toggle between 7 tailored personas (General, Technical Interview, Looking for Work, Sales, Recruiting, Team Meet, and Lecture) with custom templates.
- **Custom Context & Notes**: Paste up to 8,000 characters of instructions, crib sheets, or credentials, auto-injected as XML blocks.
- **10-Minute Free Trial**: Free trial system with HWID+IP anti-abuse protections.
- **Permissions Onboarding Toaster**: macOS/Windows onboarding toaster for TCC permissions.

### Improvements & Fixes

- **STT Connection Pools & Key Pools**: Round-robin pools (up to 6 keys for Deepgram and ElevenLabs), failover logic, and shadow-probe watchdogs.
- **Bluetooth/AirPods Conflict Resolution**: Autodetects macOS CoreAudio conflicts and switches to built-in mic.
- **Reliable Screenshot Capture**: Hardened multi-screenshot capture with `Cmd+Shift+Enter` single-trigger analysis.
- **Dodo Webhook Billing Hardening**: Refactored payment processing webhook endpoints, splitting them into `/webhooks/dodo/api` and `/webhooks/dodo/pro`.

## [2.4.0] - 2026-04-10

### What's New & Improvements

- **Permissions Check IPC**: IPC bridges for TCC and audio check.
- **Log Forwarding**: Added `open-log-file` and console logging forwarding to `~/Documents/natively_debug.log`.
- **Tavily Multi-Key Search Pool**: Tavily search key pool supporting up to 11 keys with round-robin rotation, automatic credit tracking, and exhaustion alerts.
- **Ad Campaigns Engine**: Cooldown logic and targeting for Pro upgrade campaigns.

## [2.0.7] - 2026-03-20

### What's New

- **Single-Trigger Analysis**: Added a new global keybind (`Cmd+Shift+Enter`) for "Capture and Process" to instantly take a screenshot and run AI analysis.
- **Tavily Search Integration**: Replaced Google Custom Search Engine with the Tavily Search API. Features advanced depth and raw content extraction for vastly improved RAG and Company Research.
- **Enhanced Company Dossiers**: Massively expanded the Premium Profile Intelligence UI. Now includes interview difficulty badges, a 5-star work culture grid with sub-dimensions, employee reviews with sentiment analysis, critics/complaints tracking, and core benefits pills.

### Improvements

- **AI Language Strict Enforcement**: Rewrote the AI language enforcement pipeline. Native languages (Spanish, French, etc.) are now strongly prioritized over system prompt defaults using a triple-layer strict injection, guaranteeing the AI never incorrectly defaults back to English.
- **Model Selection Accuracy**: Rewrote `LLMHelper` routing logic to guarantee your specifically selected cloud provider model (e.g., `gpt-4o`, `claude-3-5-sonnet`) is rigorously respected during vision fallbacks, multimodal processing, and streaming.
- **Robust AI Fallbacks**: Added Gemini Flash and local Ollama models to the structured generation fallback chains, ensuring features like resume parsing work continuously even when primary models face rate limits or outages.
- **Smoother Animations**: Mac window transitions now utilize zero-opacity pre-hiding to eliminate jarring animation flashes during rapid screenshot captures.

### Fixes

- Fixed a bug where custom cURL endpoints and the "What to Say" auto-suggestion path would occasionally bypass the user's language preferences.
- Fixed the OpenAI API validation ping by upgrading the deprecated connection test model to `gpt-4o-mini`.
- Fixed UI sync issues where the AI response language dropdown could fall out of sync with the backend upon an IPC failure via a new optimistic playback system.
- Removed unused dead user interface components and completely sanitized legacy template variables from core system prompts.

## [2.0.5] - 2026-03-15

### Improvements

- **Stealth Mode UI**: The Process Disguise selector is now visually disabled and locked while Undetectable mode is active, preventing accidental state mismatches.
- **State Synchronization**: Greatly improved internal state synchronization across all application windows (Settings, Launcher, Overlay).

### Fixes

- **Infinite Feedback Loops**: Completely eliminated the bug where toggling Undetectable mode would sometimes cause the app to rapidly toggle itself on and off.
- **Delayed Dock Reappearance**: Fixed a regression where the macOS dock icon would mysteriously reappear several seconds after entering stealth mode if a disguise had recently been changed.
- **Initial State Loading**: Fixed an issue where the Settings UI would briefly show incorrect toggle states when first opened.
- **macOS OS-level Events**: Hardened the app against macOS `activate` events (like clicking the app in Finder) accidentally breaking stealth mode.

### Technical

- Refactored IPC (Inter-Process Communication) listeners for `SettingsPopup` and `SettingsOverlay` to use a strict one-way (receive-only) data binding pattern.
- Added strict management and cancellation of `forceUpdate` timeouts during stealth mode transitions.
- Added explicit type safety for the new getters in `electron.d.ts`.

## [2.0.4] - 2026-03-14

### Summary

Version 2.0.4 introduces a massive architectural overhaul to the native audio pipeline, guaranteeing production-ready stability, true zero-allocation data transfer, and instantaneous STT responsiveness with WebRTC ML-based VAD.

### What's New

- **Two-Stage Silence Processing**: Replaced basic RMS noise gating with a two-stage pipeline combining an adaptive RMS threshold and WebRTC Machine Learning VAD. Rejects typing, fan noise, and non-speech sounds before they bill STT APIs.
- **Zero-Copy ABI Transfers**: Transitioned the `ThreadsafeFunction` bridging to direct `napi::Buffer` (Uint8Array) allocations, completely eliminating V8 garbage collection pressure during continuous capture.
- **Sliding-Window RAG**: Implemented a 50-token semantic overlap in `SemanticChunker.ts` to prevent conversational context loss across chunk boundaries.

### Improvements

- **Latency & Responsiveness Tuning**: Stripped redundant TS debouncing, slashed `MIN_BUFFER_BYTES`, and reduced native hangover, achieving a ~300ms reduction in end-to-end transcription latency. short utterances ("Yes", "Stop") no longer sit trapped in the buffer.
- Removed floating-point division truncation for superior downsampling from 44.1kHz external microphones.

### Fixes

- Fixed a critical bug where the native Rust monitor returned a hardcoded `16000Hz` while actually streaming 48kHz audio. Now syncs true hardware sample rates.
- Resolved the "Input missing" silent crash bug on microphone restarts by properly recreating the CPAL stream.
- Restored the 10s continuous speech backstop for REST APIs to prevent unbounded buffer growth.
- Added missing `notifySpeechEnded()` properties and cleaned up dangerous type casts.

### Technical

- Audio processing transitioned entirely to strict ABI memory bridging (`napi::Buffer`)
- Re-architected native silence_suppression state machine around WebRTC VAD inputs.

## [2.0.3] - 2026-03-13

### What's New

- **Dynamic AI Model Selection:** Replaced static model lists with dynamic dropdowns. Your preferred models synced from providers (like OpenAI, Anthropic, Google) now automatically appear across the entire app.
- **Multimodal Resilience:** Added a "Smart Dynamic Fallback" using Groq Llama 4 Scout. If default vision models fail or get rate-limited during screen analysis, Natively instantly reroutes the image to ensure uninterrupted performance.
- **Multiple Screenshot Support:** The Natively Interface can now handle and process multiple attached screenshots simultaneously instead of just one.
- **Improved Settings UX:** API keys now auto-save after 5 seconds of inactivity, and selecting a preferred model immediately updates the rest of the application without requiring a page reload.

### Architecture & Fixes

- **Better Embeddings:** Migrated from Gemini Embedding to a completely new and more robust embedding architecture.
- **Claude Fixes:** Resolved max_tokens and context limits issues specific to Anthropic Claude interactions.
- **DRY Refactoring:** Centralized model configuration strings across the codebase to ensure easier future updates.

## [2.0.2] - 2026-03-10

### Summary

v2.0.2 focuses on fixing Windows system audio capture, improving RAG stability, and resolving critical Soniox STT configuration issues.

### What's New

- Fully functional system audio capture for Windows
- Introduced system for manual transcript finalization and interim/final bridging during recordings

### Improvements

- Migrated to `app.getAppPath()` for reliable cross-platform resource discovery
- Ensured `sqlite-vec` compatibility and fixed embedding queue management
- Upgraded `@google/genai` and optimized embedding dimensionality for lower latency

### Fixes

- Improved Soniox STT streaming reliability, manual flushing, and configuration persistence
- Resolved application entry point and module resolution issues in production builds
- Fixed transcript bridging for manual recording mode
- Corrected stealth activation and window focus inconsistencies

### Technical

- Dependency updates for `@google/genai`
- Cleaned up native compiler warnings for Windows
- Fixed module resolution for internal Electron paths

## [2.0.1] - 2026-03-06

### New Features

- **Premium Profile Intelligence**: Job Description (JD) and Resume context awareness, company research, and negotiation assistance.
- **Live Meeting RAG**: Instant intelligent retrieval of context directly during a live meeting using local vectors.
- **Soniox Speech Provider**: Added support for ultra-fast and highly accurate streaming STT with Soniox.
- **Multilingual Support**: Choose from various response languages, set speech recognition matching specific accents and dialects.

### Improvements & Fixes

- Fixed numerous issues and merged 3 community pull requests to improve overall stability.

## [1.1.8] - 2026-02-23

### Summary

Patch update addressing OpenAI GPT 5.x compatibility and increasing token output limits for all providers.

### What's New

- Replaced deprecated `max_tokens` parameter with `max_completion_tokens` required by GPT 5.x models.
- Increased max output tokens for OpenAI (GPT 5.2) and Claude (Sonnet 4.5) to 65,536.
- Increased max output tokens for Groq (Llama 3.3 70B) to 32,768.

### Improvements

- Improved response length capabilities across all text-generation AI models.
- Updated connection test model to use `gpt-5.2-chat-latest` instead of the deprecated `gpt-3.5-turbo`.

### Fixes

- Fixed 400 error when using OpenAI GPT 5.x models for text queries and toggle actions.

### Technical

- Replaced `max_tokens` with `max_completion_tokens` in `LLMHelper.ts` and `ipcHandlers.ts`.

## [1.1.7] - 2026-02-20

### Summary

Security hardening, memory optimization, and stability improvements for a more robust and reliable experience.

### What's New

- API rate limiting to prevent 429 errors on free-tier plans (Gemini, Groq, OpenAI, Claude)
- Cross-platform screenshot support (macOS, Linux, Windows)
- Official website link added to the About section

### Improvements

- Smarter transcript memory management with epoch summarization instead of hard truncation — no more losing early meeting context
- API keys are now scrubbed from memory on app quit to minimize exposure window
- Credentials manager now overwrites key data before disposal for enhanced security
- Helper process renaming for improved stealth in Activity Monitor

### Fixes

- Fixed V8/Electron entitlements crash on Intel Macs by including entitlements.mac.plist during ad-hoc signing
- Fixed process disguise not applying correctly when undetectable mode is toggled on
- Fixed usage array capping with dedicated helper method to prevent unbounded growth

### Technical

- Added `RateLimiter` service (token bucket algorithm with configurable burst and refill rates)
- Added `PRIVACY.md` and `SECURITY.md` policy documents
- Refactored ad-hoc signing script with helper renaming and proper entitlements flow
- Version bump to 1.1.7

## [1.1.6] - 2026-02-15

### New Features

- **Speech Providers**: Added support for multiple speech providers including Google, Groq, OpenAI, Deepgram, ElevenLabs, Azure, and IBM Watson.
- **Fast Response Mode**: Introduced ultra-fast text responses using Groq Llama 3.
- **Local RAG & Memory**: Full offline vector retrieval for past meetings using SQLite.
- **Custom Key Bindings**: Added ability to customize global shortcuts for easier control.
- **Stealth Mode Improvements**: Enhanced disguise modes (Terminal, Settings, Activity Monitor) for better privacy.
- **Markdown Support**: Improved Markdown rendering in the Usage section for better readability of AI responses.
- **Image Processing**: Integrated `sharp` for optimized image handling and faster analysis.

### Improvements & Fixes

- Fixed various UI bugs and focus stealing issues.
- Improved application stability and performance.

## [1.1.5] - 2026-02-13

### Summary

The Stealth & Intelligence Update: Enhances stealth capabilities, expands AI provider support, and improves local AI integration.

### What's New

- **Native Speech Provider Support:** Added Deepgram, Groq, and OpenAI speech providers.
- **Custom LLM Providers:** Connect to any OpenAI-compatible API including OpenRouter and DeepSeek.
- **Smart Local AI:** Auto-detection of available Ollama models for local AI.
- **Global Spotlight Search:** Toggle chat overlay with Cmd+K (macOS) and Ctrl+K (Windows/Linux).
- **Masquerading Mode:** Appear as system processes like Terminal or Activity Monitor.
- **Improved Stealth Mode:** Enhanced activation and window focus transitions.

### Improvements

- **Natural Responses:** Updated system prompts for more concise and natural responses.
- **Conversational Logic:** Reduced robotic preambles and unnecessary explanations.
- **Performance:** Improved UI scaling and reduced speech-to-text latency.

### Fixes

- No critical fixes reported in this release.

### Technical

- Internal logic refinements for improved conversational flow.
- Updater and background process stability improvements.

#### macOS Installation (Unsigned Build)

If you see "App is damaged":

1. Move the app to your Applications folder.
2. Open Terminal and run: `xattr -cr /Applications/Natively.app`

## [1.1.4] - 2026-02-12

### What's New in v1.1.4

- **Custom LLM Providers:** Connect to any OpenAI-compatible API (OpenRouter, DeepSeek, commercial endpoints) simply by pasting a cURL command.
- **Smart Local AI:** Enhanced Ollama integration that automatically detects and lists your available local models—no configuration required.
- **Refined Human Persona:** Major updates to system prompts (`prompts.ts`) to ensure responses are concise, conversational, and indistinguishable from a real candidate.
- **Anti-Chatbot Logic:** Specific negative constraints to prevent "AI-like" lectures, distinct "robot" preambles, and over-explanation.
- **Global Spotlight Search:** Access AI chat instantly with `Cmd+K` / `Ctrl+K`.
- **Masquerading (Undetectable Mode):** Stealth capability to disguise the app as common utility processes (Terminal, Activity Monitor) for discreet usage.
