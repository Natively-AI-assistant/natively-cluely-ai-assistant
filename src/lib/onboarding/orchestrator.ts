/**
 * OnboardingOrchestrator — central, sequential, single-slot toaster queue.
 *
 * Replaces the prior pattern of "every toaster self-schedules with setTimeout",
 * which caused 9 toasters/popovers to fire in the first ~20s on install.
 *
 * The orchestrator owns:
 *   - A queue of pending stages (declared by stageCatalog.ts)
 *   - Counters (startupCount, totalUsageMs, turnCount)
 *   - Homepage-mounted clock (homepageMountedAt, paused on backgrounding/meeting)
 *   - Per-toaster completion / skip log (completed, skipped)
 *   - Per-toaster cooldowns (lastShownTimes)
 *   - The currently-active toaster slot (activeToasterId — single-slot invariant)
 *
 * It does NOT own:
 *   - The toaster components themselves (they live in stageCatalog.ts)
 *   - The user-state patch (premium/profile/etc.) — pushed in via emit()
 *   - The renderer — that lives in OrchestratedToasterHost.tsx
 *
 * Event-driven: events re-evaluate state changes, while a one-shot deadline
 * timer handles only the next known time-gated eligibility transition. It never
 * polls while waiting for a user or IPC event.
 */

// Explicit `.ts` extension — this directory also has a `.mjs` companion
// (persistence.mjs) so `node --test` can exercise the pure logic without a
// TS loader. Vite's default resolver tries `.mjs` before `.ts` on an
// unqualified specifier (see orchestrator.mjs's own note on this), so an
// unqualified import here would silently pull in the .mjs twin instead.
// Functionally equivalent today, but do not remove the extension — it is
// the only thing preventing a repeat of the orchestrator.mjs shadowing bug.
import { loadState, saveState } from './persistence.ts';
import { CARDS, msUntilCardAllowed } from '../cards/cardPolicy.mjs';
import type { CardId, Ledger } from '../cards/cardPolicy.mjs';
import { launchCapAllows, loadLaunchSession, saveLaunchSession } from './launchSession.mjs';
import type { LaunchSession } from './launchSession.mjs';
import type { LastCheckout } from '../../types/lastCheckout';

/** This window's sessionStorage, or null where there is none (tests) or it refuses. */
function sessionStore(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

/** Minimum gap between one card closing and the next opening (toaster policy §3.2). */
export const CARD_SPACING_MS = 60_000;

// ─── Types ────────────────────────────────────────────────────────

export type ToasterId =
  | 'permissions'
  | 'plans'
  | 'browser_extension'
  | 'profile_intelligence'
  | 'modes_manager'
  | 'trial_promo'
  | 'quiet_window'
  | 'support'
  | 'review_prompt'
  | 'natively_api_new'
  | 'natively_api_existing'
  | 'profile_ad'
  | 'jd_ad'
  | 'max_ultra'
  | 'demo_video'
  | 'purchase_reason'
  | 'found_us'
  | 'auto_answer_paid'
  | 'auto_answer_free'
  | 'server_notice'
  | 'xmas_sale'
  | 'newyear_sale';

export interface OrchestratorState {
  version: string;
  startupCount: number;
  totalUsageMs: number;
  turnCount: number;
  homepageMountedAt: number | null;
  /**
   * Captured performance.now() at the moment the app was last backgrounded
   * while the homepage was mounted. Used to freeze the homepage mount clock
   * across backgrounding — without this, `homepageMountedFor` keeps growing
   * while the user is away.
   */
  homepageFrozenAt: number | null;
  homepageCurrentlyMounted: boolean;
  appInForeground: boolean;
  meetingActive: boolean;
  queue: ToasterId[];
  completed: Record<string, number>;
  skipped: Set<string>;
  activeToasterId: ToasterId | null;
  lastShownTimes: Record<string, number>;
  /**
   * Internal revision counter that increments on every `notify()` so
   * `useSyncExternalStore` consumers detect a change. Not persisted.
   */
  __rev?: number;
}

/** What subscribers see: the state plus which card, if any, a DEV override forced. */
export interface OrchestratorSnapshot extends OrchestratorState {
  forcedToasterId: ToasterId | null;
  __rev?: number;
}

export interface UserState {
  isPremium: boolean;
  hasProfile: boolean;
  hasNativelyKey: boolean;
  hasTrialToken: boolean;
  extensionConnected: boolean;
  extensionSupported: boolean;
  permsShown: boolean;
  /** A required permission is missing and user-fixable (permissionAttentionPolicy.mjs). */
  permissionsNeedAttention: boolean;
  seenProfileOnboarding: boolean;
  seenModesOnboarding: boolean;
  activeModeSet: boolean;
  donationShouldShow: boolean;
  isV2_8_OrNewer: boolean;
  /** Has an AI route of its own (src/lib/trialPolicy.mjs hasOwnAiKey). */
  hasOwnAiKey: boolean;
  /** Licence plan: 'free' without one; 'other' for lifetime/legacy plans. */
  planTier: 'free' | 'pro' | 'max' | 'ultra' | 'unlimited' | 'other';
  hasJD: boolean;
  /** Highest Natively quota use this cycle, 0–100 (0 without a Natively key). */
  nativelyQuotaPct: number;
  /** When the current Natively quota cycle ends (ms): Max/Ultra "acted" retires until then. */
  nativelyQuotaResetsAt: number | null;
  /** How the Natively key in use is paid for; 'none' once refused, null when not known (cardInputs.mjs). */
  apiBilling: 'monthly' | 'yearly' | 'pack' | 'none' | null;
  /** The plan of the Natively key in use, by the key's own answer; null when not known. */
  apiPlan: string | null;
  /** The last checkout this install opened (main remembers it); null when none. For the purchase survey card. */
  lastCheckout: LastCheckout | null;
  /** The Auto Answer offer card waiting to show (main: auto-answer:offer); null when none. */
  autoAnswerOffer: 'paid' | 'free' | null;
  /** The server notice waiting to show (notice client, src/lib/notices/); null when none. */
  serverNotice: { campaignId: string } | null;
  /**
   * The premium ad components are in this build (src/premium/index.tsx). An
   * ad stage without its component would hold the single card slot while
   * rendering nothing, so ads only schedule when this is true.
   */
  adsAvailable: boolean;
  /**
   * premium/ is in this build (src/premium/index.tsx PREMIUM_IN_BUILD). False in
   * an unofficial build from the public repository alone, where no plan can
   * unlock Pro, so the plans card is not offered there.
   */
  premiumInBuild: boolean;
  /** The holiday sale's checkout codes are in this build (src/premium/index.tsx): without them its card could not keep its price. */
  holidaySaleAvailable: boolean;
  /** A free trial was ever claimed on this device (one per device). */
  trialClaimed: boolean;
  /** The main-process card ledger (cards:get); null until it has loaded. */
  cardLedger: Ledger | null;
  /** The Trial ended card is on screen: nothing else may open. */
  trialEndedOpen: boolean;
  /**
   * This launch began with the first-run Welcome: the permissions card may be
   * followed by one more card (launchSession.mjs). Latched for the launch.
   */
  welcomeThisLaunch: boolean;
  /**
   * A meeting failed to start for a missing permission: the permissions card
   * is the way out, so this launch's card limit does not hold it back.
   */
  permissionsRecoveryRequested: boolean;
  /**
   * Meetings saved on this device, the seeded demo meeting left out (the
   * Launcher's list, which holds the latest 50). The review card waits for
   * a few real meetings.
   */
  savedMeetingCount: number;
  /**
   * Funnel events can be sent now: main's FunnelTelemetry.isEnabled (the Usage
   * statistics switch, in a packaged build). False until main answers. The
   * "where did you find us?" card only asks when its answer can be sent.
   */
  usageStatsOn: boolean;
}

export interface Triggers {
  requiresHomepageMounted?: boolean;
  requiresHomepageDuration?: number;     // ms
  requiresStartupCount?: number;
  requiresTurnCount?: number;
  requiresTotalUsageMs?: number;
  requiresForeground?: boolean;
  requiresMeetingInactive?: boolean;
}

export interface StageConfig {
  id: ToasterId;
  order: number;                          // queue position
  triggers: Triggers;
  skipWhen?: (s: UserState) => boolean;
  onceEver?: boolean;
  cooldownMs?: (s: UserState) => number;
  reEligibility?: (s: UserState, completed: Record<string, number>) => boolean;
  /**
   * Opt-in: when reEligibility turns from false to true, take the stage out of
   * `skipped` so a persisted auto-skip cannot hide it (the permissions card).
   * Off by default so a skipped marketing card is never re-armed this way.
   */
  reopensWhenReEligible?: boolean;
  customPredicate?: (ctx: Ctx) => boolean;
  /** Other stages that must be completed OR skipped before this can fire. */
  requiresStages?: ToasterId[];
  /**
   * If true, this stage never renders a UI component — when dispatched, it is
   * immediately auto-completed (treated as `markSkipped`). Used for purely
   * gating stages (quiet_window) and "marker" stages where the actual UI is
   * triggered by separate user actions (profile_intelligence, modes_manager).
   */
  isGateOnly?: boolean;
  /**
   * The card-ledger entry this stage is (src/lib/cards/cardPolicy.mjs). A
   * stage with a card also obeys the ledger (strikes, retirement) and its
   * class rules (promo: day one and the 72 h budget; onboarding: 24 h apart).
   */
  card?: CardId;
  /**
   * Every card stage counts against one full-window card per launch
   * (launchSession.mjs). True here lets this stage show past it.
   */
  bypassesLaunchCap?: (s: UserState, ctx: Ctx) => boolean;
}

export interface Ctx {
  startupCount: number;
  totalUsageMs: number;
  turnCount: number;
  homepageMountedFor: number;             // ms, 0 if not mounted
  appInForeground: boolean;
  homepageCurrentlyMounted: boolean;
  meetingActive: boolean;
  userState: UserState;
  completed: Record<string, number>;
  skipped: ReadonlySet<string>;
  lastShownTimes: Record<string, number>;
  now: number;
  /**
   * A meeting went from active to inactive during this launch (not persisted:
   * a new launch starts without one). The review card asks after a meeting.
   */
  meetingEndedThisLaunch: boolean;
  /**
   * This launch began with the first-run Welcome (latched for the launch,
   * renderer reloads included: launchSession.mjs).
   */
  welcomeLaunch: boolean;
  /** The full-window cards this launch has shown, in order (launchSession.mjs). */
  launchShown: readonly string[];
}

export type OrchestratorEvent =
  | { type: 'launcher:mounted' }
  | { type: 'launcher:unmounted' }
  | { type: 'startup:complete' }
  | { type: 'turn:done'; surface?: 'chat' | 'meeting' | 'ask-ai' }
  | { type: 'usage:tick'; deltaMs: number }
  | { type: 'foreground:change'; isForeground: boolean }
  | { type: 'meeting:state'; isActive: boolean }
  | { type: 'user-state:change'; patch: Partial<UserState> };

type Listener = (state: OrchestratorState) => void;

// ─── UserState default ────────────────────────────────────────────

export const DEFAULT_USER_STATE: UserState = {
  isPremium: false,
  hasProfile: false,
  hasNativelyKey: false,
  hasTrialToken: false,
  extensionConnected: false,
  extensionSupported: true,
  permsShown: false,
  permissionsNeedAttention: false,
  seenProfileOnboarding: false,
  seenModesOnboarding: false,
  activeModeSet: false,
  donationShouldShow: false,
  isV2_8_OrNewer: true,
  hasOwnAiKey: false,
  planTier: 'free',
  hasJD: false,
  nativelyQuotaPct: 0,
  nativelyQuotaResetsAt: null,
  apiBilling: null,
  apiPlan: null,
  lastCheckout: null,
  autoAnswerOffer: null,
  serverNotice: null,
  adsAvailable: false,
  premiumInBuild: true,
  holidaySaleAvailable: false,
  trialClaimed: false,
  cardLedger: null,
  trialEndedOpen: false,
  welcomeThisLaunch: false,
  permissionsRecoveryRequested: false,
  savedMeetingCount: 0,
  usageStatsOn: false,
};

// ─── Orchestrator ─────────────────────────────────────────────────

export class OnboardingOrchestrator {
  private state: OrchestratorState;
  private userState: UserState = DEFAULT_USER_STATE;
  private listeners = new Set<Listener>();
  // A single one-shot deadline timer. Never use it as a recurring poll: doing
  // so needlessly wakes the renderer and can retain compositor work under
  // Windows software compositing.
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private stageConfigs: StageConfig[] = [];
  // Bumped on every notify() so useSyncExternalStore consumers see a new
  // snapshot reference and re-render. Persisted `state.version` (string) is
  // unrelated.
  private revision = 0;
  // THIS launch, kept in sessionStorage so a renderer reload in the same app
  // run keeps it (launchSession.mjs):
  //  - the toasters the user explicitly dismissed, so an explicit dismiss (the
  //    X button) is not undone on the very next frame by a still-true
  //    reEligibility predicate, which made the X appear to do nothing;
  //  - the full-window cards shown, for one card per launch.
  // Across launches the card ledger and the permissions card record decide.
  private launch: LaunchSession;
  // Card pacing for THIS launch (toaster policy §3.2): performance.now() when
  // the last rendered card closed, for the spacing.
  private lastCardClosedAt: number | null = null;
  /** A full-window card the orchestrator does not schedule (the update card) holds the slot. */
  private externalCardId: string | null = null;
  /** See Ctx.meetingEndedThisLaunch. Per launch, so never persisted. */
  private meetingEndedThisLaunch = false;

  constructor() {
    this.state = loadState();
    this.launch = loadLaunchSession(sessionStore());
  }

  private saveLaunch(): void {
    saveLaunchSession(sessionStore(), this.launch);
  }

  private isDismissedThisLaunch(id: ToasterId): boolean {
    return this.launch.dismissed.includes(id);
  }

  /** One full-window card per launch, unless the stage may pass it now. */
  private launchSlotOpen(config: StageConfig, ctx: Ctx): boolean {
    if (config.isGateOnly) return true;
    if (config.bypassesLaunchCap?.(ctx.userState, ctx)) return true;
    return launchCapAllows(this.launch, config.id);
  }

  // ─── Lifecycle ────────────────────────────────────────────────

  start(stageConfigs: StageConfig[]): void {
    if (this.running) return;
    this.running = true;

    // Sort configs by `order` and seed the queue
    this.stageConfigs = [...stageConfigs].sort((a, b) => a.order - b.order);

    // A user-state push can land before start() (App.tsx starts after an async
    // import; the permission check is an async IPC call). Replay its un-skips
    // against the launch baseline so arrival order does not matter.
    this.unskipOnReEligibility(DEFAULT_USER_STATE, this.userState);

    // The queue always follows the catalog. It used to be built only when
    // empty, so a queue persisted by an older build never picked up stages
    // added since (the toaster-policy ad stages) and kept ones removed since.
    // Completion and skips live in `completed` / `skipped`, not in the queue,
    // so rebuilding it loses nothing.
    this.state.queue = this.stageConfigs.map(c => c.id);

    // A card's waits live in the card ledger. A skip persisted by an older
    // build (skipWhen) or by a "Not now" would otherwise hide the card for
    // good, long after its strike gap ran out.
    let unskippedCard = false;
    for (const c of this.stageConfigs) {
      if (c.card && this.state.skipped.delete(c.id)) unskippedCard = true;
    }
    if (unskippedCard) console.log('[Orchestrator] cleared persisted skips for card stages');

    // Bump startup count on first start per session
    if (!this._sessionStartTracked) {
      this._sessionStartTracked = true;
      this.emit({ type: 'startup:complete' });
    }

    this.persist();
    this.ensureDraining();
  }

  stop(): void {
    this.running = false;
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private _sessionStartTracked = false;

  // ─── Pub/sub ──────────────────────────────────────────────────

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    // Push current state synchronously
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  // CRITICAL FIX (audit round 2): cache the snapshot object so React's
  // `useSyncExternalStore` sees a referentially-stable value when nothing has
  // changed. Without caching, every internal `getSnapshot()` call returned a
  // fresh object, React's `Object.is` check saw a "change" on every poll, and
  // the host re-rendered forever — causing "Maximum update depth exceeded".
  // The bug lived in the orchestrator's own .mjs shim's comment history
  // (cf6a2f9) and was reintroduced by the round-1 revision-counter fix.
  // Cache key: revision counter (monotonically incremented by notify()).
  private cachedSnapshot: OrchestratorSnapshot | null = null
  private cachedRevision = -1

  /** The card a DEV override forced into the slot (never persisted). */
  private forcedToasterId: ToasterId | null = null;

  getSnapshot(): OrchestratorSnapshot {
    if (this.cachedRevision !== this.revision || !this.cachedSnapshot) {
      this.cachedSnapshot = { ...this.state, forcedToasterId: this.forcedToasterId, __rev: this.revision }
      this.cachedRevision = this.revision
    }
    return this.cachedSnapshot
  }

  private notify(): void {
    this.revision++;
    this.listeners.forEach(l => l(this.state))
    // A state change can remove a prerequisite or move the earliest deadline
    // sooner. Replace (rather than retain) a stale future deadline so skips and
    // newly-eligible stages are dispatched promptly; waiting for another event
    // still leaves no timer.
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
    this.ensureDraining();
  }

  // ─── Event bus ────────────────────────────────────────────────

  emit(event: OrchestratorEvent): void {
    switch (event.type) {
      case 'launcher:mounted':
        if (!this.state.homepageCurrentlyMounted) {
          this.state.homepageCurrentlyMounted = true;
          this.state.homepageMountedAt = performance.now();
          this.state.homepageFrozenAt = null;
          // Note: NOT persisted. homepageMountedAt uses performance.now()
          // which is per-process; persisting it across launches produces a
          // stale negative diff and breaks every duration trigger.
        }
        break;

      case 'launcher:unmounted':
        if (this.state.homepageCurrentlyMounted) {
          this.state.homepageCurrentlyMounted = false;
          this.state.homepageMountedAt = null;
          this.state.homepageFrozenAt = null;
          // Same: not persisted.
        }
        break;

      case 'startup:complete':
        this.state.startupCount += 1;
        this.persist();
        break;

      case 'turn:done':
        this.state.turnCount += 1;
        this.persist();
        break;

      case 'usage:tick':
        this.state.totalUsageMs += event.deltaMs;
        this.persist();
        break;

      case 'foreground:change':
        this.state.appInForeground = event.isForeground;
        if (!event.isForeground && this.state.homepageCurrentlyMounted && this.state.homepageMountedAt != null) {
          // Backgrounding while homepage mounted — freeze the clock.
          // Capture the elapsed time as of freeze; reset mountedAt so buildCtx
          // returns 0. On resume, restore mountedAt to (now - frozenElapsed).
          const elapsed = performance.now() - this.state.homepageMountedAt;
          this.state.homepageFrozenAt = elapsed;
          this.state.homepageMountedAt = null;
        } else if (event.isForeground && this.state.homepageFrozenAt != null) {
          // Resume — restore the clock. BuildCtx computes `now - mountedAt`,
          // so we set mountedAt to (now - frozenAt) to preserve elapsed time.
          this.state.homepageMountedAt = performance.now() - this.state.homepageFrozenAt;
          this.state.homepageFrozenAt = null;
        }
        this.notify();
        break;

      case 'meeting:state':
        if (this.state.meetingActive && !event.isActive) this.meetingEndedThisLaunch = true;
        this.state.meetingActive = event.isActive;
        this.persist();
        break;

      case 'user-state:change':
        this.applyUserState(event.patch);
        break;

    }
    this.notify();
  }

  // ─── Deadline scheduler ───────────────────────────────────────
  //
  // NATIVE-LEAK FIX (2026-07-10, refined 2026-07-13): this originally used a
  // self-perpetuating requestAnimationFrame loop (scheduleTick → rAF → tick →
  // scheduleTick) that rescheduled EVERY FRAME (~60fps) for the entire
  // lifetime of the launcher window, regardless of whether there was any
  // pending onboarding work. A never-idling rAF keeps Chromium's compositor
  // permanently in the "BeginFrame pending" state, so it produces a real
  // frame every vsync and never enters the idle path that reclaims raster
  // tiles. Combined with the launcher's `repeat: Infinity` toaster
  // animations, under SOFTWARE compositing (Windows 10, macOS-27
  // GPU-fallback) that drove unbounded PartitionAlloc raster-tile churn — a
  // native (non-V8) memory leak that grew RSS to multiple GB with a flat JS
  // heap and OOM-froze the app / crashed the renderer in fontations_ffi.
  // Confirmed by per-day git bisect: introduced by the orchestrator
  // (cf6a2f9, 2026-07-04), absent at 8836b40 (2026-07-03).
  //
  // Replacing rAF with a one-second recursive setTimeout was still
  // insufficient: a pending stage kept the launcher waking forever even
  // while no state could change. A copied real-profile dev run reproduced
  // the same ~70 MB/s native renderer growth with every modal hidden, while
  // disabling only orch.start() remained flat.
  //
  // Schedule only the next *known time deadline*. All non-time eligibility
  // inputs (foreground, homepage mount, user-state, turns, usage, dependencies
  // and custom predicates) arrive through emit()/setUserState(), whose notify()
  // call re-arms this scheduler. Once a toaster is active there is deliberately
  // no timer: its dismiss/skip event is the next meaningful state transition.
  private static readonly MAX_TIMEOUT_MS = 2_147_483_647;

  /** Lazily schedule the next eligibility deadline, if one is knowable. */
  private ensureDraining(): void {
    if (!this.running || this.tickTimer !== null) return;
    const delayMs = this.nextEvaluationDelayMs();
    if (delayMs === null) return;
    this.tickTimer = setTimeout(() => {
      this.tickTimer = null;
      this.tick();
    }, Math.min(delayMs, OnboardingOrchestrator.MAX_TIMEOUT_MS));
  }

  private tick(): void {
    if (!this.running || !this.shouldEvaluate()) return;
    this.evaluateAndDispatch();
    // evaluateAndDispatch may have skipped gate stages or found a later
    // time-gated stage. Recompute once; never turn this into a polling loop.
    this.ensureDraining();
  }

  /**
   * Return milliseconds until the earliest stage whose only unmet condition is
   * a clock-based trigger, or 0 when a stage can be evaluated immediately.
   * Return null when a user/event transition is required instead of polling.
   */
  private nextEvaluationDelayMs(): number | null {
    if (!this.shouldEvaluate()) return null;

    const ctx = this.buildCtx();
    let nextDelay: number | null = null;
    const consider = (delay: number) => {
      const bounded = Math.max(0, Math.ceil(delay));
      nextDelay = nextDelay === null ? bounded : Math.min(nextDelay, bounded);
    };

    for (const id of this.state.queue) {
      const config = this.stageConfigs.find(c => c.id === id);
      if (!config || this.state.skipped.has(id) || this.isDismissedThisLaunch(id)) continue;
      if (this.externalCardId !== null && !this.saysWhyNoMeeting(id)) continue;

      // A hard skip is progress that evaluateAndDispatch can make immediately.
      if (config.skipWhen?.(ctx.userState)) {
        consider(0);
        continue;
      }

      // Match shouldShowToaster(): completion only suppresses once-ever stages.
      // Cooldown/re-eligibility stages must still contribute their next deadline
      // or they can become eligible after an otherwise idle session with no timer
      // left to dispatch them.
      if (config.onceEver && ctx.completed[id] && !config.reEligibility?.(ctx.userState, ctx.completed)) continue;
      if (config.requiresStages?.some(dep => !ctx.completed[dep] && !ctx.skipped.has(dep))) continue;
      // This launch already had its card: nothing to wait for until the next.
      if (!this.launchSlotOpen(config, ctx)) continue;

      const triggers = config.triggers;
      // These values cannot become true merely by waiting, so wait for their
      // event instead of keeping the renderer on a timer.
      if (
        (triggers.requiresStartupCount != null && ctx.startupCount < triggers.requiresStartupCount) ||
        (triggers.requiresTurnCount != null && ctx.turnCount < triggers.requiresTurnCount) ||
        (triggers.requiresTotalUsageMs != null && ctx.totalUsageMs < triggers.requiresTotalUsageMs) ||
        (config.customPredicate && !config.customPredicate(ctx))
      ) continue;

      let delay = 0;
      if (config.card) {
        const wait = this.cardWaitMs(config.card, ctx);
        if (wait === null) continue; // not this launch, or waiting for the ledger (an event re-arms)
        delay = Math.max(delay, wait);
      }
      if (!config.isGateOnly && !this.saysWhyNoMeeting(id)) delay = Math.max(delay, this.spacingRemainingMs());
      if (triggers.requiresHomepageDuration != null) {
        delay = Math.max(delay, triggers.requiresHomepageDuration - ctx.homepageMountedFor);
      }
      const cooldownMs = config.cooldownMs?.(ctx.userState) ?? 0;
      if (cooldownMs > 0) {
        delay = Math.max(delay, cooldownMs - (ctx.now - (ctx.lastShownTimes[id] ?? 0)));
      }
      consider(delay);
    }

    return nextDelay;
  }

  private shouldEvaluate(): boolean {
    return (
      this.state.appInForeground &&
      this.state.homepageCurrentlyMounted &&
      !this.state.meetingActive &&
      this.state.activeToasterId === null &&
      (this.externalCardId === null || this.saysWhyNoMeeting('permissions')) &&
      !this.userState.trialEndedOpen
    );
  }

  /**
   * The user pressed Start and the microphone is refused: the permissions card is
   * all that says so. The first-run guide ("Start your first meeting") held the
   * slot, and the gap after the last card held it for a minute, while they pressed
   * Start again and again and nothing happened (2026-12-25).
   */
  private saysWhyNoMeeting(id: ToasterId): boolean {
    return id === 'permissions'
      && this.userState.permissionsRecoveryRequested && this.userState.permissionsNeedAttention
      && (this.externalCardId === null || this.externalCardId === 'first_run_guide')
      && !this.isDismissedThisLaunch(id);
  }

  private evaluateAndDispatch(): void {
    const ctx = this.buildCtx();
    let progressMade = false;
    // DEFENSE-IN-DEPTH (2026-07-19): each queued stage can legitimately make
    // progress at most once per drain (auto-skip → skipped set, or gate-complete
    // → completed), so the number of passes is bounded by the queue length. A
    // higher count means a stage is re-transitioning every pass — the signature
    // of a mis-configured gate-only stage (e.g. isGateOnly without onceEver),
    // which turns this into a synchronous infinite loop that pegs the renderer
    // main thread and OOM-crashes it (the quiet_window regression). Bound the
    // loop so a bad config degrades to "one toaster skipped" instead of a hang.
    const maxPasses = this.state.queue.length + 2;
    let passes = 0;
    do {
      if (++passes > maxPasses) {
        // eslint-disable-next-line no-console
        console.error(
          `[orchestrator] evaluateAndDispatch drain exceeded ${maxPasses} passes — ` +
          `aborting to avoid a synchronous hang. A gate-only stage is likely ` +
          `re-completing every pass (missing onceEver?). queue=${JSON.stringify(this.state.queue)}`,
        );
        break;
      }
      progressMade = false;
      for (const id of this.state.queue) {
        const config = this.stageConfigs.find(c => c.id === id);
        if (!config || (this.externalCardId !== null && !this.saysWhyNoMeeting(id))) continue;

        // Auto-skip: if skipWhen returns true, mark the stage as skipped so
        // downstream requiresStages are unblocked.
        if (config.skipWhen?.(ctx.userState) && !this.state.skipped.has(id)) {
          this.state.skipped.add(id);
          this.persist();
          progressMade = true;
          continue;
        }

        if (this.shouldShowToaster(id, ctx, config)) {
          // Gate-only stages auto-complete when they would dispatch. They
          // never render UI; their only purpose is to gate downstream stages.
          if (config.isGateOnly) {
            this.completeToaster(id, false);
            progressMade = true;
            continue;
          }
          this.state.activeToasterId = id;
          this.state.lastShownTimes[id] = ctx.now;
          this.launch.shown.push(id);
          this.saveLaunch();
          this.persist();
          this.notify();
          return; // single-slot invariant
        }
      }
    } while (progressMade && !this.state.activeToasterId);
  }

  // ─── Decision engine ──────────────────────────────────────────

  shouldShowToaster(id: ToasterId, ctx: Ctx, config: StageConfig): boolean {
    // 0. Explicitly dismissed this launch — never re-raise until the next.
    if (this.isDismissedThisLaunch(id)) return false;

    // 1. Hard skip — user-state
    if (config.skipWhen?.(ctx.userState)) return false;

    // 2. Already done forever (onceEver + completed and not re-eligible)
    if (config.onceEver && ctx.completed[id] && !config.reEligibility?.(ctx.userState, ctx.completed)) {
      return false;
    }

    // 3. Cooldown
    const lastShown = ctx.lastShownTimes[id] ?? 0;
    const cooldownMs = config.cooldownMs ? config.cooldownMs(ctx.userState) : 0;
    if (cooldownMs > 0 && ctx.now - lastShown < cooldownMs) return false;

    // 4. Prerequisites — every required stage must be completed OR skipped
    if (config.requiresStages?.some(dep => !ctx.completed[dep] && !ctx.skipped.has(dep))) {
      return false;
    }

    // 5. Soft triggers — ALL must be satisfied
    const t = config.triggers;
    if (t.requiresHomepageMounted && !ctx.homepageCurrentlyMounted) return false;
    if (t.requiresHomepageDuration != null && ctx.homepageMountedFor < t.requiresHomepageDuration) return false;
    if (t.requiresStartupCount != null && ctx.startupCount < t.requiresStartupCount) return false;
    if (t.requiresTurnCount != null && ctx.turnCount < t.requiresTurnCount) return false;
    if (t.requiresTotalUsageMs != null && ctx.totalUsageMs < t.requiresTotalUsageMs) return false;
    if (t.requiresForeground && !ctx.appInForeground) return false;
    if (t.requiresMeetingInactive && ctx.meetingActive) return false;

    // 6. Custom predicate (e.g. DonationManager fetch outcome)
    if (config.customPredicate && !config.customPredicate(ctx)) return false;

    // 7. One full-window card per launch, spacing after the previous card,
    // and the card ledger.
    if (!this.launchSlotOpen(config, ctx)) return false;
    if (!config.isGateOnly && !this.saysWhyNoMeeting(config.id) && this.spacingRemainingMs() > 0) return false;
    if (config.card) {
      const wait = this.cardWaitMs(config.card, ctx);
      if (wait === null || wait > 0) return false;
    }

    return true;
  }

  /** ms left of the gap after the last rendered card closed (0 = none). */
  private spacingRemainingMs(): number {
    if (this.lastCardClosedAt === null) return 0;
    return Math.max(0, CARD_SPACING_MS - (performance.now() - this.lastCardClosedAt));
  }

  /**
   * ms until this card may show (0 = now), or null when it cannot: the ledger
   * has not loaded, or the card is retired. The one-card-per-launch limit is
   * launchSlotOpen's.
   */
  private cardWaitMs(card: CardId, ctx: Ctx): number | null {
    const ledger = ctx.userState.cardLedger;
    if (!ledger) return null;
    if (!CARDS[card]?.cls) return null;
    return msUntilCardAllowed(ledger, card, ctx.now);
  }

  /**
   * A full-window card this scheduler does not own (the update card,
   * UpdateBanner.tsx) asks for the slot. Once granted, no card opens until it
   * is released, and the release starts the usual spacing.
   *
   * Always refused while a card or the Trial ended card is on screen: never
   * two cards at once. Opening by itself (not `force`) is also refused for
   * the usual spacing after a card closed (closing one card never puts the
   * update card straight up) and for the whole Welcome launch, which belongs
   * to the permissions card and the one after it; the update card shows on
   * the next launch. `force` is the user expanding its corner toast: past the
   * spacing and the Welcome launch, but still never over an open card.
   *
   * It does NOT count against one card per launch (launch.shown): its own
   * rule caps it (one version, once per 7 days, updatePromptPolicy.mjs).
   * Counting it let an update that arrived under Welcome claim the slot
   * before the permissions card, which then never came.
   */
  claimExternalCard(id: string, { force = false }: { force?: boolean } = {}): boolean {
    if (this.externalCardId === id) return true;
    if (this.externalCardId !== null || this.state.activeToasterId !== null || this.userState.trialEndedOpen) return false;
    if (!force && (this.launch.welcome || this.spacingRemainingMs() > 0)) return false;
    this.externalCardId = id;
    this.notify();
    return true;
  }

  /** The external card closed: the slot is free again, after the usual spacing. */
  releaseExternalCard(id: string): void {
    if (this.externalCardId !== id) return;
    this.externalCardId = null;
    this.lastCardClosedAt = performance.now();
    this.notify();
  }

  /** The external card holding the slot, if any. */
  getExternalCard(): string | null {
    return this.externalCardId;
  }

  // ─── Toaster dismissal / skip ─────────────────────────────────

  /**
   * DEV overrides only (devOverrides.ts): put a card in the slot now, whatever
   * its rules. It is still the one card on screen (refused while another is
   * open), and it is marked forced so the host records no ledger outcome for
   * it (toaster policy spec §10). Not persisted: a crash leaves nothing behind.
   */
  forceCard(id: ToasterId): boolean {
    if (this.state.activeToasterId) return false;
    if (!this.stageConfigs.some(c => c.id === id && !c.isGateOnly)) return false;
    this.state.activeToasterId = id;
    this.forcedToasterId = id;
    this.notify();
    return true;
  }

  markDismissed(id: ToasterId): void {
    // Record the explicit dismiss for this launch so the drain loop does not
    // instantly re-raise a re-eligible stage (e.g. permissions while
    // permissionsNeedAttention is genuinely true) on the next animation frame.
    if (!this.launch.dismissed.includes(id)) {
      this.launch.dismissed.push(id);
      this.saveLaunch();
    }
    this.completeToaster(id, false);
  }

  markSkipped(id: ToasterId): void {
    this.completeToaster(id, true);
  }

  /**
   * The card closed, and something outside this launch's dismiss list decides
   * whether it comes back: the stage completes (the slot frees, the 60 s
   * spacing starts) but is NOT put in launch.dismissed. For the server notice
   * (2026-12-21): main's notice client owns its limits (per-campaign shows and
   * gaps, the global gap between notices), and its current() answers null for
   * a notice just shown, so a closed notice cannot come straight back, while
   * another campaign may still show later in the same launch.
   */
  markCompleted(id: ToasterId): void {
    this.completeToaster(id, false);
  }

  private completeToaster(id: ToasterId, explicitSkip: boolean): void {
    // Gate-only stages can be "completed" without being the active toaster
    // (they're auto-completed inside evaluateAndDispatch).
    if (this.state.activeToasterId !== id && this.state.activeToasterId !== null) return;
    if (this.forcedToasterId === id) this.forcedToasterId = null;
    const ts = Date.now();
    const cfg = this.stageConfigs.find(c => c.id === id);
    if (cfg && !cfg.isGateOnly) this.lastCardClosedAt = performance.now();
    this.state.completed[id] = ts;
    if (explicitSkip && !cfg?.card) this.state.skipped.add(id);
    this.state.activeToasterId = null;

    // Insert quiet_window after trial_promo (the 5th stage) to gate marketing.
    // Capture the current turnCount as the baseline so the predicate
    // resolves on the next 3 user turns.
    if (id === 'trial_promo') {
      this.state.completed['_turnCountAtQuietStart'] = this.state.turnCount;
      this.insertAfterCurrent('quiet_window');
    }
    this.persist();
    this.notify();
  }

  /** Inserts a stage ID at the position of the current active toaster + 1. */
  private insertAfterCurrent(id: ToasterId): void {
    // Remove any prior quiet_window instance (idempotency)
    this.state.queue = this.state.queue.filter(q => q !== id);
    // Insert after the most recently dismissed toaster, i.e. at the head
    // of the remaining queue (since the dismissed one is the activeToasterId
    // and is not in the queue — only pending stages are).
    const insertAt = this.state.queue.findIndex(q => !this.state.completed[q] && !this.state.skipped.has(q));
    if (insertAt === -1) {
      this.state.queue.push(id);
    } else {
      this.state.queue.splice(insertAt, 0, id);
    }
  }

  // ─── User state injection ─────────────────────────────────────

  setUserState(patch: Partial<UserState>): void {
    this.applyUserState(patch);
    this.notify();
  }

  /**
   * Merge a user-state patch. A persisted auto-skip must not outlive its
   * reason: when a stage's reEligibility turns from false to true (a
   * permission that broke after an earlier quiet launch), the stage leaves
   * `skipped` so the scheduler gives it a deadline again. Without this, a
   * long-time user whose other stages are all resolved never sees the card,
   * because nothing else keeps the drain loop running. Only a transition
   * un-skips, so a stage skipped while its reEligibility was already true
   * (e.g. an explicit "Not now") stays skipped.
   */
  private applyUserState(patch: Partial<UserState>): void {
    const before = this.userState;
    this.userState = { ...before, ...patch };
    this.unskipOnReEligibility(before, this.userState);
    // The Welcome launch is latched for the launch, reloads included.
    if (this.userState.welcomeThisLaunch && !this.launch.welcome) {
      this.launch.welcome = true;
      this.saveLaunch();
    }
    // A meeting failed for a missing permission (each failure sends this
    // again): the permissions card is the way out, even if the user closed it
    // earlier this launch.
    if (patch.permissionsRecoveryRequested === true && this.launch.dismissed.includes('permissions')) {
      this.launch.dismissed = this.launch.dismissed.filter((d) => d !== 'permissions');
      this.saveLaunch();
    }
    // "Trial ended" is exclusive: a card already open when it arrives leaves
    // the slot without being completed. The host then records no outcome for
    // it (interrupted), so it costs no strike and may show on a later launch.
    if (!before.trialEndedOpen && this.userState.trialEndedOpen && this.state.activeToasterId) {
      console.log('[Orchestrator] Trial ended took the slot from', this.state.activeToasterId);
      this.state.activeToasterId = null;
      this.forcedToasterId = null;
      this.persist();
    }
  }

  private unskipOnReEligibility(before: UserState, after: UserState): void {
    let unskipped = false;
    for (const config of this.stageConfigs) {
      if (!config.reopensWhenReEligible || !config.reEligibility || !this.state.skipped.has(config.id)) continue;
      if (!config.reEligibility(before, this.state.completed) && config.reEligibility(after, this.state.completed)) {
        this.state.skipped.delete(config.id);
        unskipped = true;
      }
    }
    if (unskipped) this.persist();
  }

  getUserState(): UserState {
    return this.userState;
  }

  // ─── Internals ────────────────────────────────────────────────

  private buildCtx(): Ctx {
    const homepageMountedFor =
      this.state.homepageCurrentlyMounted && this.state.homepageMountedAt != null
        ? performance.now() - this.state.homepageMountedAt
        : 0;
    return {
      startupCount: this.state.startupCount,
      totalUsageMs: this.state.totalUsageMs,
      turnCount: this.state.turnCount,
      homepageMountedFor,
      appInForeground: this.state.appInForeground,
      homepageCurrentlyMounted: this.state.homepageCurrentlyMounted,
      meetingActive: this.state.meetingActive,
      userState: this.userState,
      completed: this.state.completed,
      skipped: this.state.skipped,
      lastShownTimes: this.state.lastShownTimes,
      now: Date.now(),
      meetingEndedThisLaunch: this.meetingEndedThisLaunch,
      welcomeLaunch: this.launch.welcome,
      launchShown: [...this.launch.shown],
    };
  }

  private persist(): void {
    saveState(this.state);
  }

  // ─── Test hooks ───────────────────────────────────────────────

  _setStateForTests(state: OrchestratorState): void {
    this.state = state;
  }

  _getState(): OrchestratorState {
    return this.state;
  }
}

// ─── Singleton accessor ───────────────────────────────────────────

let singleton: OnboardingOrchestrator | null = null;

export function getOrchestrator(): OnboardingOrchestrator {
  if (!singleton) singleton = new OnboardingOrchestrator();
  return singleton;
}

export function resetOrchestratorForTests(): void {
  singleton = null;
}