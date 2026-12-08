// Auto Answer in one meeting, for meeting_ended (2026-12-09).
//
// Why: Auto Answer was measured only for licensed installs (the Pro usage
// rows), and the on-device model's decisions only in a local file. Trial and
// free users, who can run Auto Answer too, were invisible, and nothing counted
// the questions it missed. meeting_ended reaches every install, so these
// counts ride on it.
//
// What a meeting reports, all counts plus two fixed lists:
//   aa_mode              the active mode's template, '-' written '_' ('custom' for a user mode, 'none')
//   aa_model             the on-device model build installed: 'int8', 'q4', 'none' (judge only), 'other'
//   aa_candidates        questions Auto Answer considered
//   aa_answers           automatic answers it started
//   aa_shown             of those, how many showed a first word
//   aa_kept              no manual press within FEEDBACK_WINDOW_MS of it
//   aa_superseded        a manual press within that window: the user wanted another answer
//   aa_replaced          the next automatic answer started inside the window, with no press
//   aa_missed            a manual press while Auto Answer was on, with no automatic answer
//                        and no other press in the window before it: the user had to ask
//                        for what it stayed silent on (a run of presses counts once)
//   aa_judge_failed      judge timeouts and errors
//   aa_on_device_answer  questions the on-device model decided alone: answer
//   aa_on_device_quiet   questions the on-device model decided alone: silent or wait
//   aa_escalated         questions it passed to the judge
// An answer still in its window when the meeting ended is in aa_answers only.
// Sent only for a meeting in which Auto Answer considered a question or missed one.
// Never the question, the answer or a mode's name.
//
// Success, as natively-api's scripts/auto-answer-report.mjs reads it:
//   (kept + replaced) / (kept + replaced + superseded + missed)
// A behaviour measure (the user did not have to step in), not a check that the
// answer was right.
//
// Pure: no electron, no clock of its own (callers pass `now`).

import { AUTO_ANSWER_MODES, AUTO_ANSWER_MODELS } from './funnelCatalog.mjs';

/** SimpleAutoAnswer's FEEDBACK_WINDOW_MS: a manual press this soon after an automatic answer supersedes it. */
export const AA_FEEDBACK_WINDOW_MS = 20_000;

/** The built-in mode templates, plus custom and none: the catalogue's list, so the two never drift. */
export const AA_MODES = AUTO_ANSWER_MODES;
/** The on-device model builds: the catalogue's list. */
export const AA_MODELS = AUTO_ANSWER_MODELS;

const COUNT_KEYS = /** @type {const} */ ([
  'candidates', 'answers', 'shown', 'kept', 'superseded', 'replaced', 'missed', 'judgeFailed',
  'onDeviceAnswer', 'onDeviceQuiet', 'escalated',
]);

/** @param {unknown} mode the mode label: a template id, or 'custom:<template>' for a user mode */
export function aaModeOf(mode) {
  if (typeof mode !== 'string' || mode === '') return 'none';
  if (mode.startsWith('custom:')) return 'custom';
  // Template ids use '-'; catalogue values may not.
  const id = mode.replace(/-/g, '_');
  return /** @type {readonly string[]} */ (AA_MODES).includes(id) ? id : 'custom';
}

/** @param {unknown} variant the installed model's variant (deciderModelInstaller status), or null when none is installed */
export function aaModelOf(variant) {
  if (variant === null || variant === undefined || variant === '') return 'none';
  return variant === 'int8' || variant === 'q4' ? variant : 'other';
}

export class AutoAnswerMeeting {
  constructor() { this.reset(); }

  /** A meeting started (or ended): every count back to zero. */
  reset() {
    /** @type {Record<typeof COUNT_KEYS[number], number>} */
    this.counts = Object.fromEntries(COUNT_KEYS.map((k) => [k, 0]));
    /** @type {Set<string>} candidates seen and not yet decided */
    this.open = new Set();
    /** @type {string | null} the automatic answer whose feedback window is open */
    this.openAnswer = null;
    /** @type {number | null} when the last automatic answer started */
    this.lastAutoAt = null;
    /** @type {number | null} when the last manual press was */
    this.lastPressAt = null;
    this.awaitingFirstWord = false;
    /** @type {string} */
    this.mode = 'none';
    /** @type {string | null} set at the meeting's first candidate */
    this.model = null;
  }

  /**
   * One Auto Answer engine telemetry event (AutoAnswerTelemetryEvent). Never throws.
   * @param {{ name?: string, questionId?: string, judgeOutcome?: string, action?: string, feedback?: string }} e
   * @param {number} now
   * @param {{ mode?: unknown, model?: unknown }} [ctx] for a candidate: the active mode label, and the installed
   *   model variant or a function giving it (called once per meeting: it reads the disk)
   */
  engineEvent(e, now, ctx) {
    try {
      if (!e || typeof e !== 'object') return;
      const id = typeof e.questionId === 'string' ? e.questionId : null;
      switch (e.name) {
        case 'auto_answer_candidate':
          if (!id || this.open.has(id)) return;
          this.counts.candidates += 1;
          this.noteContext(ctx);
          if (this.open.size >= 64) this.open.delete(this.open.values().next().value);
          this.open.add(id);
          return;
        case 'auto_answer_judged':
          if (e.judgeOutcome === 'timeout' || e.judgeOutcome === 'error' || e.judgeOutcome === 'unparseable') this.counts.judgeFailed += 1;
          return;
        case 'auto_answer_decision':
          if (!id || e.action !== 'auto') return;
          this.open.delete(id);
          // The engine keeps one answer under feedback: a new one ends the old one's window.
          if (this.openAnswer !== null && this.openAnswer !== id) this.counts.replaced += 1;
          this.openAnswer = id;
          this.counts.answers += 1;
          this.lastAutoAt = now;
          this.awaitingFirstWord = true;
          return;
        case 'auto_answer_feedback':
          if (id === null || id !== this.openAnswer) return;
          if (e.feedback === 'kept') this.counts.kept += 1;
          else if (e.feedback === 'superseded') this.counts.superseded += 1;
          else return;
          this.openAnswer = null;
          return;
        default:
          return;
      }
    } catch { /* counting never breaks a meeting */ }
  }

  /**
   * One on-device decider decision (DeciderTelemetry). Only 'on' mode counts:
   * in shadow mode the judge decides and the model only runs beside it.
   * @param {{ decisionMode?: string, decisionBackend?: string, decisionAction?: string, escalated?: boolean }} e
   */
  deciderEvent(e) {
    try {
      if (!e || e.decisionMode !== 'on') return;
      if (e.escalated) this.counts.escalated += 1;
      else if (e.decisionBackend === 'local' && e.decisionAction === 'answer') this.counts.onDeviceAnswer += 1;
      else if (e.decisionBackend === 'local' && (e.decisionAction === 'silent' || e.decisionAction === 'wait')) this.counts.onDeviceQuiet += 1;
    } catch { /* counting never breaks a meeting */ }
  }

  /** @param {{ mode?: unknown, model?: unknown } | undefined} ctx */
  noteContext(ctx) {
    this.mode = aaModeOf(ctx?.mode);
    if (this.model === null) {
      let v = ctx?.model;
      if (typeof v === 'function') { try { v = v(); } catch { v = null; } }
      this.model = aaModelOf(v);
    }
  }

  /** Answer content reached the overlay: the first after an automatic answer is its first word. */
  answerShown() {
    if (!this.awaitingFirstWord) return;
    this.awaitingFirstWord = false;
    this.counts.shown += 1;
  }

  /** The automatic answer was discarded before it showed: it has no first word to wait for. */
  answerDiscarded() { this.awaitingFirstWord = false; }

  /**
   * A manual What to answer press. Soon after an automatic answer it supersedes
   * that answer (the engine reports it); soon after another press it is the
   * same ask again; otherwise, with Auto Answer on, it is a question Auto
   * Answer missed.
   * @param {number} now
   * @param {boolean} autoAnswerOn whether Auto Answer is on at the moment of the press
   * @param {{ mode?: unknown, model?: unknown }} [ctx] as for a candidate, used when the meeting has none yet
   */
  manualPress(now, autoAnswerOn, ctx) {
    try {
      this.awaitingFirstWord = false;
      const prevPress = this.lastPressAt;
      this.lastPressAt = now;
      if (autoAnswerOn !== true) return;
      if (this.lastAutoAt !== null && now - this.lastAutoAt <= AA_FEEDBACK_WINDOW_MS) return;
      if (prevPress !== null && now - prevPress <= AA_FEEDBACK_WINDOW_MS) return;
      if (this.counts.candidates === 0 && this.counts.missed === 0) this.noteContext(ctx);
      this.counts.missed += 1;
    } catch { /* counting never breaks a meeting */ }
  }

  /** @returns {Record<string, number | string>} meeting_ended props, or {} when Auto Answer neither considered nor missed anything */
  props() {
    const c = this.counts;
    if (c.candidates === 0 && c.missed === 0) return {};
    return {
      aa_mode: this.mode,
      aa_model: this.model ?? 'none',
      aa_candidates: c.candidates,
      aa_answers: c.answers,
      aa_shown: c.shown,
      aa_kept: c.kept,
      aa_superseded: c.superseded,
      aa_replaced: c.replaced,
      aa_missed: c.missed,
      aa_judge_failed: c.judgeFailed,
      aa_on_device_answer: c.onDeviceAnswer,
      aa_on_device_quiet: c.onDeviceQuiet,
      aa_escalated: c.escalated,
    };
  }
}
