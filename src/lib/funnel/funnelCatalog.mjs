// src/lib/funnel/funnelCatalog.mjs
//
// The funnel event catalogue: every event this app may report, and every
// property each one may carry.
//
// THIS FILE HAS A TWIN: natively-api/lib/funnelCatalog.js. Everything below
// this header is the same text in both, and funnelCatalogParity.test.mjs
// compares them. They are two files because the app and the API are separate
// repositories that ship on separate schedules.
//
// ORDER OF CHANGE: add an event or a value to the SERVER file first, deploy it,
// and only then ship the app that sends it. The server refuses what it does
// not know and this app then drops that event for good.
//
// THE CONTROL: no free strings. A property is an enum (a list of the only
// values it may take), 'int' or 'bool'. There is nowhere in a funnel event for
// a name, an email, a key, a prompt or a line of transcript to go.

/** What the install can do right now, as the client sees it. */
export const ENTITLEMENTS = Object.freeze([
  'none',           // no AI configured at all
  'byok',           // the user's own provider key, local model or sign-in
  'trial',          // free trial running
  'trial_expired',  // trial over, no choice made yet
  'api',            // Natively API plan
  'pro',            // Natively Pro licence
  'api_pro',        // both
])

/** Everything the app can send a buyer to. */
export const CHECKOUT_PRODUCTS = Object.freeze([
  'api_standard', 'api_pro', 'api_max', 'api_ultra', 'pro_lifetime', 'pro_yearly',
  // 2026-11-06: yearly API plans and the two one-time Pro packs.
  'api_standard_yearly', 'api_pro_yearly', 'api_max_yearly', 'api_ultra_yearly',
  'pack_light', 'pack_heavy',
  // 2026-12-04: Unlimited ($45 a month, $450 a year).
  'api_unlimited', 'api_unlimited_yearly',
  // 2026-12-16: one-time months and the one-time Pro year (WeChat Pay / Alipay).
  'api_standard_once', 'api_pro_once', 'api_max_once', 'api_ultra_once', 'api_unlimited_once', 'pro_year_once',
])

/** Every place in the app that can open a checkout page or offer a trial. */
export const SURFACES = Object.freeze([
  'trial_card',            // the end-of-trial / see-your-options card
  'trial_promo',           // the "try Natively" card
  'plans_card',            // the Natively Plans card after getting started
  'api_promo',             // the Natively API cards
  'api_settings',          // Settings › Plans, Natively API
  'pro_settings',          // Settings › Plans, Natively Pro
  'quota_banner',          // "you have run out" banner
  'profile_intelligence',  // locked Profile Intelligence
  'modes_settings',        // locked Modes
  'max_ultra_toaster',
  'jd_toaster',
  'profile_toaster',
  'meeting_start',         // the trial that starts by itself with a meeting
  'overlay',               // the meeting overlay's trial notice
  'trial_meter',           // the launcher's small card: trial clock, voice and AI used
  'server_notice',         // a card the server sent (lib/notices), its buttons' links
  'holiday_sale',          // the Christmas and New Year sale card (2026-12-24)
  'other',
])

/**
 * The cards the app can raise by itself. Mirrors CARDS in the app's
 * src/lib/cards/cardPolicy.mjs; a test there fails when a card is added without
 * being added here.
 */
export const CARD_IDS = Object.freeze([
  'plans', 'browser_extension', 'trial_promo', 'natively_api_new', 'max_ultra',
  'natively_api_existing', 'profile_ad', 'jd_ad', 'review_prompt', 'support', 'demo_video',
  // 2026-12-04: the "what stopped you from buying" survey card.
  'purchase_reason',
  // 2026-12-06: the "where did you find us?" card, first days only.
  'found_us',
  // 2026-12-13: the Auto Answer offer after a purchase (paid) or the own-keys choice (free).
  'auto_answer_paid', 'auto_answer_free',
  // 2026-12-20: a message from the server (the notice cards).
  'server_notice',
  // 2026-12-24: the holiday sale, one card per season.
  'xmas_sale', 'newyear_sale',
])

/**
 * The cards on the plans page that people can rest the pointer on (2026-12-04),
 * the same names the website uses for its own pricing events. Never a price.
 */
export const PLAN_ATTENTION_CARDS = Object.freeze([
  'standard', 'pro', 'max', 'ultra', 'unlimited',
  'pack_light', 'pack_heavy', 'pro_yearly', 'pro_lifetime',
])

/** The answers to "what stopped you from buying?", app and website alike. */
export const PURCHASE_REASONS = Object.freeze([
  'too_expensive', 'not_sure_it_works', 'still_trying', 'using_own_keys',
  'payment_failed', 'wrong_plan', 'bought_already', 'other',
])

/**
 * Where someone first heard of Natively (2026-12-06), one tap on the launcher's
 * first-days card. A fixed list: never a link, a name or a typed answer.
 */
export const FOUND_US_SOURCES = Object.freeze([
  'google', 'chatgpt', 'claude', 'perplexity', 'gemini', 'reddit',
  'youtube', 'x', 'github', 'instagram', 'friend', 'other',
])

/**
 * Why an answer that was asked for did not come, as one word. The same causes
 * the overlay words its notice from (src/lib/funnel/answerFailure.mjs maps
 * them; a test there fails when the overlay learns a cause this list lacks).
 * Never the provider's message, a status number or a model name.
 */
export const ANSWER_FAILURE_CAUSES = Object.freeze([
  'setup',         // no AI provider is set up
  'auth',          // the provider refused the key or sign-in
  'credits',       // the provider is out of credits
  'rate',          // the provider is rate limiting
  'model',         // the provider does not have the model
  'timeout',       // no reply in time
  'idle',          // the reply stopped arriving
  'empty',         // an empty reply
  'broke_off',     // the reply stopped part-way
  'unreachable',   // offline, or a local server that is not running
  'too_large',     // the request was refused as too large
  'rejected',      // the provider refused the request
  'overloaded',
  'server',        // the provider had a server error
  'failed',        // the provider failed and said nothing more
  'trial_ended',
  'plan_limit',    // the Natively plan's limit
  'plan_expired',
  'not_sent',      // the app did not send it (privacy setting, attachment, images the model cannot read)
  'app',           // a fault of the app's own
])

/**
 * Why live transcription stopped, as one word (speech_failed, 2026-12-15).
 * Never the provider's message, a status number or a model name.
 *   auth               the speech service refused the key or sign-in (or there was none)
 *   quota              the plan's speech minutes or the provider's credits ran out
 *   gave_up            it kept failing and the app stopped retrying
 *   local_unavailable  an on-device model could not start
 */
export const SPEECH_FAILURE_CAUSES = Object.freeze(['auth', 'quota', 'gave_up', 'local_unavailable'])

/** Whose transcription it was: Natively's, a provider key of the user's own, an on-device model. */
export const SPEECH_ROUTES = Object.freeze(['natively', 'own', 'local', 'none'])

/**
 * What a meeting opens (Settings › Overlay's switcher, electron/utils/meetingSurface.ts):
 * the overlay, or the notepad (the Granola-style notes window).
 */
export const MEETING_SURFACES = Object.freeze(['overlay', 'notepad'])

/** The active mode's template while Auto Answer ran (meeting_ended.aa_mode): the
 *  built-in templates ('-' written '_'), 'custom' for a user's own mode, 'none' for
 *  no mode. Never a mode's name. The app's src/lib/funnel/autoAnswerMeeting.mjs keeps the same list. */
export const AUTO_ANSWER_MODES = Object.freeze([
  'none', 'custom', 'general', 'looking_for_work', 'sales', 'recruiting', 'team_meet', 'lecture',
  'technical_interview', 'seminar', 'call_center',
])

/** The on-device Auto Answer model build installed (meeting_ended.aa_model):
 *  'none' when Auto Answer ran on the judge alone, 'other' for a build this list
 *  does not know yet. The app's src/lib/funnel/autoAnswerMeeting.mjs reads it. */
export const AUTO_ANSWER_MODELS = Object.freeze(['none', 'int8', 'q4', 'other'])

/**
 * The notepad's recipes, by id with "-" written "_" (enum values are [a-z0-9_]).
 * Mirrors NOTE_RECIPES in electron/llm/noteRecipes.ts (funnelCatalogParity.test.mjs
 * fails when a recipe is added there and not here).
 */
export const NOTE_RECIPE_IDS = Object.freeze([
  'what_did_i_miss', 'sound_smart', 'suggest_questions', 'define', 'tldr', 'follow_up_email',
  'todos', 'notes_shorter', 'notes_longer', 'affirm', 'content_plan', 'help_doc', 'build_brief',
  'tickets', 'linkedin_brief', 'schedule_follow_up', 'help_me_decide',
])

/** What someone did in the notepad. Added 2026-11-01 to see whether the notepad is worth more work. */
export const NOTEPAD_ACTIONS = Object.freeze([
  'opened',            // the window came up
  'closed',            // the user closed it
  'notes_typed',       // typed into the page
  'ask',               // asked a question of their own in Ask
  'recipe',            // ran a recipe (chip, All recipes or "/"); `recipe` says which
  'recipes_browsed',   // opened All recipes
  'answer_copied',     // copied an Ask answer
  'answer_retried',    // Retry on an answer that failed
  'answers_closed',    // put the answers away (the down chevron)
  'transcript_opened', // opened the live transcript
  'transcript_searched',
  'transcript_copied',
  'image_attached',    // the ⋯ menu's Attach image
  'line_shortened',    // the ⋯ menu's Shorten
  'paused',            // paused transcription from the notepad
  'stopped',           // ended the meeting from the notepad
  'template_set',      // chose a note template ("/" or the gallery)
  'templates_browsed', // opened the template gallery
  'notes_written',     // the notes after Stop arrived in the notepad
  'notes_rewritten',   // rewrote them in another template or mode
  'notes_copied',
  'share_opened',
  'meeting_opened',    // Open meeting: the meeting's page in the launcher
])

/** What the user did with a card. Mirrors OUTCOMES in the same file. */
export const CARD_OUTCOMES = Object.freeze(['shown', 'acted', 'later', 'never', 'interrupted'])

const INT = 'int'
const BOOL = 'bool'

/** What ended a free trial, or is about to: its 30 minutes, or its AI allowance. */
export const TRIAL_END_REASONS = Object.freeze(['clock', 'allowance'])

/**
 * Why this install cannot reach Natively (added 2026-11-18, #759). The app runs
 * a short connection check when a key or the Pro check fails with a network
 * error (electron/services/connectivityDiagnosis.ts) and reports the result.
 * Every value is a name from these lists: error codes, a verdict, and one of a
 * fixed set of security products. Nothing the user typed, no address, no host.
 */
export const CONNECT_CODES = Object.freeze([
  'ok', 'cert_has_expired', 'cert_not_yet_valid', 'self_signed_cert_in_chain', 'depth_zero_self_signed_cert',
  'unable_to_verify_leaf_signature', 'unable_to_get_issuer_cert', 'unable_to_get_issuer_cert_locally',
  'err_tls_cert_altname_invalid', 'econnrefused', 'econnreset', 'etimedout', 'enotfound', 'eai_again', 'eproto',
  'other',
])
export const CONNECT_VERDICTS = Object.freeze([
  'reachable', 'stale_store', 'interception', 'clock', 'proxy', 'dns', 'blocked', 'offline',
])
export const CONNECT_INTERCEPTORS = Object.freeze([
  'none', 'kaspersky', 'eset', 'avast', 'avg', 'bitdefender', 'norton', 'mcafee', 'sophos', 'trend_micro',
  'zscaler', 'netskope', 'fortinet', 'palo_alto', 'cisco_umbrella', 'other',
])

export const FUNNEL_CATALOG = Object.freeze({
  // ── The install ──────────────────────────────────────────────────────────
  app_first_run: {},
  // At most once per local calendar day per install. A snapshot, so "what did
  // the people who left the trial through their own keys do next" has an answer.
  app_active_day: {
    days_since_install: INT,
    has_own_ai: BOOL,
    has_api_key: BOOL,
    has_pro: BOOL,
    meetings_total: INT,
    // What a meeting opens on this install today (Settings › Overlay).
    surface: MEETING_SURFACES,
  },
  meeting_started: {
    first: BOOL,
    // Whose AI answers: ours (a plan or the trial), the user's own, or nobody's.
    ai: ['natively', 'own', 'none'],
    // What it opened on: the overlay or the notepad.
    surface: MEETING_SURFACES,
    // Added 2026-11-02: Resume on a saved meeting (recording again into the
    // same meeting). Sent only on a resume, which is not counted as a meeting
    // of its own (meetings_total) and is never the first.
    resumed: BOOL,
  },
  meeting_ended: {
    minutes: INT,
    first: BOOL,
    // How many answers the assistant gave in it. A count, never the answers: a
    // meeting with none is someone who started the app and got nothing from it.
    answers: INT,
    // The notepad in this meeting: what it opened on, whether the notepad was
    // up at any point, whether anything was typed in it, and how many questions
    // and recipes Ask ran. Counts and yes/no only, never the notes.
    surface: MEETING_SURFACES,
    notepad_open: BOOL,
    notes_typed: BOOL,
    asks: INT,
    recipes: INT,
    // The resumed part of a meeting (meeting_started.resumed); `minutes` is that part's.
    resumed: BOOL,
    // What to answer presses in this meeting, by what each gave (added
    // 2026-11-19; src/lib/funnel/answerPress.mjs). Sent only when there was a
    // press. answered: an answer was recorded; message: text that is not an
    // answer ("configure your API keys"); empty: nothing (the "no answer yet"
    // note); failed: an error; waiting: still running when the meeting ended,
    // and wait_secs how long the oldest of those had waited. Counts only.
    presses: INT,
    presses_answered: INT,
    presses_message: INT,
    presses_empty: INT,
    presses_failed: INT,
    presses_waiting: INT,
    wait_secs: INT,
    // Auto Answer in this meeting (added 2026-12-09; the app's
    // src/lib/funnel/autoAnswerMeeting.mjs). Sent only when Auto Answer
    // considered at least one question, for every install (trial, free and
    // paid alike). Counts and fixed lists only, never a question or an answer.
    // Within 20 s of an automatic answer: kept (no manual press), superseded (a
    // manual press), replaced (the next automatic answer, no press). missed: a
    // manual press while Auto Answer was on, with no automatic answer in the
    // 20 s before it. Success = (kept + replaced) / (kept + replaced +
    // superseded + missed); natively-api lib/autoAnswerReport.js.
    aa_mode: AUTO_ANSWER_MODES,
    aa_model: AUTO_ANSWER_MODELS,
    aa_candidates: INT,        // questions Auto Answer considered
    aa_answers: INT,           // automatic answers it started
    aa_shown: INT,             // of those, how many showed a first word
    aa_kept: INT,
    aa_superseded: INT,
    aa_replaced: INT,
    aa_missed: INT,
    aa_judge_failed: INT,      // judge timeouts and errors
    aa_on_device_answer: INT,  // the on-device model decided alone: answer
    aa_on_device_quiet: INT,   // the on-device model decided alone: silent or wait
    aa_escalated: INT,         // passed to the judge
    // Lines of transcript the meeting produced (finals, both channels; added
    // 2026-12-15). A count, never the text: 0 in a long meeting is a meeting
    // the speech-to-text never worked in.
    transcripts: INT,
  },

  // A meeting the app never saw end: it was closed or it crashed while one was
  // running, and the next launch found the note the meeting left on disk.
  // `minutes` runs to the last time the app was known to be up. A meeting ended
  // by quitting the app normally is a meeting_ended like any other.
  meeting_cut_off: {
    minutes: INT,
    first: BOOL,
  },
  // How the previous run of the app ended, reported once by the next launch
  // (added 2026-11-14; the app's src/lib/funnel/runEnd.mjs). The first measure
  // of crashes: meeting_cut_off cannot tell a crash from a force quit.
  //   quit         the user quit, or closed the last window
  //   restart      the app restarted itself ("Restart now")
  //   update       quit to install an update
  //   os_shutdown  the computer shut down, restarted or logged off
  //   signal       the OS or another program asked it to stop
  //   crash        the app's main process hit a fatal error
  //   vanished     it ended without a word: a native crash, a force quit,
  //                a power cut, or the OS killing it
  // The counts are processes that died and that the app survived (windows
  // reloaded, helpers respawned), before any quit began. Absent from runs of
  // builds before 2026-11-14, as is `updated`; a run of such a build that left
  // no marker (found through the debug log) reports only how, and whether the
  // computer restarted.
  app_run_ended: {
    how: ['quit', 'restart', 'update', 'os_shutdown', 'signal', 'crash', 'vanished'],
    minutes: INT,           // up to its last sign of life
    in_meeting: BOOL,       // a meeting was still running: the app never saw it end (a quit ends it first)
    renderer_crashes: INT,
    gpu_crashes: INT,
    helper_crashes: INT,
    out_of_memory: BOOL,    // one of those ran out of memory
    updated: BOOL,          // that run was another version than the one reporting it
    computer_restarted: BOOL, // the computer has started since its last sign of life
    // A 'crash' says where and what (2026-11-16): fixed lists, never a message
    // or path. src/lib/funnel/runEnd.mjs keeps the same lists.
    fatal_source: ['uncaught_exception', 'rejection_loop', 'window_crash_loop', 'startup_failed', 'native_arch', 'other'],
    error_name: [
      'error', 'type_error', 'reference_error', 'range_error', 'syntax_error', 'uri_error', 'eval_error',
      'aggregate_error', 'sqlite_error', 'abort_error', 'system_error', 'not_an_error', 'other',
    ],
    error_code: [
      'enoent', 'eacces', 'eperm', 'enospc', 'emfile', 'enfile', 'ebusy', 'eexist', 'eisdir', 'enotdir',
      'eio', 'erofs', 'enomem', 'eagain', 'epipe', 'econnreset', 'econnrefused', 'etimedout', 'eaddrinuse',
      'err_dlopen_failed', 'module_not_found', 'err_module_not_found', 'err_require_esm',
      'err_invalid_arg_type', 'err_invalid_arg_value', 'err_stream_destroyed', 'err_stream_write_after_end',
      'err_ipc_channel_closed', 'err_socket_closed', 'sqlite_corrupt', 'sqlite_notadb', 'sqlite_busy',
      'sqlite_locked', 'sqlite_cantopen', 'sqlite_full', 'sqlite_ioerr', 'sqlite_readonly', 'sqlite_error',
      'sqlite_misuse', 'sqlite_constraint', 'other',
    ],
    started_up: BOOL,       // startup had finished (initializeApp) before it died
    crash_where: ['app', 'dependency', 'node_internal', 'electron_internal', 'unknown'],  // the first stack frame
    crash_file: ['main', 'preload', 'premium', 'app_other'],
    crash_line: INT,        // with crash_file and the version: one line of the released bundle
    crash_col: INT,
    last_event: [
      'app_start', 'before_quit', 'will_quit', 'window_all_closed', 'clean_exit', 'quit_reason_set',
      'render_process_gone', 'child_process_gone', 'gpu_process_crashed', 'query_session_end', 'session_end',
      'power_shutdown', 'session_end_cancelled', 'session_end_cancelled_by_quit', 'uncaught_exception',
      'unhandled_rejection', 'sigterm', 'sigint', 'sighup', 'other',
    ],
    startup_phase: [
      'single_instance_lock', 'initialize_app_start', 'before_app_when_ready', 'after_app_when_ready',
      'telemetry_configure_start', 'telemetry_configure_complete', 'credentials_init_start',
      'credentials_init_complete', 'app_state_get_instance_start', 'app_state_get_instance_complete',
      'create_window_start', 'create_window_complete', 'initialize_app_complete', 'other',
    ],
    arch: ['arm64', 'x64', 'ia32', 'other'],
    translated: BOOL,       // an Intel build running under Rosetta (or x64 emulation on Windows Arm)
    gpu_off: BOOL,          // started with graphics acceleration off after a crash loop (Windows, utils/gpuFallback.ts)
    os_version: INT,        // macOS: Darwin major (25 = macOS 26). Windows: build (26100)
    // The computer's last power or session signal the run heard (2026-12-07),
    // and how many whole minutes before its last sign of life. A run that
    // vanished right after 'suspend' went down with a sleeping computer.
    last_power: ['suspend', 'resume', 'lock_screen', 'unlock_screen'],
    power_min: INT,
    // Windows open at its last sign of life (2026-12-07). On Windows only a
    // window hears a shutdown ('session-end'): with none open, a shutdown
    // reads as vanished.
    windows_open: INT,
    // Which audio channels were mid-start when it died (2026-12-21): a native
    // crash in the microphone or system-audio start. src/lib/funnel/runEnd.mjs.
    audio_start: ['system', 'mic', 'both'],
    // A module that failed to load (2026-12-22): which one and why, from fixed
    // lists (runEnd.mjs LOAD_MODULES / LOAD_ERRORS), never the loader's message.
    error_module: [
      'better_sqlite3', 'keytar', 'sharp', 'sqlite_vec', 'onnxruntime', 'onnxruntime_decider',
      'node_llama_cpp', 'natively_audio', 'app', 'other_package', 'other',
    ],
    load_error: [
      'abi_mismatch', 'file_missing', 'missing_dependency', 'wrong_arch', 'access_denied', 'file_in_use',
      'init_failed', 'missing_symbol', 'out_of_memory', 'blocked_by_policy', 'blocked_by_antivirus',
      'code_signature', 'file_corrupt', 'path_too_long', 'other',
    ],
    // What the run carried (2026-12-22, electron/diagnostics/diagnosticState.ts):
    // the kinds of local model loaded at its last change, and memory at its
    // last heartbeat. A run that vanished with a model loaded points there.
    local_stt: BOOL,        // local speech-to-text (Whisper, Nemotron, the preload or a model check)
    local_rag: BOOL,        // local embeddings or reranker
    local_router: BOOL,     // the local question router
    local_other: BOOL,      // the Auto Answer decider, or a model started without a label
    rss_mb: INT,            // the main process's memory
    app_mb: INT,            // every process of the app together
    // Its main process had stopped answering for at least 10 s when it ended
    // (2026-12-22, electron/diagnostics/freezeWatch.ts), and for how long.
    frozen: BOOL,
    freeze_sec: INT,
  },
  // A window or helper process died while the app kept running (2026-12-07),
  // sent at once: app_run_ended only reaches us if the app is opened again, so
  // a crash that made someone give up was never seen. At most 5 per run.
  process_gone: {
    kind: ['renderer', 'gpu', 'helper'],
    reason: ['crashed', 'oom', 'abnormal_exit', 'launch_failed', 'integrity_failure', 'memory_eviction', 'killed', 'other'],
    // Which window, for a renderer: the ?window= it loaded, from a fixed list.
    window: ['launcher', 'overlay', 'settings', 'model_selector', 'notes', 'cropper', 'capture', 'pdf', 'other', 'none'],
    in_meeting: BOOL,
    minutes: INT,           // since the run started
    nth: INT,               // 1 for the run's first, 2 for its second...
  },
  // An answer was asked for and did not come. At most once per cause per local
  // day per install: which kinds of failure someone met that day, not how often.
  answer_failed: {
    cause: ANSWER_FAILURE_CAUSES,
    ai: ['natively', 'own', 'none'],
    in_meeting: BOOL,
  },

  // Live transcription stopped (2026-12-15). At most once per cause per local
  // day per install, like answer_failed. channel: the other side of the call
  // (system) or the user's microphone (mic).
  speech_failed: {
    cause: SPEECH_FAILURE_CAUSES,
    stt: SPEECH_ROUTES,
    channel: ['system', 'mic'],
    in_meeting: BOOL,
  },

  // ── Getting started ──────────────────────────────────────────────────────
  // The steps before the first meeting: where a new user stops is the first
  // thing a funnel has to say.
  onboarding_stage: {
    stage: ['welcome', 'tour', 'permissions'],
    action: ['shown', 'completed', 'skipped'],
  },

  // ── What people use ──────────────────────────────────────────────────────
  // At most once per feature per local day per install: which features someone
  // used that day, not how often or on what.
  feature_used: {
    feature: [
      'answer', 'follow_up', 'recap', 'suggest_questions', 'clarify', 'brainstorm',
      'chat', 'search', 'copy_answer', 'pdf_export', 'calendar_connect',
    ],
  },

  // ── Cards ────────────────────────────────────────────────────────────────
  // One event for every card the app raises (trial promo, plan and upgrade
  // cards, support, review), taken from the card ledger: shown, acted on, put
  // off, refused for good.
  card: {
    id: CARD_IDS,
    outcome: CARD_OUTCOMES,
  },

  // ── The trial ────────────────────────────────────────────────────────────
  trial_start_result: {
    surface: SURFACES,
    result: [
      'ok', 'already_used', 'already_used_expired', 'ip_limit', 'daily_limit', 'rate_limited',
      'hwid_unavailable', 'network', 'server_error',
    ],
    // Where the hardware id came from when LicenseManager's native module gave
    // none (added 2026-11-19): this bundle's own load of the module, the
    // machine id read without it (macOS ioreg, the Windows registry, Linux's
    // machine-id file), or nowhere ('none', the trial refused). Absent when the
    // native module answered, as before.
    hwid_from: ['native_reload', 'ioreg', 'registry', 'machine_id_file', 'none'],
  },
  // What ended it (added 2026-11-03): its 30 minutes, or its AI allowance
  // before them. Absent from builds before 2026-11-03.
  trial_expired: {
    reason: TRIAL_END_REASONS,
  },
  // The meeting overlay's trial notice: it started by itself, it is about to
  // end, it has ended, or the automatic start failed and a manual one is offered.
  trial_notice: {
    state: ['started', 'ending', 'ended', 'failed'],
    action: ['shown', 'own_keys', 'plans', 'start', 'dismissed'],
    // For ending and ended: the clock, or the AI allowance (added 2026-11-03).
    reason: TRIAL_END_REASONS,
  },
  trial_card: {
    mode: ['active', 'expired'],
    action: [
      'shown', 'plan_standard', 'plan_pro', 'plan_max', 'plan_ultra',
      'byok', 'dismissed', 'wipe_failed', 'end_anyway',
    ],
  },

  // ── Paying ───────────────────────────────────────────────────────────────
  checkout_opened: {
    product: CHECKOUT_PRODUCTS,
    surface: SURFACES,
    opened: BOOL,
  },
  key_entered: {
    kind: ['api_key', 'pro_licence'],
    result: ['ok', 'invalid', 'network', 'error'],
    // Minutes since this install started its trial / left it through its own
    // keys. Absent when it never did. This is what makes "chose own keys, then
    // pasted a paid key" countable.
    mins_since_trial_start: INT,
    mins_since_byok_exit: INT,
  },
  // Why a key or the Pro check could not reach Natively (added 2026-11-18, #759).
  // One report per failed attempt, at most once every 30 minutes per install.
  connect_diag: {
    reason: ['key_saved', 'pro_check', 'api_call'],
    verdict: CONNECT_VERDICTS,
    // The TLS handshake with the certificate list Node ships, and with the list
    // plus what Windows or macOS trust. 'ok' or the error code.
    tls_builtin: CONNECT_CODES,
    tls_merged: CONNECT_CODES,
    dns: CONNECT_CODES,
    http: ['none', '2xx', '401', '403', '429', '5xx', 'other'],
    interceptor: CONNECT_INTERCEPTORS,
    proxy: ['none', 'system', 'env'],
    control_ok: BOOL,        // two unrelated sites loaded
    clock_skew_min: INT,     // |this PC's clock - the internet's|, in minutes
    certs_merged: INT,
    certs_dropped: INT,
    healed: BOOL,            // the app switched the certificate merge off and it worked
    // The kind of error that started the check (2026-12-07): the check itself
    // only says whether Natively can be reached now, and it usually can.
    trigger: ['timeout', 'reset', 'refused', 'dns', 'cert', 'hang_up', 'abort', 'fetch_failed', 'proxy', 'other'],
  },
  // What the Natively key switch did (added 2026-11-20, #767): moved the AI,
  // speech, reranker, embeddings (and turned Fast Response off) to Natively
  // API, put them back, left everything and forgot, or held back and why. One
  // report per decision, never per check. The booleans say which settings
  // moved (or, for 'restored', which were put back); no setting's value is sent.
  natively_switch: {
    outcome: ['switched', 'restored', 'forgot', 'held'],
    key: ['pack', 'plan'],
    trigger: ['entered', 'background'],  // the user entered the key, or the app found it
    held_why: ['meeting', 'refused', 'no_answer'],  // only with outcome 'held'
    ai: BOOL,
    stt: BOOL,
    reranker: BOOL,
    embedding: BOOL,
    fast: BOOL,
    left_used_up: INT,       // categories left alone: the plan's allowance for them was already used up
  },
  upgrade_prompt: {
    surface: SURFACES,
    action: ['shown', 'clicked', 'dismissed'],
  },
  paywall_hit: {
    feature: ['modes', 'profile_intelligence'],
  },
  // Settings › Plans & Billing came into view (added 2026-11-06), once each
  // time it does. With checkout_opened from api_settings / pro_settings this
  // counts who looked at the plans and left without opening a checkout.
  // sidebar: picked from the Settings sidebar. link: Settings opened straight
  // on it (a card, the trial meter, a banner, Help, a meeting page).
  plans_viewed: {
    from: ['sidebar', 'link'],
  },
  // One visit to Settings › Plans & Billing, summed up when it leaves view
  // (added 2026-11-09; the app's src/lib/funnel/plansVisit.mjs). What people
  // do on the pricing page, to judge its design: how far down they got,
  // whether they moved the plan rail, tried Yearly, how long they stayed and
  // how many checkouts they opened from it. The event's entitlement says
  // what they already had.
  plans_visit: {
    from: ['sidebar', 'link'],
    seconds: INT,            // while the window was visible and in front, at most 1800
    saw_api_plans: BOOL,     // the API plan cards were on screen
    saw_packs: BOOL,         // the Pro packs
    saw_pro: BOOL,           // the Natively Pro licence cards
    saw_bottom: BOOL,        // the end of the page (partner programs, refunds)
    plan_cards: INT,         // how many of the five plan cards were on screen
    saw_max_ultra: BOOL,     // Max or Ultra was on screen
    saw_unlimited: BOOL,     // Unlimited was on screen (added 2026-12-04)
    rail_scrolled: BOOL,     // moved the plan rail themselves
    cycle: ['monthly', 'yearly'], // the Monthly / Yearly switch when they left
    cycle_switched: BOOL,
    checkouts: INT,          // checkout links opened from the tab
    refund_opened: BOOL,     // opened "How it works & refund policy"
    // 2026-12-04: attention. A card is "considered" when a mouse or pen rested
    // on it for 0.6 s; these are the seconds it was held, per card, at most
    // 1800 each. Touch never counts. Seconds, never a position.
    consider_standard_s: INT,
    consider_pro_s: INT,
    consider_max_s: INT,
    consider_ultra_s: INT,
    consider_unlimited_s: INT,
    consider_pack_light_s: INT,
    consider_pack_heavy_s: INT,
    consider_pro_yearly_s: INT,
    consider_pro_lifetime_s: INT,
    considered: INT,         // how many cards were held for 2 s or more
    top_card: [...PLAN_ATTENTION_CARDS, 'none'], // the card held longest, 'none' if none was
    cycle_flips: INT,        // times the Monthly / Yearly switch was moved
  },

  // The "what stopped you from buying" card (added 2026-12-04), launcher only.
  // answered: they picked one answer. dismissed: "Not now". never: "Don't ask
  // again". product and surface are from the last checkout this install opened.
  purchase_reason: {
    answer: PURCHASE_REASONS,
    outcome: ['answered', 'dismissed', 'never'],
    product: CHECKOUT_PRODUCTS,
    surface: SURFACES,
  },

  // The "where did you find us?" card (added 2026-12-06), launcher only, in an
  // install's first days. answered: they picked one source. dismissed: "Not
  // now". never: "Don't ask again".
  found_us: {
    source: FOUND_US_SOURCES,
    outcome: ['answered', 'dismissed', 'never'],
  },

  // ── The notepad ──────────────────────────────────────────────────────────
  // Added 2026-11-01: is the notepad worth more work? Who picks it over the
  // overlay, and what they do in it. Never the notes, a question or an answer.
  // Someone switched what a meeting opens, in Settings › Overlay.
  meeting_surface_set: {
    to: MEETING_SURFACES,
  },
  // At most once per action (and recipe) per phase per local day per install:
  // which parts of the notepad someone used that day, not how often. How often
  // is counted per meeting, on meeting_ended.
  notepad_used: {
    action: NOTEPAD_ACTIONS,
    recipe: NOTE_RECIPE_IDS,
    // No meeting, a meeting running, or after Stop.
    phase: ['idle', 'live', 'ended'],
  },
})

export const FUNNEL_EVENT_NAMES = Object.freeze(Object.keys(FUNNEL_CATALOG))

/** Largest integer any 'int' property may carry. Minutes in ~19 years. */
export const FUNNEL_INT_MAX = 10_000_000

/**
 * Check one event's properties against the catalogue.
 *
 * Returns { ok: true, props } with exactly the allowed keys, or
 * { ok: false, error }. An unknown key is a rejection, never a strip: silently
 * dropping a field hides the bug that sent it.
 */
export function checkFunnelProps(eventType, props) {
  const spec = FUNNEL_CATALOG[eventType]
  if (!spec || !Object.prototype.hasOwnProperty.call(FUNNEL_CATALOG, eventType)) {
    return { ok: false, error: 'event_type' }
  }
  if (props === undefined || props === null) return { ok: true, props: {} }
  if (typeof props !== 'object' || Array.isArray(props)) return { ok: false, error: 'props_not_object' }
  const out = {}
  for (const key of Object.keys(props)) {
    if (!Object.prototype.hasOwnProperty.call(spec, key)) return { ok: false, error: `unknown_prop:${key.slice(0, 32)}` }
    const rule = spec[key]
    const v = props[key]
    if (rule === INT) {
      if (!Number.isInteger(v) || v < 0 || v > FUNNEL_INT_MAX) return { ok: false, error: `bad_prop:${key}` }
    } else if (rule === BOOL) {
      if (typeof v !== 'boolean') return { ok: false, error: `bad_prop:${key}` }
    } else if (!(typeof v === 'string' && rule.includes(v))) {
      return { ok: false, error: `bad_prop:${key}` }
    }
    out[key] = v
  }
  return { ok: true, props: out }
}
