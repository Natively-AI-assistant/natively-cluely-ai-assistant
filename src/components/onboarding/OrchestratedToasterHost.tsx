/**
 * OrchestratedToasterHost — single-slot renderer for the onboarding orchestrator.
 *
 * Mounted once at the App.tsx root (in the launcher render path). Reads
 * `activeToasterId` from the orchestrator state and renders exactly one toaster
 * component. Single-slot invariant is enforced by the orchestrator; this host
 * just dispatches.
 */

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
// Explicit `.ts` extension is load-bearing — see App.tsx's import of the
// same module for why (Vite resolves the sibling orchestrator.mjs test
// companion first on an unqualified specifier, silently loading a no-op
// stub whose getSnapshot() is not referentially stable and infinite-loops
// useSyncExternalStore below).
import { getOrchestrator, type OrchestratorEvent, type UserState } from '../../lib/onboarding/orchestrator.ts';
import type { ToasterId } from '../../lib/onboarding/orchestrator.ts';
import { PermissionsToaster } from './PermissionsToaster';
import { BrowserExtensionToaster } from './BrowserExtensionToaster';
import { PlansToaster } from './PlansToaster';
import { DemoVideoToaster } from './DemoVideoToaster';
import { HolidaySaleToaster } from './HolidaySaleToaster';
import { PurchaseReasonToaster, type PurchaseReasonChoice } from './PurchaseReasonToaster';
import { FoundUsToaster, type FoundUsChoice } from './FoundUsToaster';
import { SupportToaster } from '../SupportToaster';
import { ServerNoticeCard } from '../notices/ServerNoticeCard';
import { requestUpdateCard } from '../UpdateBanner';
import { noticeActionRoute } from '../../lib/notices/noticeView.mjs';
import type { NoticeButton } from '../../lib/notices/noticeSchema.mjs';
import type { RendererNotice } from '../../types/electron';
import ReviewPromptHost from '../ReviewPromptHost';
import {
  NativelyApiPromoToaster,
  ProfileFeatureToaster,
  JDAwarenessToaster,
  MaxUltraUpgradeToaster,
  AutoAnswerOfferCard,
} from '../../premium';
import { CARDS, DAY_MS } from '../../lib/cards/cardPolicy.mjs';
import { createShowingRecorder } from '../../lib/cards/outcomeLatch.mjs';
import { PURCHASE_REASON_CARD_OUTCOME, purchaseReasonProps } from '../../lib/cards/purchaseReason.mjs';
import { FOUND_US_CARD_OUTCOME, foundUsProps } from '../../lib/cards/foundUs.mjs';
import { createOrchestratorEventChannel } from '../../lib/onboarding/orchestratorEventChannel.mjs';
import { dispatchGuide } from '../guide/useGuide';

/** Why a card closed, as the card reports it: its primary action, an explicit "never", or a plain close. */
// 'after_error': the trial promo closed after our own error (network, server);
// that showing ends with no outcome, so it is no strike (spec §6 row 8).
// 'connected': the browser extension connected while its card was open, which
// retires the card (spec §6 row 9).
type CloseReason = 'acted' | 'never' | 'after_error' | 'connected' | undefined;

/** Write one card outcome to the main-process ledger (cards:record). */
function recordCard(card: string, outcome: string, meta?: { until?: number }): void {
  window.electronAPI?.cardsRecord?.(card, outcome, meta)?.catch?.(() => {});
}

interface HostProps {
  /** Open a Settings tab (ai-providers, plans, natively-api…). */
  onOpenSettings?: (tab: string) => void;
  /** Open the Profile manager (résumé / JD). */
  onOpenProfile?: () => void;
  /** The server notice to draw (App.tsx reads it from main), or null. */
  serverNotice?: RendererNotice | null;
  /** Read main's current notice again and push it into the orchestrator's user state; resolves to it. */
  refreshServerNotice?: () => Promise<RendererNotice | null>;
}

// ─── Event channel ────────────────────────────────────────────────

// Events sent before the provider mounts are kept and handed over when it
// does: the Launcher's 'launcher:mounted' arrives first in the commit that
// mounts both after Welcome (orchestratorEventChannel.mjs).
const channel = createOrchestratorEventChannel<OrchestratorEvent>();

export function emitOrchestratorEvent(e: OrchestratorEvent): void {
  channel.emit(e);
}

export function setUserState(patch: Partial<UserState>): void {
  const orch = getOrchestrator();
  orch.setUserState(patch);
}

// ─── Provider ─────────────────────────────────────────────────────

interface ProviderProps {
  children: React.ReactNode;
}

export const OrchestratorProvider: React.FC<ProviderProps> = ({ children }) => {
  const orch = getOrchestrator();
  const [activeId, setActiveId] = useState<ToasterId | null>(null);

  useEffect(() => {
    const detach = channel.attach(orch.emit.bind(orch));
    // Subscribe to state changes for the host
    const unsubscribe = orch.subscribe((state) => {
      setActiveId(state.activeToasterId);
    });

    return () => {
      detach();
      unsubscribe();
    };
  }, [orch]);

  // Hand the App's launcher/event channels through the orchestrator.
  // (Mount/unmount events come from Launcher via emitOrchestratorEvent.)
  return <>{children}</>;
};

// ─── Host ─────────────────────────────────────────────────────────

export const OrchestratedToasterHost: React.FC<HostProps> = ({ onOpenSettings, onOpenProfile, serverNotice = null, refreshServerNotice }) => {
  const orch = getOrchestrator();
  // Stable subscribe/snapshot refs — .bind() would re-allocate every render.
  const orchSubscribe = React.useCallback((cb: () => void) => orch.subscribe(cb), [orch]);
  const orchSnapshot = React.useCallback(() => orch.getSnapshot(), [orch]);
  const state = useSyncExternalStore(orchSubscribe, orchSnapshot);
  const activeId = state.activeToasterId;

  // Card ledger (toaster policy): record each showing and the first definite
  // outcome of it. A card the app takes away (unmount) records nothing.
  // A server notice is left out: main writes its ledger entry and card event
  // from notices:record (ipcHandlers.ts), so recording it here would count it twice.
  const recorder = React.useRef(createShowingRecorder(recordCard)).current;
  // A card a DEV override forced (devOverrides.ts) records nothing (spec §10).
  const forced = state.forcedToasterId === activeId;
  useEffect(() => {
    if (activeId === 'server_notice') { recorder.end(); return; }
    if (activeId && !forced && Object.prototype.hasOwnProperty.call(CARDS, activeId)) recorder.start(activeId);
    else recorder.end();
  }, [activeId, forced, recorder]);

  // Funnel: the permissions step of getting started. It is not a card in the
  // ledger, so it is reported here: shown when it comes up, completed when the
  // user closes it. A forced (dev) showing reports nothing, like the ledger.
  useEffect(() => {
    if (activeId === 'permissions' && !forced) {
      window.electronAPI?.funnelTrack?.('onboarding_stage', { stage: 'permissions', action: 'shown' })?.catch?.(() => {});
    }
  }, [activeId, forced]);

  const onDismiss = (id: ToasterId) => () => orch.markDismissed(id);
  /** Close a card, recording why: its own reason, else a plain "later". */
  const closeWith = (id: ToasterId) => (reason?: CloseReason) => {
    if (reason === 'after_error') recorder.end();
    else if (reason === 'connected') recorder.outcome('never');
    else recorder.outcome(reason ?? 'later');
    orch.markDismissed(id);
  };
  /** The Plans card closed, however: the first-run guide starts here for a
   *  brand-new user (src/lib/onboarding/firstRunGuide.mjs decides who). */
  const closePlans = (reason?: CloseReason) => {
    closeWith('plans')(reason);
    if (forced) return;
    const us = orch.getUserState();
    dispatchGuide({
      type: 'plans_closed',
      facts: {
        hasOwnAiKey: us.hasOwnAiKey,
        hasNativelyKey: us.hasNativelyKey,
        isPremium: us.isPremium,
        launchCount: us.cardLedger?.launchCount ?? 1,
      },
    });
  };
  /**
   * The purchase survey closed: one purchase_reason event for the tap, with
   * the last checkout's product and surface, then the card outcome (an answer
   * is acted, "Not now" a later, "Don't ask again" a never). A forced (dev)
   * showing sends nothing, like the ledger.
   */
  const closePurchaseReason = (choice: PurchaseReasonChoice) => {
    if (!forced) {
      const props = purchaseReasonProps(
        choice.outcome,
        orch.getUserState().lastCheckout,
        choice.outcome === 'answered' ? choice.answer : undefined,
      );
      window.electronAPI?.funnelTrack?.('purchase_reason', props)?.catch?.(() => {});
    }
    const outcome = PURCHASE_REASON_CARD_OUTCOME[choice.outcome];
    closeWith('purchase_reason')(outcome === 'later' ? undefined : outcome);
  };
  /**
   * "Where did you find us?": the tap is reported the moment it lands, before
   * the card's close animation, so nothing that takes the card away in that
   * half second (Trial ended) can lose it. One found_us event, then the card
   * outcome (an answer is acted, "Not now" a later, "Don't ask again" a
   * never; the recorder keeps the first). The card only asks while main sends
   * funnel events (foundUsEligible), so the event is not awaited. A forced
   * (dev) showing sends nothing and records nothing.
   */
  const chooseFoundUs = (choice: FoundUsChoice) => {
    if (forced) return;
    const props = foundUsProps(choice.outcome, choice.outcome === 'answered' ? choice.source : undefined);
    window.electronAPI?.funnelTrack?.('found_us', props)?.catch?.(() => {});
    recorder.outcome(FOUND_US_CARD_OUTCOME[choice.outcome]);
  };
  const openSettings = (tab: string) => {
    if (onOpenSettings) onOpenSettings(tab);
    else window.electronAPI?.openSettingsTab?.(tab);
  };

  if (!activeId) return null;

  // Development-only native-OOM bisection. Keep orchestration/state updates
  // alive but exclude every visible onboarding modal, which distinguishes the
  // host's scheduling work from the currently-active modal implementation.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('isolate') === 'no-modals') {
    return null;
  }

  switch (activeId) {
    case 'permissions':
      // Dev-only native-OOM bisection: keep the orchestrator and every later
      // stage active while excluding only the permissions card's animated,
      // backdrop-filter-heavy visual guide.
      if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('isolate') === 'permissions-toaster') {
        return null;
      }
      return (
        <PermissionsToaster
          isOpen={true}
          onDismiss={() => {
            // Write the legacy flag so future launches don't re-show on first
            // launch. A permission that later breaks (either platform) is
            // detected via checkPermissions and re-triggers via the
            // permissionsNeedAttention user-state.
            try { localStorage.setItem('natively_perms_shown_v1', '1'); } catch {}
            window.electronAPI?.onboardingSetFlag?.('permsShown', true).catch(() => {});
            // Reflect permsShown in the live orchestrator user-state *now*.
            // Without this, `permsShown` stays false in-session (it is only
            // re-read from localStorage on the next App.tsx effect / relaunch),
            // so stageCatalog's `skipWhen: permsShown && !permissionsNeedAttention` never
            // becomes true and the RAF drain loop re-raises this toaster on the
            // very next frame — making the X button appear to do nothing.
            orch.setUserState({ permsShown: true });
            // Counted in main: after a close the card waits 7 days to come
            // back at launch, and after the third it stops (permissionsCardPolicy.mjs).
            // Granting everything clears it at the next launch check (App.tsx).
            if (!forced) window.electronAPI?.permissionsCardRecord?.('dismissed')?.catch?.(() => {});
            if (!forced) window.electronAPI?.funnelTrack?.('onboarding_stage', { stage: 'permissions', action: 'completed' })?.catch?.(() => {});
            onDismiss('permissions')();
          }}
        />
      );

    case 'plans':
      return <PlansToaster isOpen={true} onDismiss={closePlans} onOpenPlans={() => openSettings('plans')} />;

    case 'demo_video':
      return <DemoVideoToaster isOpen={true} onDismiss={closeWith('demo_video')} />;

    case 'browser_extension':
      // No onSkip: a card's waits live in the card ledger, never in a skip.
      return <BrowserExtensionToaster isOpen={true} onDismiss={closeWith('browser_extension')} />;

    case 'profile_intelligence':
      // Profile intelligence is rendered by Launcher's popover when triggered
      // via the existing icon click. The orchestrator's "completion" here
      // means user has seen the settings panel; the popover itself is gone.
      return null;

    case 'modes_manager':
      // Same as profile — modes onboarding popover gone.
      return null;

    case 'trial_promo':
      // No card any more: the trial starts by itself with a meeting
      // (src/lib/trial/autoTrial.mjs). The id stays, for ledgers that hold it.
      return null;

    case 'quiet_window':
      // Internal gate — never renders a visible component.
      return null;

    case 'support':
      return (
        <SupportToaster
          isOpen={true}
          onDismiss={(reason?: CloseReason) => {
            // DonationManager still counts showings (About page, legacy
            // import); the card ledger decides when support may return.
            window.electronAPI?.markDonationToastShown?.().catch(() => {});
            closeWith('support')(reason);
          }}
        />
      );

    // ── Ads (premium components; scheduled like every other card) ──
    case 'natively_api_new':
    case 'natively_api_existing': {
      const id = activeId;
      return (
        <NativelyApiPromoToaster
          isOpen={true}
          variant={id === 'natively_api_new' ? 'new' : 'existing'}
          onDismiss={(reason?: CloseReason) => {
            // "I'll set up manually" on the new-user variant retires it and
            // goes where the keys are entered.
            if (reason === 'never' && id === 'natively_api_new') openSettings('ai-providers');
            closeWith(id)(reason);
          }}
          onOpenSettings={(tab: string) => openSettings(tab)}
        />
      );
    }

    case 'profile_ad':
      return (
        <ProfileFeatureToaster
          isOpen={true}
          onDismiss={closeWith('profile_ad')}
          onSetupProfile={() => onOpenProfile?.()}
        />
      );

    case 'jd_ad':
      return (
        <JDAwarenessToaster
          isOpen={true}
          onDismiss={closeWith('jd_ad')}
          onSetupJD={() => onOpenProfile?.()}
        />
      );

    case 'max_ultra':
      return (
        <MaxUltraUpgradeToaster
          isOpen={true}
          onDismiss={(reason?: CloseReason) => {
            if (reason === 'acted') {
              // Retired for this billing cycle only: back next cycle if the
              // user is near the limit again. 30 days when the cycle end is unknown.
              const until = orch.getUserState().nativelyQuotaResetsAt ?? Date.now() + 30 * DAY_MS;
              recorder.outcome('acted', { until });
            }
            closeWith('max_ultra')(reason);
          }}
          onUpgrade={() => openSettings('plans')}
        />
      );

    // The holiday sale (2026-12-24): one card, dressed for the season the stage names.
    case 'xmas_sale':
    case 'newyear_sale':
      return (
        <HolidaySaleToaster
          key={activeId}
          isOpen={true}
          sale={activeId === 'xmas_sale' ? 'christmas' : 'newyear'}
          hasNativelyKey={orch.getUserState().hasNativelyKey}
          onDismiss={closeWith(activeId)}
        />
      );

    case 'purchase_reason':
      return <PurchaseReasonToaster isOpen={true} onClose={closePurchaseReason} />;

    // The Auto Answer offer (2026-12-13): the card records consent in main, only from its main
    // button; here only the ledger outcome. A forced (dev) showing still calls main, which
    // refuses unless an offer is really waiting.
    case 'auto_answer_paid':
    case 'auto_answer_free':
      return (
        <AutoAnswerOfferCard
          key={activeId}
          kind={activeId === 'auto_answer_paid' ? 'paid' : 'free'}
          onClose={closeWith(activeId)}
          onUpgrade={() => openSettings('plans')}
        />
      );

    case 'found_us':
      return <FoundUsToaster isOpen={true} onChoice={chooseFoundUs} onClose={onDismiss('found_us')} />;

    case 'server_notice':
      return (
        <ServerNoticeSlot
          notice={serverNotice}
          forced={forced}
          refreshServerNotice={refreshServerNotice}
          openSettings={openSettings}
        />
      );

    case 'review_prompt':
      return (
        <ReviewPromptHost
          isOpen={true}
          paused={false}
          onOutcome={(o) => recorder.outcome(o)}
          onClose={closeWith('review_prompt')}
        />
      );

    default:
      return null;
  }
};
// ─── Server notice ────────────────────────────────────────────────

/**
 * One notice event to main (notices:record), with the version that was drawn
 * (main counts it against that version even if an edit arrived meanwhile). A
 * forced (dev) showing sends nothing, like the ledger.
 */
function recordNotice(forced: boolean, drawn: RendererNotice, event: 'shown' | 'clicked' | 'closed' | 'render_failed', meta?: { buttonId: string }): void {
  if (forced) return;
  window.electronAPI?.noticesRecord?.(drawn.campaignId, event, { ...meta, version: drawn.version })?.catch?.(() => {});
}

/**
 * The server notice while the orchestrator has 'server_notice' active
 * (2026-12-20). Draws only the campaign the orchestrator was told about: any
 * other (or none) is read from main again first, and if main has nothing the
 * card is done. Every way out closes the card first (the genie), then
 * completes it in the orchestrator, carries out the button and asks main for
 * the next notice.
 *
 * Completed, not dismissed for the launch (2026-12-21): main's notice client
 * owns the limits. It recorded the showing (shown, at onShown) before any close,
 * so its current() answers null for this notice from then on (the per-campaign
 * limit, and the global gap for a live campaign), and the refresh below empties
 * serverNotice well inside the orchestrator's 60 s spacing. A later campaign
 * may then still show in the same launch. A forced (dev) showing records
 * nothing in main, so it alone is dismissed for the launch.
 */
const ServerNoticeSlot: React.FC<{
  notice: RendererNotice | null;
  forced: boolean;
  refreshServerNotice?: () => Promise<RendererNotice | null>;
  openSettings: (tab: string) => void;
}> = ({ notice, forced, refreshServerNotice, openSettings }) => {
  const orch = getOrchestrator();
  const [open, setOpen] = useState(true);
  const afterCloseRef = useRef<(() => void) | null>(null);
  const shownRef = useRef<string | null>(null);
  const failedRef = useRef<string | null>(null);
  const triedRefreshRef = useRef(false);

  const wanted = orch.getUserState().serverNotice?.campaignId ?? null;
  const stale = notice === null || wanted === null || notice.campaignId !== wanted;

  // The notice this showing draws, fixed once drawn: a click records at once,
  // main may retire the campaign and App reads the next one while the card is
  // still closing, and swapping or dropping it then would cut the close short
  // (and with it the button's action, which runs once the close has played).
  const pinnedRef = useRef<RendererNotice | null>(null);
  if (pinnedRef.current === null && !stale) pinnedRef.current = notice;
  const drawn = pinnedRef.current;

  const finish = () => {
    if (forced) orch.markDismissed('server_notice');
    else orch.markCompleted('server_notice');
    void refreshServerNotice?.();
  };

  // Never draw a stale notice: read main's current one first. Nothing there
  // (or still not the one asked for after a second read) ends the showing.
  useEffect(() => {
    if (drawn !== null || !stale) return;
    let live = true;
    const second = triedRefreshRef.current;
    triedRefreshRef.current = true;
    Promise.resolve(refreshServerNotice?.() ?? null)
      .catch(() => null)
      .then((n) => {
        if (!live) return;
        // Main has nothing: serverNotice is empty now, so the stage cannot
        // come back until main holds a notice again.
        if (!n) orch.markCompleted('server_notice');
        // Still not the notice asked for after a second read: something is
        // out of step, so it waits for the next launch rather than loop.
        else if (second) orch.markDismissed('server_notice');
      });
    return () => { live = false; };
  }, [drawn, stale, notice?.campaignId, wanted, refreshServerNotice, orch]);

  if (drawn === null) return null;
  const campaignId = drawn.campaignId;

  const closeThen = (after: () => void): boolean => {
    if (afterCloseRef.current) return false;
    afterCloseRef.current = after;
    setOpen(false);
    return true;
  };

  const onAction = (button: NoticeButton) => {
    const route = noticeActionRoute(button.action);
    // A `dismiss` button ("Not now") is the X with a label: it only closes,
    // and is recorded as closed (naming the button), not as a click.
    if (route?.kind === 'dismiss') {
      if (closeThen(() => {})) recordNotice(forced, drawn, 'closed', { buttonId: button.id });
      return;
    }
    const started = closeThen(() => {
      if (route?.kind === 'url') {
        window.electronAPI?.openExternal?.(route.url, { surface: 'server_notice' })?.catch?.(() => {});
      } else if (route?.kind === 'settings') {
        openSettings(route.tab);
      } else if (route?.kind === 'update') {
        // No release (or no answer): Settings > About, where "Check for updates" lives.
        requestUpdateCard(() => openSettings('about'));
      }
    });
    if (started) recordNotice(forced, drawn, 'clicked', { buttonId: button.id });
  };

  const onClose = () => {
    if (closeThen(() => {})) recordNotice(forced, drawn, 'closed');
  };

  return (
    <ServerNoticeCard
      key={campaignId}
      open={open}
      notice={drawn}
      onAction={onAction}
      onClose={onClose}
      onShown={() => {
        if (shownRef.current === campaignId) return;
        shownRef.current = campaignId;
        recordNotice(forced, drawn, 'shown');
      }}
      onClosed={() => {
        const after = afterCloseRef.current;
        afterCloseRef.current = null;
        finish();
        after?.();
      }}
      onRenderFailed={(error) => {
        if (failedRef.current === campaignId) return;
        failedRef.current = campaignId;
        console.warn('[Notices] not drawn:', error);
        recordNotice(forced, drawn, 'render_failed');
        finish();
      }}
    />
  );
};
