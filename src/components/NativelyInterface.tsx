import { animate, AnimatePresence, motion, motionValue, useMotionValue, useTransform } from 'framer-motion';
import {
  ArrowRight,
  ArrowDown,
  BookOpen,
  ChevronDown,
  Code,
  Copy,
  Check,
  Clock,
  Sparkles,
  Crop,
  Globe,
  HelpCircle,
  History,
  Image,
  Keyboard,
  Lightbulb,
  List,
  KeyRound,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  MonitorOff,
  Pencil,
  Quote,
  RefreshCw,
  Repeat2,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  mergeRollingTranscriptFinal,
  rollingTranscriptWithPartial,
} from '../../electron/utils/rollingTranscriptState.ts';
import { categorizeSttError, sttConnectionCause, sttLocalModelCause } from '../lib/sttErrorMapper';
import { splitGistLine, splitGistLineStreaming, collapseBlockGaps } from '../lib/displayMarkup';
import { resumedChatMessages, resumedDirectHistory } from '../lib/resumedChat.mjs';

import type { SkillSummary } from '../types/electron';
import { copyText } from '../lib/copyText';

function SkillPicker({
  skills,
  selectedIndex,
  anchorEl,
  onSelect,
  closing = false,
}: {
  skills: SkillSummary[];
  selectedIndex: number;
  anchorEl: HTMLElement | null;
  onSelect: (s: SkillSummary) => void;
  closing?: boolean;
}) {
  const rect = anchorEl?.getBoundingClientRect();
  if (!rect) return null;
  const style: React.CSSProperties = {
    position: 'fixed',
    left: rect.left,
    bottom: window.innerHeight - rect.top + 6,
    width: rect.width,
    zIndex: 9999,
  };
  return (
    <div style={style} className={`ov-skill-picker${closing ? ' is-closing' : ''} rounded-xl border border-border-subtle bg-bg-card shadow-xl overflow-hidden max-h-48 overflow-y-auto`}>
      {skills.map((skill, i) => (
        <button
          key={skill.id}
          onMouseDown={(e) => { e.preventDefault(); onSelect(skill); }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors ${i === selectedIndex ? 'bg-accent-muted text-text-primary' : 'hover:bg-bg-subtle/50 text-text-secondary'}`}
        >
          <span className="text-[11px] font-mono text-amber-400 shrink-0">/{skill.id}</span>
          <span className="text-[11px] truncate flex-1">{skill.description}</span>
        </button>
      ))}
    </div>
  );
}

/** Must match `.ov-skill-picker.is-closing`'s transition-duration (index.css). */
const SKILL_PICKER_CLOSE_MS = 150;

/** Keeps the picker mounted for its #05 dropdown close, showing the list it had
 *  when it closed, so it fades out instead of vanishing. Reopening mid-close
 *  just drops .is-closing and the picker eases back. */
function SkillPickerLayer({
  open,
  skills,
  selectedIndex,
  anchorEl,
  onSelect,
}: {
  open: boolean;
  skills: SkillSummary[];
  selectedIndex: number;
  anchorEl: HTMLElement | null;
  onSelect: (s: SkillSummary) => void;
}) {
  const [closing, setClosing] = useState(false);
  // Adjusted during render, not in an effect: the render where `open` turns
  // false must already count as closing, or it would commit null for a frame
  // and the remount would start from the pre-open state.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    setClosing(!open);
  }
  const last = useRef({ skills, selectedIndex });
  if (open) last.current = { skills, selectedIndex };
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(false), SKILL_PICKER_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  if (!open && !closing) return null;
  return (
    <SkillPicker
      skills={last.current.skills}
      selectedIndex={last.current.selectedIndex}
      anchorEl={anchorEl}
      onSelect={onSelect}
      closing={!open}
    />
  );
}

/** Intents that show LLM answer content — pin chat panel on first stream token. */
const ANSWER_PANEL_INTENTS = new Set([
  'what_to_answer',
  'chat',
  'recap',
  'clarify',
  'follow_up_questions',
  'shorten',
]);

// Prism grammar names (from mapLanguageForPrism) are lowercase machine
// identifiers, not display-ready. Maps the common ones this app's code
// blocks actually show to their proper display casing; anything else falls
// back to capitalizing the raw grammar name.
const LANGUAGE_DISPLAY_NAMES: Record<string, string> = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  jsx: 'JSX',
  tsx: 'TSX',
  python: 'Python',
  bash: 'Bash',
  json: 'JSON',
  json5: 'JSON5',
  markup: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  sass: 'Sass',
  less: 'Less',
  sql: 'SQL',
  yaml: 'YAML',
  go: 'Go',
  rust: 'Rust',
  swift: 'Swift',
  kotlin: 'Kotlin',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
  csharp: 'C#',
  ruby: 'Ruby',
  php: 'PHP',
  markdown: 'Markdown',
  graphql: 'GraphQL',
  powershell: 'PowerShell',
  dart: 'Dart',
};
const displayLanguageName = (lang: string): string =>
  LANGUAGE_DISPLAY_NAMES[lang] || (lang ? lang[0].toUpperCase() + lang.slice(1) : '');

// Combined hover-reveal chrome for the headerless vivid-dark code block (see
// HighlightedCode / StreamingHighlightedCode) — language name + copy button
// as ONE capsule, not two independently absolute-positioned elements. The
// split-position version (label at one offset, button at another) read as
// disjointed floating chrome; grouping them into a single translucent
// surface with one hover fade gives it a calmer, more cohesive feel.
const CodeBlockChrome = ({ lang, code }: { lang: string; code: string }) => {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const handleCopy = () => {
    copyText(code).then(() => {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };
  return (
    <div
      className={`absolute top-2 right-2 z-10 flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg backdrop-blur-md opacity-0 group-hover/code:opacity-100 transition-[opacity,background-color] duration-150 ${
        copied ? 'bg-emerald-500/15' : 'bg-black/55 hover:bg-black/70'
      }`}
    >
      {lang && (
        <span
          className="ov-keep-color text-ov-10 font-mono tracking-wide pointer-events-none"
          style={{ '--ov-keep-color': VIVID_DARK_LINE_NUMBER_COLOR } as React.CSSProperties}
        >
          {displayLanguageName(lang)}
        </span>
      )}
      <button
        type="button"
        onClick={handleCopy}
        title={copied ? t('Copied') : t('Copy code')}
        aria-label={copied ? t('Copied') : t('Copy code')}
        className="relative w-5 h-5 flex items-center justify-center transition-transform duration-150 active:scale-95 text-white/70 hover:text-white/95"
      >
        {/* #09 icon swap, the same one the answer cards' copy uses. CSS, not
            framer: this sits in a block that re-renders while an answer
            streams, and framer's rAF shares the main thread with the parse.
            The colour sits on the button: the answer card recolours every
            span inside it, which turned this icon full white. */}
        <span className="t-icon-swap ov-copy-swap" data-state={copied ? 'b' : 'a'}>
          <span
            className="t-icon flex items-center justify-center"
            data-icon="a"
            aria-hidden
          >
            <Copy className="w-3.5 h-3.5" strokeWidth={2} />
          </span>
          <span className="t-icon flex items-center justify-center" data-icon="b" aria-hidden>
            <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={2.5} />
          </span>
        </span>
      </button>
    </div>
  );
};

import React, {
  startTransition as reactStartTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  collapseConsecutiveDuplicateSystemMessages,
  shouldDedupeOverlayAction,
} from '../lib/overlayActionDedup.mjs';
import { shouldDedupeManualSubmit } from '../lib/overlaySubmitDedup.mjs';
import { attachScrollFade } from '../lib/scrollFade';
import { decideScrollInterrupt } from '../lib/scrollInterruptDecision.mjs';
import {
  answerStartFollowTarget,
  answerStartHoldState,
  canScrollUp,
  detectExternalDownwardScroll,
  detectExternalUpwardScroll,
  isAutoScrollSuppressed as isAutoScrollSuppressedFor,
  isClampToBottom,
  shouldArmFromWheel,
  suppressionKeyForArm,
} from '../lib/scrollFollow.mjs';
import { decideStreamingHeightCommit } from '../lib/streamingHeightDecision.mjs';
import { mergeTranscriptChunks } from '../lib/transcriptMerge.mjs';
import { createTranscriptTailWaiter } from '../lib/answerTailWait.mjs';
import { audioWarningAction } from '../lib/audioWarningAction.mjs';
import { backspace, deleteWord, editCommand, editShortcutLetter, isWordDelete, paste, pastedText, typed } from '../lib/stealthEdit.mjs';
import {
  applyWhatToAnswerNullFeedbackMessages,
  finalizeStreamingByIntentMessages,
  prepareIntelligenceStreamPlaceholderMessages,
  discardStreamingByIntentMessages,
  closeOpenRowsMessages,
  dropEmptyRowMessages,
  dropSealedEmptyByIntentMessages,
} from '../lib/overlayMessagePersistence.mjs';
import {
  resolveCgEventTapAvailable,
  shouldBlockFocus as shouldBlockStealthFocus,
  shouldFireStealthTapStart,
} from '../lib/overlayStealthFocusGuards.mjs';
import {
  shouldEagerExpandForCodeToken,
  shouldHoldEagerCodeExpansion,
} from '../lib/overlayCodeExpansion.mjs';
import {
  // OVERLAY_RESIZE_EASE (the old drawer bezier) is intentionally NOT imported
  // here. THE TWO AXES CARRY DIFFERENT CURVES, on purpose:
  //   WIDTH  — OVERLAY_RESIZE_SPRING, the 420ms weighted spring it has always
  //            had. Also drives the panel-LEFT restore animate.
  //   HEIGHT — OVERLAY_RESIZE_TWEEN, the transitions.dev "Card resize" signature
  //            (300ms / cubic-bezier(0.22, 1, 0.36, 1)). The height axis did not
  //            animate at all before 2026-09-13; it cut.
  // Chosen by watching all the combinations play in the real overlay, not from
  // first principles — see scripts/overlay-motion/README.md.
  OVERLAY_RESIZE_DURATION_MS,
  OVERLAY_RESIZE_SPRING,
  OVERLAY_RESIZE_TWEEN,
  OVERLAY_RESIZE_TWEEN_MS,
} from '../../electron/utils/overlayResizeEasing.mjs';
import {
  decideHeightCommit,
  shouldReportTweenHeight,
} from '../lib/overlayHeightTween.mjs';
import { planResizeRelease } from '../lib/overlaySnapToAuto.mjs';
import { shouldAcceptIntelligenceIpc } from '../lib/overlayIntelligenceGeneration.mjs';
import {
  shouldUseStreamingCodeUi,
  isUnclosedCodeFencePart,
  splitStreamingCodeLines,
} from '../lib/overlayStreamingCodeUi.mjs';
import { widthDerivedScrollMax, verticalScrollCap } from '../lib/overlayScrollBudget.mjs';
import {
  OVERLAY_DEFAULT_WINDOW_WIDTH,
  clearCustomOverlaySize,
  maxWindowWidthFor,
  maxWindowHeightFor,
  collapsedWidthFor,
  collapsedWidthForRow,
  OVERLAY_PANEL_INSET,
  OVERLAY_HOVER_GATE_PAD,
  OVERLAY_HOVER_PROBE_GRACE_MS,
  defaultCollapsedPanelWidth,
  collapsedPanelForWindow,
  panelWidthForWindow,
  pinsHeightFor,
  minWindowWidthFor,
  manualHeightFloorFor,
  panelWidthFloorFor,
  releaseWindowWidthFor,
  OVERLAY_MIN_WINDOW_HEIGHT,
  computeResizeFrame,
  pointerOverPanel,
  pinnedViewportBudget,
  type OverlayResizeDirection,
} from '../lib/overlayCustomSize.mjs';
import { boundChatKey, isBoundChatKey, routeBoundChatEvent, cardsOfStoppedStreams, startedIsNewestQuestion } from '../lib/parallelChatAnswers.mjs';
import {
  answerKindOfPress, givesWayToLaterPress, isNamedPress, isOlderLiveKey, kindOfNamedLiveAnswer, olderLiveKey, pressOfOlderLiveKey, pressesOfErrorMode, showsForPresses, showsPressAnswer,
} from '../lib/overlayPressAnswers.mjs';
import { splitCodeChecks, withCodeChecks, type CodeCheck } from '../lib/codeCheckResult.mjs';
import { resolveChatStreamToken, resolveChatStreamDone, resolveLiveAnswerBatch, resolveChatStreamSurfaceError, isStaleDesktopChatEvent, shouldApplyLiveAnswerDiscard, liveAnswerDiscardKeepsThinking } from '../lib/chatStreamGuard.mjs';
import { buildDirectWhatToSayPayload } from '../lib/directAssistWhatToSayPayload.mjs';
import { directHistoryToSend } from '../lib/directAssistHistory.mjs';
import { resolveScreenshotPromptText, getScreenshotPresetPrompt } from '../lib/screenshotPrompt';
import { getKeepAnswerStartInView } from '../lib/answerStartInView';
import { chatFailureFromError, isProviderFailureSentence } from '../lib/chatFailure.mjs';
import {
  CHAT_HINTS,
  CHAT_NOTES,
  chatNoteText,
  type ChatNote,
  DIRECT_ASSIST_OPEN_PROVIDERS,
  directAssistFailureText,
  directAssistNoticeView,
  liveAnswerStopFailure,
  type DirectAssistAnswerFailure,
  type DirectAssistFallbackHop,
  type DirectAssistFallbackNotice,
} from '../lib/directAssistFailure.mjs';
import { addAttachment, revealsOverlay, withoutFormulaImages } from '../lib/attachmentTray.mjs';
import { createPendingScreenshots } from '../lib/pendingScreenshots.mjs';
import { runActiveWindowShot } from '../lib/activeWindowShot.mjs';
import { imageFilesFromDrop, overlayPasteAction } from '../lib/overlayImageDrop.mjs';
import { shouldSkipLiveRagForChatFollowUp, spokenTurnAsksAboutMeeting } from '../lib/liveRagFollowUpGate.mjs';
import {
  applyFirstStreamingToken,
  commitStreamingFlush,
  finalizeImperativeStreamMessages,
  finalizeParkedStreamRow,
  finalizeOrRestoreParkedRow,
  reopenParkedStreamRow,
  idleSealedDoneMatches,
  isParkedRowId,
  isParkedStreamToken,
  parkedRowIds,
  sealStreamingRowsExcept,
  shouldFlushPreviousStream,
  shouldParkDisplacedStream,
  updateParkedStreamRow,
} from '../lib/streamingTokenQueue.mjs';
import {
  createPacerState,
  tickPacer,
  estimateRevealDurationMs,
  INITIAL_BUFFER_MS,
  STREAM_RENDER_CONFIG,
} from '../lib/textRevealPacing.mjs';
import {
  createRevealHistory,
  resetRevealHistory,
  pushRevealSample,
  revealTimeForIndex,
  animatedTailStart,
  remainingFadeMs,
  splitIntoWordRuns,
  GIST_CHIP_FADE_MS,
  WORD_FADE_DURATION_MS,
  MAX_ANIMATED_WORDS,
  REVEAL_WORD_CLASS,
} from '../lib/textRevealAnimation.mjs';
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light';
import { oneLight as oneLightBase } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { vividDarkCodeTheme, VIVID_DARK_LINE_NUMBER_COLOR } from '../lib/codeTheme';

registerPrismLanguages();

// oneLight paints hsl(230,1%,98%) on the <pre> and <code>. customStyle only
// clears the <pre>; the <code> kept its fill, and in the streaming view (one
// inline highlighter per line) that showed as a white bar behind every line.
// The code block's own card is the background, so the theme's must go.
const oneLight = {
  ...oneLightBase,
  'code[class*="language-"]': { ...oneLightBase['code[class*="language-"]'], background: 'transparent' },
  'pre[class*="language-"]': { ...oneLightBase['pre[class*="language-"]'], background: 'transparent' },
};
// import { ModelSelector } from './ui/ModelSelector'; // REMOVED
import 'katex/dist/katex.min.css';
import DOMPurify from 'dompurify';
import { normalizeFinalizedMarkdownMath, renderStreamingMarkdown } from '../lib/streamingMarkdown';
import ReactMarkdown from 'react-markdown';
import { useT } from '../i18n';
// System-design diagram artifacts: a ```mermaid block in an answer is drawn as
// a diagram card. Mermaid itself is loaded on demand inside mermaidRenderer —
// none of these imports pull it into this chunk.
import { DiagramArtifact } from './diagram/DiagramArtifact';
import { parseFencedBlocks, createFencedBlockTracker, replaceMermaidSource, isVisualBlock, mentionsVisualTag, type FenceBlock } from '../lib/diagram/fencedBlocks.mjs';
import {
  shouldUseStreamingDiagramUi,
  hasOpeningMermaidFence,
  mayHoldMermaidFence,
  isMermaidOpeningTail,
  fastForwardDiagramReveal,
  completedDiagramCount,
  previousVersionFor,
  describeDiagramFromLead,
} from '../lib/diagram/diagramStreamUi.mjs';
import { latestDiagramInAnswer } from '../lib/diagram/activeDesign.mjs';
import { diagramTimings } from '../lib/diagram/diagramTimings.mjs';
import { useDiagramsEnabled, diagramsEnabledNow, cancelAllDiagramRepairs, warmDiagramRenderer, warmDiagramRendererOnIdle } from '../lib/diagram/diagramRuntime';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { useResolvedTheme } from '../hooks/useResolvedTheme';
import { genMessageId } from '../utils/messageId';
import { mapLanguageForPrism, isBlockCode } from '../utils/prismLanguage';
import { registerPrismLanguages } from '../utils/registerPrismLanguages';
import { useShortcuts } from '../hooks/useShortcuts';
import ClickThroughToggle from './ui/ClickThroughToggle';
import { analytics, detectProviderType, reportAnswerFailed } from '../lib/analytics/analytics.service';
import { interfaceThemeSurface, isCssOwnedInterfaceTheme, type MeetingInterfaceTheme } from '../lib/meetingInterfaceTheme';
import { isBuiltinOverlayButtonId, overlayRowOf, useOverlayButtonOrder, type BuiltinOverlayButtonId, type OverlayButtonId } from '../lib/overlayButtonOrder';
import { getOverlayCustomButton, overlayCustomReadMinutes, useOverlayCustomButtons, type OverlayCustomButtonId } from '../lib/overlayCustomButtons';
import { OVERLAY_BUTTONS, overlayButtonFace } from './overlay/overlayButtons';
import { useOverlayGuide } from './guide/OverlayGuide';
import {
  getGlassOverlayAppearance,
  getOverlayAppearance,
  OVERLAY_OPACITY_DEFAULT,
} from '../lib/overlayAppearance';
import { NegotiationCoachingCard } from '../premium';
import type { DynamicActionPayload } from '../types/electron';
import { getCodexCliModelDisplayName, gatewayModelLabel, litellmModelLabel, modelChipName } from '../utils/modelUtils';
import { getModifierSymbol, isMac, isWindows } from '../utils/platformUtils';
import { acceleratorToKeys } from '../utils/keyboardUtils';
import { DynamicActionBar } from './dynamic-actions/DynamicActionBar';
import GlassEffectLayer from './ui/GlassEffectLayer';
import { OverlayBanner, OverlayBannerButton } from './ui/OverlayBanner';
import { PageContextChip } from './overlay/PageContextChip';
import { TabPicker } from './overlay/TabPicker';
import { ModelSelectorLabel } from './ui/ModelSelectorLabel';
import { MODEL_SELECTOR_WIDTH } from './ui/modelSelectorLabelText';
import { modelSelectorGroupLabel } from './ui/modelSelectorGroups';
import { ChatHintLine, ChatNoteLine, DirectAssistNotice } from './ui/DirectAssistNotice';
import RollingTranscript from './ui/RollingTranscript';
import SwapText from './ui/SwapText';
import ScreenshotTray from './overlay/ScreenshotTray';
import ChromeFold from './overlay/ChromeFold';
import { useOverlayTrial } from './overlay/useOverlayTrial';
import { TrialChip, TrialNoticeBanner } from './overlay/TrialNotice';
import { AutoStopNoticeBanner, useMeetingAutoStopNotice } from './overlay/AutoStopNotice';
import { useAmbientChatMeeting } from './overlay/AmbientChatNotice';
import { LastTimeRecapBanner, useLastTimeRecap } from './overlay/LastTimeRecapNotice';
import type { LiveHelperAction } from '../types/assist';
import { useMeetingMute } from './overlay/useMeetingMute';
import { HeroGlassButton } from './overlay/heroGlass/HeroGlassButton';

// PERF: hoisted plugin arrays. ReactMarkdown receives `remarkPlugins` and
// `rehypePlugins` as new array literals if defined inline at the call site —
// that defeats its internal render-bailout because plugin-array identity
// changes every render. Module-scope arrays are stable forever and shared
// across every ReactMarkdown render in this component.
const REMARK_PLUGINS = [remarkGfm, remarkMath];
// Lenient KaTeX: never throw on malformed math (e.g. a stray/empty `$$` or an
// unbalanced `$`); render the offending span in error colour instead of letting
// it cascade into garbled per-character output across the whole answer.
const REHYPE_PLUGINS: any[] = [[rehypeKatex, { throwOnError: false, strict: false, errorColor: '#cc0000' }]];

import { DOM_CONTEXT_MAX_CHARS } from '../constants/domCapture';
import { isKeepOverlaySizeEnabled, subscribeKeepOverlaySize } from '../lib/overlaySizeSetting';
import { overlayTextSizeStyle, subscribeOverlayTextSize, useOverlayTextSize } from '../lib/overlayTextSize';
import {
  EMPTY_AUDIO_WARNINGS,
  audioWarningSeverity,
  clearAudioWarning,
  clearedByRebuild,
  clearedByRecovery,
  dismissShownAudioWarning,
  offerAudioWarning,
  resetAudioWarnings,
  shownAudioWarning,
  type AudioWarningState,
} from './overlay/audioWarningSlots.mjs';
import { audioBannerId, pickOverlayBanners } from './overlay/overlayBannerSlots.mjs';
import { MarkdownImage } from './MarkdownImage';
import { proStandDownCopy } from './overlay/proStandDownCopy.mjs';
import { ownKeyRefusedCopy } from './overlay/ownKeyRefusedCopy.mjs';
import { clickThroughRefusedCopy } from './overlay/clickThroughRefusedCopy.mjs';
import { forgetSettledSttOutages, sttReconnectingKey, sttStoppedKey } from './overlay/sttBannerKeys.mjs';

// ── Streaming-height headroom buffer (native OS window resize during token
// streaming) ─────────────────────────────────────────────────────────────
// Plain answer streaming (NOT the code-expansion width transition, which
// already rate-limits + dedupes its own height channel — see
// heightReportSuppressedUntilRef / HEIGHT_REPORT_INTERVAL_MS in
// startTransition) drives the ResizeObserver at up to 60fps: nearly every
// streamed token re-wraps text, so the observer can fire on almost every rAF.
// Each fire used to call reportShellSize() unconditionally, which is an
// IMMEDIATE, un-eased native setBounds() on a transparent/blurred window —
// macOS re-rasterizes the blur on every single one of those calls. Bubble
// text is `text-[15px] leading-relaxed` (line-height ≈ 24px), so the
// dominant event is a ~24px jump per wrapped line, dozens of times a second —
// the "staircase" jitter the user feels.
//
// An earlier version of this fix sprung an INTERPOLATED height toward each
// new measurement (same retarget-in-flight pattern as the `shellWidth` width
// channel). That is unsafe here and was reverted: contentRef is laid out at
// `h-fit` and rendered INSTANTLY to its full new height every frame (there is
// no CSS transition on the text reflow itself) — only the reported height was
// lagging. For the whole catch-up window the native window is SMALLER than
// the real laid-out content, which — since the footer chrome (input / model
// selector / send) sits at the bottom of contentRef, below the growing
// scroll area — means the window edge slices the footer off, not just empty
// space. verticalScrollCap (see overlayScrollBudget.mjs) exists specifically
// to prevent this class of clip; a lagging spring reintroduces it as a
// steady-state condition instead of a one-frame accident.
//
// The safe direction is the other one: the window must never be SMALLER than
// contentRef's real height, so it has to LEAD content growth, never chase it.
// driveStreamingHeight below commits `measured height + a reserved buffer` on
// every real grow, then does nothing (no native call at all) for every
// subsequent measurement that still fits inside that buffer — which, at this
// line height, covers several more wrapped lines before another native call
// is needed. Each commit is immediate (no interpolation, no rate limit is
// needed: growth events are naturally spaced out by how long it takes to
// fill the buffer), and by construction the committed height is always >=
// the real content height, so there is no clipping window, ever. The
// trade-off is a few tens of px of transient empty space below the panel
// while the buffer hasn't been fully used yet — invisible in practice (the
// window is a transparent/blurred overlay, and contentRef's own `h-fit`
// background ends exactly at the real content, not at the window edge) — and
// it collapses to the exact final height the instant streaming ends (see
// reportShellSize's sync call below).
const STREAMING_HEIGHT_GROW_BUFFER_PX = 96; // ~4 lines of headroom per forced grow

// Backstop for an action card's slot tween (requestChromeHeightMotion): the bar
// settles on the tween's own completion; this only fires if that never comes
// (the bar unmounted mid-tween), and it is generous because main-thread jank
// can stretch a 250ms tween well past its nominal end.
const CHROME_MOTION_FALLBACK_MS = 600;

// How long the ResizeObserver's own height reporting stays suppressed PAST the
// NOMINAL end of an expand/contract animation. Whichever channel is running
// drives the OS height itself meanwhile (see startTransition / the viewport
// height channel) and clears this deadline in its own onComplete, so the tail is
// a fail-safe for the case where onComplete never fires — an unmount mid-flight.
//
// IT HAS TO COVER A SPRING'S SETTLE, which is the part that is easy to get
// wrong. `visualDuration` is VISUAL: OVERLAY_RESIZE_SPRING is nominally 420ms but
// measured (ab-options-probe.mjs, "within 1px of rest") it settles at
// 600-724ms — up to ~304ms past its own duration, because a critically-damped
// spring has a long tail. A tail sized for a duration tween instead let the
// deadline expire 60-180ms BEFORE the width spring finished, handing reporting
// back to the observer mid-animation, which is exactly the per-frame native
// setBounds the suppression exists to prevent. Sized to the slower channel and
// shared: the height tween is nominally 300ms, so it just gets a longer
// fail-safe, which costs nothing because its onComplete clears the deadline.
const RESIZE_SUPPRESSION_TAIL_MS = 320;

interface Message {
  id: string;
  role: 'user' | 'system' | 'interviewer';
  text: string;
  isStreaming?: boolean;
  hasScreenshot?: boolean;
  screenshotPreview?: string;
  // Every attached screenshot's data-URL preview (screenshotPreview is the first
  // one, kept for messages created before this field existed). The chat card
  // renders these as thumbnails; without them a screenshot question showed only
  // a "Screenshot attached" text label and the user never saw what was sent.
  screenshotPreviews?: string[];
  // Synthetic user-role label pushed before a hotkey/button answer (e.g. "Recap") — excluded from LLM conversation-context building, same as a screenshot-question card.
  isQuickActionLabel?: boolean;
  // Captured browser page context consumed by THIS question (title/url from the
  // extension's capture meta). Renders a "Page attached · host — title" line on
  // the card, mirroring the "Screenshot attached" label — without it the pill
  // vanishes on use and nothing in the chat shows which page fed the answer.
  pageContext?: { title?: string; url?: string };
  // Field names Direct Assist dropped to fit the model's context window (e.g.
  // "referenceContext", "meetingTranscript") — never user content, just the
  // name. Renders a small "context trimmed" notice on the question card so an
  // incomplete-seeming answer isn't a silent mystery.
  trimmedFields?: string[];
  // Field names Direct Assist kept but REDUCED to fit (reference files
  // re-shared across the budget, meeting transcript cut back to its most
  // recent turns). Reported separately from trimmedFields because "shortened"
  // and "gone" are different things to a reader judging an answer.
  shortenedFields?: string[];
  // Set when the ladder answered with a DIFFERENT provider than the one the
  // user selected (a fallback rung fired): each provider that failed, why,
  // and — once someone has answered — who. Kept as data and worded at render
  // time by directAssistNoticeView. Providers are named the way the model
  // dropdown names them (modelSelectorGroupLabel), so the notice and the
  // picker agree on who received the request and got billed.
  fallbackNotice?: DirectAssistFallbackNotice;
  // Set when the answer failed: outright, or partway (`partial`). Data, not a
  // sentence — `text` holds one plain sentence for Copy and later context,
  // and the row draws DirectAssistNotice from this instead. The provider's
  // own words live only here, never in `text`.
  failure?: DirectAssistAnswerFailure;
  // A quiet "still working" line: a quick action was pressed again while the
  // first press is still being answered. The value is the action's key. Drawn
  // by ChatHintLine and taken away when that action ends.
  hint?: keyof typeof CHAT_HINTS;
  // A quiet note about this answer (which question a late one belongs to,
  // that it was stopped or replaced, that there is nothing to answer yet).
  // Data; drawn by ChatNoteLine. It used to be written into `text`.
  note?: ChatNote;
  isCode?: boolean;
  intent?: string;
  // Verified code execution: set when the code in this message passed N executed
  // test cases (renderer shows a small "✓ verified" badge). undefined = not (yet)
  // verified — we NEVER show the badge speculatively.
  codeVerified?: { passed: number; total: number; language: string };
  // Marks a message that was posted as a CORRECTION of an earlier wrong answer.
  isCorrection?: boolean;
  correctionNote?: string;
  isNegotiationCoaching?: boolean;
  negotiationCoachingData?: {
    tacticalNote: string;
    exactScript: string;
    showSilenceTimer: boolean;
    phase: string;
    theirOffer: number | null;
    yourTarget: number | null;
    currency: string;
  };
}

type DirectAssistSource = 'typed' | 'stt' | 'screenshot';

interface DirectAssistHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
  /** Screenshots this turn was sent with. The attachment tray is cleared the
   *  instant a turn dispatches, so without this a screenshot only ever existed
   *  for the one turn that carried it and "what was in the screenshot I sent?"
   *  two turns later reached the model as bare text. Main re-validates every
   *  path and skips the ones the screenshot queue has since unlinked. */
  imagePaths?: string[];
}

interface ActiveDirectAssistRequest {
  requestId: string;
  source: DirectAssistSource;
  currentRequest: string;
  /** Retained for the history write below, which runs after the tray is
   *  cleared and so cannot read the attachments back off component state. */
  imagePaths: string[];
  placeholderId: string;
  /** The user-role question card this request answers, so a 'start' event's
   *  trimmedFields can be stamped onto the right card. */
  userMessageId?: string;
  lastSequence: number;
  answerText: string;
  completed?: boolean;
  /** Provider the user actually selected, from the 'start' event. Kept so a
   *  later provider_switch/done can word the notice against the ORIGINAL
   *  choice even after an A -> B -> C walk overwrites who is "current". */
  originalProvider?: string;
  /** True once at least one provider_switch has fired for this request, so
   *  'done' knows whether to surface a fallback notice at all. */
  hasSwitched?: boolean;
  /** The provider the ladder last moved to. An answer that breaks off
   *  partway was being written by this one, not by the original selection. */
  switchedTo?: string;
}

type DirectAssistRendererEvent =
  | { type: 'start'; requestId: string; provider: string; model: string; trimmedFields: string[]; shortenedFields?: string[] }
  | { type: 'delta'; requestId: string; sequence: number; text: string }
  | {
      type: 'provider_switch';
      requestId: string;
      /** SNAPSHOT of the delta counter, never a slot of its own — always 0. */
      sequence: number;
      from: { provider: string; model: string };
      to: { provider: string; model: string };
      reason: string;
      status?: number;
      detail?: string;
      waitedMs: number;
      unreachable?: boolean;
    }
  | { type: 'done'; requestId: string; sequence: number; provider: string; model: string; fullText?: string }
  | {
      type: 'error';
      requestId: string;
      sequence: number;
      error: {
        code: string;
        message: string;
        retryable: boolean;
        status?: number;
        detail?: string;
        unreachable?: boolean;
        /** Every provider tried, when more than one was and none answered. */
        attempts?: Array<{
          provider: string;
          model: string;
          reason: string;
          status?: number;
          detail?: string;
          unreachable?: boolean;
          waitedMs: number;
        }>;
      };
    }
  | { type: 'cancel'; requestId: string; sequence: number };

const createDirectAssistRequestId = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `direct-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const directAssistSkillId = (request: string): string | undefined => {
  const match = request.match(/^\s*[/$]([a-z0-9][a-z0-9_-]*)(?=\s|$)/i);
  return match?.[1];
};

interface NativelyInterfaceProps {
  /** The pill's Stop ended the meeting (main already did the stopping). */
  onMeetingEnded?: () => void;
  overlayOpacity?: number;
  interfaceTheme?: MeetingInterfaceTheme;
}

const buildConversationContextFromMessages = (items: Message[]): string =>
  items
    .filter((m) => !(m.role === 'user' && (m.hasScreenshot || m.isQuickActionLabel)))
    .map(
      (m) =>
        `${m.role === 'interviewer' ? 'Interviewer' : m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`,
    )
    .slice(-20)
    .join('\n');

// PERF: HighlightedCode renders a single fenced code block. Hoisted to module
// scope and wrapped in React.memo so a parent re-render does not re-tokenize
// existing code blocks. SyntaxHighlighter (Prism) has no internal render
// bailout — without this, every streaming token re-runs Prism over every code
// block in history. The customStyle / lineNumberStyle objects are also at
// module scope so their referential identity stays stable too.
const HC_CUSTOM_STYLE = {
  margin: 0,
  borderRadius: 0,
  fontSize: 'calc(13px * var(--ov-text, 1))',
  lineHeight: '1.6',
  background: 'transparent',
  padding: '16px',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const;

interface HighlightedCodeProps {
  code: string;
  lang: string;
  isLightTheme: boolean;
  codeTheme: any;
  codeBlockClass: string;
  codeHeaderClass: string;
  codeHeaderTextClass: string;
  codeLineNumberColor: string;
  appearance: any;
  isModernTheme?: boolean;
  isGlassTheme?: boolean;
  showCodeHeader: boolean;
}

const HighlightedCode = React.memo(
  function HighlightedCode({
    code,
    lang,
    codeTheme,
    codeBlockClass,
    codeHeaderClass,
    codeHeaderTextClass,
    codeLineNumberColor,
    appearance,
    isModernTheme,
    isGlassTheme,
    showCodeHeader,
  }: HighlightedCodeProps) {
    const isSpecialTheme = isModernTheme || isGlassTheme;
    const resolved = mapLanguageForPrism(lang, code);
    return (
      <div
        className={`relative group/code my-3 rounded-xl overflow-hidden border shadow-lg ${codeBlockClass}`}
        style={isSpecialTheme ? undefined : appearance.codeBlockStyle}
      >
        {/* Minimalist Apple Header — hidden for the headerless vivid-dark
            theme, which floats a hover-reveal language tag + copy button
            over the code instead (see below). */}
        {showCodeHeader && (
          <div
            className={`px-3 py-1.5 border-b ${codeHeaderClass}`}
            style={isSpecialTheme ? undefined : appearance.codeHeaderStyle}
          >
            <span
              className={`text-ov-10 uppercase tracking-widest font-semibold font-mono ${codeHeaderTextClass}`}
            >
              {resolved || 'CODE'}
            </span>
          </div>
        )}
        {!showCodeHeader && (
          <CodeBlockChrome lang={resolved} code={code} />
        )}
        {/* No-wrap horizontal scroll: code line layout stays stable as the
                canvas grows/shrinks. Without this, wrapped lines re-flow at every
                spring tick, the block height jitters, and content below shifts.
                w-full + min-w-0 keep the inner scroller contained — a flex/grid
                child defaults to min-width:auto, which lets the <pre>'s intrinsic
                min-content width stretch the surrounding card and ultimately the
                chat viewport sideways. See MeetingDetails.tsx CodeHero for the
                same pattern. */}
        <div className="w-full min-w-0 bg-transparent overflow-x-auto">
          <SyntaxHighlighter
            language={resolved}
            style={codeTheme}
            customStyle={HC_CUSTOM_STYLE}
            wrapLongLines={false}
            showLineNumbers={true}
            lineNumberStyle={{
              minWidth: '2.5em',
              paddingRight: '1.2em',
              color: codeLineNumberColor,
              textAlign: 'right',
              fontSize: 'calc(11px * var(--ov-text, 1))',
            }}
          >
            {code}
          </SyntaxHighlighter>
        </div>
      </div>
    );
  },
  (prev, next) =>
    // codeTheme / codeBlockClass / appearance are all theme-derived; checking
    // appearance (a useMemo'd ref) covers them transitively.
    prev.code === next.code &&
    prev.lang === next.lang &&
    prev.appearance === next.appearance &&
    prev.isModernTheme === next.isModernTheme &&
    prev.isGlassTheme === next.isGlassTheme &&
    prev.showCodeHeader === next.showCodeHeader,
);

// ── Streaming code block (fixes the "flicker" + "no reveal feel" complaints
// for the ACTIVE, still-open fence only) ────────────────────────────────────
// Root cause of the flicker: HighlightedCode above hands its ENTIRE `code`
// string to one SyntaxHighlighter, and mid-stream that string is
// syntactically INCOMPLETE (an unclosed string/comment/bracket). Prism has
// to guess how to tokenize the dangling tail, gets it wrong, and then
// visibly RECOLORS the whole block the instant the real token closes a few
// ticks later — on top of literally re-tokenizing the full growing string
// from scratch on every one of the pacer's commits (React.memo can't help;
// `code` genuinely changes every tick).
//
// Fix: only ever feed Prism text that can no longer change. A line is
// "complete" the moment a newline has arrived after it — nothing about that
// line's syntax can retroactively change (the model can't rewrite text it
// already streamed). So:
//   - each completed line gets its own memoized SyntaxHighlighter instance,
//     keyed by (stable) line index — completedLines only ever grows by
//     APPENDING new lines, never mutates or reorders existing ones, so an
//     index key is safe here (unlike the outer per-fence `parts` split,
//     which can grow when a whole NEW fence starts).  Once a line is
//     rendered it never receives new props, so CodeStreamLine's memo bails
//     out and Prism never touches it again — this is also what makes the
//     per-line reveal-fade (.reveal-line-in, @starting-style) fire exactly
//     once per line, matching the premium per-word prose reveal at the same
//     granularity code actually reads at.
//   - the trailing IN-PROGRESS line (after the last newline) is rendered as
//     PLAIN monospace text, deliberately NOT run through Prism at all, since
//     it's the one line whose syntax is still incomplete by definition.
// The moment the fence closes (or the message finalizes), renderMessageText
// stops selecting this component and falls back to the static
// HighlightedCode above with the FULL, now-final code string — giving
// correct whole-block-context highlighting at rest (multi-line strings,
// block comments spanning several lines, etc., which this streaming preview
// intentionally does not attempt to get right).
const CODE_STREAM_LINE_FONT: React.CSSProperties = {
  margin: 0,
  padding: 0,
  background: 'transparent',
  display: 'inline',
  fontSize: 'calc(13px * var(--ov-text, 1))',
  lineHeight: '1.6',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  whiteSpace: 'pre',
};

// Exported (module-scope const, no behavioral change) so a dev-only
// synthetic harness (src/dev/streamingCodeHarness.tsx) can render the real
// component with the real pacer instead of re-implementing it for a visual
// check — flicker/reveal-feel/layout-jump are not tsc/unit-testable.
export const CodeStreamLine = React.memo(
  function CodeStreamLine({
    line,
    lang,
    codeTheme,
    lineNumber,
    codeLineNumberColor,
  }: {
    line: string;
    lang: string;
    codeTheme: any;
    lineNumber: number;
    codeLineNumberColor: string;
  }) {
    return (
      <div className="flex reveal-line-in">
        <span
          aria-hidden="true"
          style={{
            minWidth: '2.5em',
            paddingRight: '1.2em',
            color: codeLineNumberColor,
            textAlign: 'right',
            fontSize: 'calc(11px * var(--ov-text, 1))',
            userSelect: 'none',
            flexShrink: 0,
          }}
        >
          {lineNumber}
        </span>
        <SyntaxHighlighter
          language={lang}
          style={codeTheme}
          PreTag="span"
          CodeTag="span"
          wrapLongLines={false}
          customStyle={CODE_STREAM_LINE_FONT}
        >
          {line.length > 0 ? line : ' '}
        </SyntaxHighlighter>
      </div>
    );
  },
  (prev, next) =>
    prev.line === next.line &&
    prev.lang === next.lang &&
    prev.codeTheme === next.codeTheme &&
    prev.lineNumber === next.lineNumber &&
    prev.codeLineNumberColor === next.codeLineNumberColor,
);

interface StreamingHighlightedCodeProps extends HighlightedCodeProps {}

export const StreamingHighlightedCode = React.memo(
  function StreamingHighlightedCode({
    code,
    lang,
    codeTheme,
    codeBlockClass,
    codeHeaderClass,
    codeHeaderTextClass,
    codeLineNumberColor,
    appearance,
    isModernTheme,
    isGlassTheme,
    showCodeHeader,
  }: StreamingHighlightedCodeProps) {
    const isSpecialTheme = isModernTheme || isGlassTheme;
    const resolved = mapLanguageForPrism(lang, code);
    const { completedLines, partialLine } = splitStreamingCodeLines(code);
    return (
      <div
        className={`relative group/code my-3 rounded-xl overflow-hidden border shadow-lg ${codeBlockClass}`}
        style={isSpecialTheme ? undefined : appearance.codeBlockStyle}
      >
        {showCodeHeader && (
          <div
            className={`px-3 py-1.5 border-b ${codeHeaderClass}`}
            style={isSpecialTheme ? undefined : appearance.codeHeaderStyle}
          >
            <span
              className={`text-ov-10 uppercase tracking-widest font-semibold font-mono ${codeHeaderTextClass}`}
            >
              {resolved || 'CODE'}
            </span>
          </div>
        )}
        {!showCodeHeader && (
          <CodeBlockChrome lang={resolved} code={code} />
        )}
        {/* Outer element scrolls; the padded inner element IS the scrolled
            content (matches HighlightedCode's single-element SyntaxHighlighter,
            whose own `padding` scrolls together with the code) so a
            horizontally-scrolled view doesn't leave the gutter/first column
            pinned oddly against unpadded edges. */}
        <div className="w-full min-w-0 bg-transparent overflow-x-auto">
          <div style={{ padding: '16px' }}>
            {completedLines.map((line, i) => (
              <CodeStreamLine
                key={i}
                line={line}
                lang={resolved}
                codeTheme={codeTheme}
                lineNumber={i + 1}
                codeLineNumberColor={codeLineNumberColor}
              />
            ))}
            {/* In-progress last line: plain text, no Prism — see the block
                comment above for why. */}
            <div className="flex">
              <span
                aria-hidden="true"
                style={{
                  minWidth: '2.5em',
                  paddingRight: '1.2em',
                  color: codeLineNumberColor,
                  textAlign: 'right',
                  fontSize: 'calc(11px * var(--ov-text, 1))',
                  userSelect: 'none',
                  flexShrink: 0,
                }}
              >
                {completedLines.length + 1}
              </span>
              <span style={CODE_STREAM_LINE_FONT}>
                {partialLine}
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  },
  (prev, next) =>
    prev.code === next.code &&
    prev.lang === next.lang &&
    prev.appearance === next.appearance &&
    prev.isModernTheme === next.isModernTheme &&
    prev.isGlassTheme === next.isGlassTheme &&
    prev.showCodeHeader === next.showCodeHeader,
);

// PERF: MessageRow renders one chat-message bubble. Module-scope + React.memo
// so a parent re-render does NOT re-render every prior message — only the
// streaming row whose `msg` reference actually changed gets reconciled.
//
// The combination of (this memo) + (HighlightedCode memo) + (rAF token
// coalescing) + (hoisted ReactMarkdown components) eliminates the streaming
// re-render storm: prior messages stay structurally identical between renders
// and bail out at this boundary, preserving their entire Markdown / code-block
// subtrees including expensive Prism tokenization.
//
// Stable-identity contract for the comparator to actually fire:
//   - msg: setMessages always returns a new array, but the per-message OBJECT
//     identity is preserved for non-changing rows (the streaming-row pattern
//     does `[...prev]` then mutates only `prev.length - 1`). So === on msg
//     correctly detects "this row is unchanged."
//   - appearance: useMemo'd in parent on [overlayOpacity, isLightTheme].
//   - renderMessageText: useCallback'd in parent.
interface MessageRowProps {
  msg: Message;
  isLightTheme: boolean;
  /** Lavender: your question is the hero's lavender pill (overlay/heroGlass). */
  isLavenderTheme?: boolean;
  appearance: any;
  renderMessageText: (msg: Message) => React.ReactNode;
}
const formatProviderLabel = (provider?: string | null): string => {
  if (!provider) return 'not set';
  return provider
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

const getSttSummary = (
  userStatus: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing',
  interviewerStatus: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing',
  userProvider: string,
  interviewerProvider: string,
  notConfigured: boolean,
  userError?: string | null,
  interviewerError?: string | null,
): { label: string; tone: 'ok' | 'warn' | 'error'; detail: string } => {
  if (notConfigured) {
    return {
      label: 'STT not configured',
      tone: 'error',
      detail: 'Open Audio settings to select a provider',
    };
  }
  if (userStatus === 'failed' || interviewerStatus === 'failed') {
    const parts: string[] = [];
    if (userStatus === 'failed' && userError) parts.push(`Mic: ${userError}`);
    if (interviewerStatus === 'failed' && interviewerError) parts.push(`System: ${interviewerError}`);
    return {
      label: 'STT needs attention',
      tone: 'error',
      detail: parts.length > 0 ? parts.join(' · ') : `${formatProviderLabel(userProvider)} mic · ${formatProviderLabel(interviewerProvider)} system`,
    };
  }
  if (userStatus === 'reconnecting' || interviewerStatus === 'reconnecting') {
    return {
      label: 'STT reconnecting',
      tone: 'warn',
      detail: `${formatProviderLabel(userProvider)} mic · ${formatProviderLabel(interviewerProvider)} system`,
    };
  }
  if (userStatus === 'preparing' || interviewerStatus === 'preparing') {
    const detail = interviewerStatus === 'preparing' && interviewerError
      ? interviewerError
      : userStatus === 'preparing' && userError
      ? userError
      : `${formatProviderLabel(userProvider)} mic · ${formatProviderLabel(interviewerProvider)} system`;
    return {
      label: 'Preparing Apple Speech…',
      tone: 'warn',
      detail,
    };
  }
  if (userStatus === 'awaiting-audio' || interviewerStatus === 'awaiting-audio') {
    return {
      label: 'Listening for audio…',
      tone: 'warn',
      detail: `${formatProviderLabel(userProvider)} mic · ${formatProviderLabel(interviewerProvider)} system`,
    };
  }
  return {
    label: 'STT healthy',
    tone: 'ok',
    detail: `${formatProviderLabel(userProvider)} mic · ${formatProviderLabel(interviewerProvider)} system`,
  };
};

const getStatusToneClass = (tone: 'ok' | 'warn' | 'error'): string => {
  if (tone === 'error') return 'text-rose-600 dark:text-rose-300 border-rose-500/20 bg-rose-500/10';
  if (tone === 'warn')
    return 'text-amber-600 dark:text-amber-300 border-amber-500/20 bg-amber-500/10';
  return 'text-emerald-600 dark:text-emerald-300 border-emerald-500/20 bg-emerald-500/10';
};

// Compact host label for the "Page context" pill (e.g. "example.com"), stripping
// a leading www. Returns undefined for a missing/unparseable URL.
const hostnameFromUrl = (url?: string): string | undefined => {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
};

// Human-readable label for a Direct Assist trimmedFields entry (a field name
// from requestBuilder.ts). Falls back to the raw name for a field this map
// hasn't been updated for, rather than rendering nothing.
const DIRECT_ASSIST_TRIMMED_FIELD_LABELS: Record<string, string> = {
  transcript: 'spoken text',
  meetingTranscript: 'recent transcript',
  history: 'conversation history',
  referenceContext: 'reference files',
  pageContext: 'screen content',
  manualContext: 'manual notes',
};
const directAssistTrimmedFieldLabel = (field: string): string =>
  DIRECT_ASSIST_TRIMMED_FIELD_LABELS[field] ?? field;

// Smart Browser Context v2 — category-specific chip label. Falls back to the
// host + "page ready" for legacy plain-string captures (no envelope category).
const CATEGORY_CHIP_LABEL: Record<string, string> = {
  coding_problem: 'Coding problem',
  coding_editor: 'Coding editor',
  interview_assessment: 'Coding assessment',
  developer_docs: 'Developer docs',
  job_description: 'Job description',
  google_docs_visible: 'Google Docs',
  notes: 'Notes',
  article: 'Article',
};
const pageContextChipLabel = (pc: {
  title: string;
  url?: string;
  category?: string;
  platform?: string;
  partial?: boolean;
}): string => {
  const host = hostnameFromUrl(pc.url) || pc.title;
  if (!pc.category || pc.category === 'unknown') {
    return pc.partial ? `${host} · partial — capture manually?` : `${host} · page ready`;
  }
  const base = CATEGORY_CHIP_LABEL[pc.category] || 'Page context';
  const bits = [base];
  if (pc.platform) bits.push(pc.platform);
  // For coding problems the page title is usually the problem name — show it.
  if ((pc.category === 'coding_problem' || pc.category === 'interview_assessment') && pc.title) {
    const t = pc.title.replace(/\s*[-–|·].*$/, '').trim(); // strip "- LeetCode" suffix
    if (t && t.length <= 40) bits.push(t);
  }
  // Honest partial-capture signal: tell the user the auto-capture was thin so
  // they can grab it manually (highlight the code, or press the capture hotkey).
  if (pc.partial) bits.push('partial — capture manually?');
  return bits.join(' · ');
};

const subtleSurfaceClass = 'overlay-subtle-surface';

const MessageRow = React.memo(
  function MessageRow({
    msg,
    isLightTheme,
    isLavenderTheme = false,
    appearance: _appearance,
    renderMessageText,
  }: MessageRowProps) {
    const t = useT();
    // Which attached screenshot (if any) is currently enlarged in this card.
    const [expandedPreview, setExpandedPreview] = React.useState<number | null>(null);
    // Worded here, at render time, so it follows the interface language.
    const directAssistNotice = msg.role === 'system' && (msg.failure || msg.fallbackNotice)
      ? directAssistNoticeView(
          { failure: msg.failure, fallbackNotice: msg.fallbackNotice, ended: !msg.isStreaming },
          t,
        )
      : null;
    // A tilde-fenced diagram has no backtick fence but is the same wide card.
    const isCodeMsg = msg.role === 'system' && (msg.isCode || msg.text.includes('```') || hasOpeningMermaidFence(msg.text));
    // A diagram answer's row spans the full width so the DRAWING can: a
    // diagram is scaled down to fit its card, and the usual 85% column made
    // real ones hard to read. Its prose and code keep the 85% measure (the
    // .diagram-answer-parts rule in index.css), so the text does not reflow at
    // the moment the block's fence arrives mid-stream.
    const isDiagramMsg = msg.role === 'system' && hasOpeningMermaidFence(msg.text) && diagramsEnabledNow();
    // bubbleMaxClass: user bubbles are tighter; system + code use the same width.
    const bubbleMaxClass =
      msg.role === 'user'
        ? 'max-w-[72%] px-[13.6px] py-[10.2px]'
        : isDiagramMsg
        ? 'w-full max-w-full p-0'
        : msg.role === 'system'
        ? 'max-w-[85%] p-0'
        : 'max-w-[85%] px-4 py-3';
    return (
      <div className="w-full min-w-0" data-msg-id={msg.id} {...(isCodeMsg ? { 'data-code-msg': 'true' } : {})}>
        <div
          className={`flex min-w-0 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
        >
          <div
            className={`
              min-w-0 ${bubbleMaxClass} text-ov-15 leading-relaxed relative group ${
                /* whitespace-pre-wrap must NOT sit on the system bubble: white-space
                   inherits, and system messages render markdown whose renderers
                   (react-markdown AND marked) emit literal "\n" text nodes BETWEEN
                   block elements — under inherited pre-wrap each one paints as an
                   extra blank line stacked on the block margins (the "two line gap"
                   report, 2026-08-02). Sub-surfaces that need pre-wrap declare it
                   themselves (mdComponents p, streaming divs, plain-text handoff). */
                msg.role === 'system' ? '' : 'whitespace-pre-wrap'
              }
              ${
                msg.role === 'user'
                  ? isLavenderTheme
                    ? 'hlg-button hlg-lavender hlg-sm hero-bubble'
                    : isLightTheme
                    ? 'bg-blue-500/10 backdrop-blur-md border border-blue-500/20 text-blue-900 rounded-[20px] rounded-tr-[4px] shadow-sm font-medium'
                    : 'bg-blue-600/20 backdrop-blur-md border border-blue-500/30 text-blue-100 rounded-[20px] rounded-tr-[4px] shadow-sm font-medium'
                  : ''
              }
              ${msg.role === 'user' ? 'ov-bubble-in' : ''}
              ${
                msg.role === 'system'
                  ? 'overlay-text-primary font-normal'
                  : ''
              }
              ${msg.role === 'interviewer' ? 'overlay-text-muted italic pl-0 text-ov-14' : ''}
            `}
            style={undefined}
          >
            {msg.role === 'interviewer' && (
              <div className="flex items-center gap-1.5 mb-1 text-[10px] font-medium uppercase tracking-wider overlay-text-muted">
                {t('Interviewer')}
                {msg.isStreaming && (
                  <span className="w-1 h-1 bg-green-500 rounded-full animate-pulse" />
                )}
              </div>
            )}
            {msg.role === 'user' && msg.hasScreenshot && (
              /* Render the actual screenshots, not just a text label. Until
                 2026-08-18 this card printed "Screenshot attached" and nothing
                 else, so the user could never see what was actually sent with
                 the question. `screenshotPreviews` carries every attachment;
                 `screenshotPreview` is the pre-existing single-image field and
                 is the fallback for messages created before that field. */
              (() => {
                const previews =
                  msg.screenshotPreviews && msg.screenshotPreviews.length > 0
                    ? msg.screenshotPreviews
                    : msg.screenshotPreview
                    ? [msg.screenshotPreview]
                    : [];
                if (previews.length === 0) {
                  // Legacy/preview-less message: keep the old text affordance
                  // rather than showing an empty frame.
                  return (
                    <div
                      className={`flex items-center gap-1 text-[10px] opacity-70 mb-1 border-b pb-1 ${isLightTheme ? 'border-black/10' : 'border-white/10'}`}
                    >
                      <Image className="w-2.5 h-2.5" />
                      <span>{t('Screenshot attached')}</span>
                    </div>
                  );
                }
                const single = previews.length === 1;
                const frameClass = `relative overflow-hidden rounded-[14px] border ${
                  isLightTheme ? 'border-black/10 bg-black/[0.03]' : 'border-white/15 bg-white/[0.06]'
                }`;
                return (
                  <div
                    className={`mb-2 grid gap-1.5 ${single ? 'grid-cols-1' : 'grid-cols-2'}`}
                  >
                    {previews.map((src, idx) => {
                      const isOpen = expandedPreview === idx;
                      return (
                        <button
                          key={`${msg.id}-shot-${idx}`}
                          type="button"
                          onClick={() => setExpandedPreview(isOpen ? null : idx)}
                          title={isOpen ? t('Shrink') : t('Enlarge')}
                          className={`${frameClass} ${
                            isOpen ? 'col-span-full' : ''
                          } block w-full p-0 transition-transform duration-200 hover:scale-[1.01] active:scale-[0.99] focus:outline-none`}
                          /* Fixed frame height keeps the bubble's layout (and the
                             overlay's measured content height) stable while the
                             data-URL decodes — a bare auto-height <img> would
                             reflow the whole panel on load. */
                          style={{ height: isOpen ? 240 : single ? 132 : 74 }}
                        >
                          <img
                            src={src}
                            alt={t('Attached screenshot')}
                            draggable={false}
                            className={`h-full w-full ${isOpen ? 'object-contain' : 'object-cover'} ${
                              isOpen ? '' : 'object-top'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                );
              })()
            )}
            {/* Captured page context consumed by this question — the "Screenshot
                attached" equivalent for browser captures (⌘/Ctrl+Shift+Y or
                auto-attach). Shows host — title so the user can see WHICH page
                fed the answer; the transient status pill vanished on use. */}
            {msg.role === 'user' && msg.pageContext && (
              (() => {
                const host = hostnameFromUrl(msg.pageContext.url);
                const title = msg.pageContext.title?.trim();
                const label =
                  host && title && title !== host
                    ? `${host} — ${title}`
                    : title || host || '';
                return (
                  <div
                    className={`flex items-center gap-1 text-[10px] opacity-70 mb-1 border-b pb-1 ${isLightTheme ? 'border-black/10' : 'border-white/10'}`}
                    title={msg.pageContext.url || title}
                  >
                    <Globe className="w-2.5 h-2.5 flex-shrink-0" />
                    <span className="truncate max-w-[260px]">
                      {t('Page attached')}
                      {label ? ` · ${label}` : ''}
                    </span>
                  </div>
                );
              })()
            )}
            {/* Correction header: this message fixes an earlier wrong answer. */}
            {msg.role === 'system' && msg.isCorrection && (
              <div className="flex items-center gap-1.5 mb-1.5 text-[11px] font-medium text-amber-500">
                <span aria-hidden>↻</span>
                <span>{t('Corrected answer')}{msg.correctionNote ? ` — ${msg.correctionNote}` : ''}</span>
              </div>
            )}
            {/* An answer that failed outright has no text worth a bubble: the
                notice below stands in for it. A cut-off answer keeps its text. */}
            {/* A late answer says whose it is, above itself. */}
            {msg.role === 'system' && msg.note?.kind === 'late' && (
              <ChatNoteLine kind="late" className="mb-1.5">{chatNoteText(msg.note, t)}</ChatNoteLine>
            )}
            {msg.role === 'system' && msg.hint ? (
              <ChatHintLine>{t(CHAT_HINTS[msg.hint])}</ChatHintLine>
            ) : msg.role === 'system' && msg.note?.alone ? null
              : msg.role === 'system' && msg.failure && !msg.failure.partial ? null : renderMessageText(msg)}
            {/* What happened to the answer, under it; or, with no answer, alone. */}
            {msg.role === 'system' && msg.note && msg.note.kind !== 'late' && (
              <ChatNoteLine kind={msg.note.kind} className={msg.note.alone ? '' : 'mt-2'}>{chatNoteText(msg.note, t)}</ChatNoteLine>
            )}
            {/* Direct Assist dropped one or more context fields to fit the
                model's context window (see requestBuilder's per-source drop
                order) — surfaced so a thin-looking answer isn't a silent
                mystery. Field names only, never the dropped content. */}
            {msg.role === 'user' && (msg.trimmedFields?.length || msg.shortenedFields?.length) ? (
              <div className="flex items-center gap-1 mt-1.5 text-[10px] opacity-60">
                <HelpCircle className="w-2.5 h-2.5 flex-shrink-0" />
                <span className="truncate max-w-[260px]">
                  {t('Context trimmed')}
                  {' · '}
                  {[
                    msg.shortenedFields?.length
                      ? `${msg.shortenedFields.map((field) => t(directAssistTrimmedFieldLabel(field))).join(', ')} ${t('shortened to fit')}`
                      : '',
                    msg.trimmedFields?.length
                      ? `${msg.trimmedFields.map((field) => t(directAssistTrimmedFieldLabel(field))).join(', ')} ${t('omitted (over context limit)')}`
                      : '',
                  ].filter(Boolean).join(', ')}
                </span>
              </div>
            ) : null}
            {/* A provider failed: another one answered, is being tried, or
                nobody did. The notice must never lie about who actually
                received the request and got billed. */}
            {directAssistNotice && (
              <DirectAssistNotice
                view={directAssistNotice}
                isLightTheme={isLightTheme}
                actionLabel={t(DIRECT_ASSIST_OPEN_PROVIDERS)}
                onAction={() => window.electronAPI?.openSettingsTab?.('ai-providers')}
              />
            )}
            {/* Verified badge: the code in this message passed executed tests. */}
            {msg.role === 'system' && msg.codeVerified && (
              <div className="flex items-center gap-1 mt-1.5 text-[10px] font-medium text-green-500" title={`Ran ${msg.codeVerified.total} test case(s) successfully`}>
                <span aria-hidden>✓</span>
                <span>
                  {msg.codeVerified.language === 'verified'
                    ? t('verified by running the code')
                    : `verified · ${msg.codeVerified.passed}/${msg.codeVerified.total} test case${msg.codeVerified.total === 1 ? '' : 's'} passed`}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  },
  (prev, next) =>
    prev.msg === next.msg &&
    prev.isLightTheme === next.isLightTheme &&
    prev.isLavenderTheme === next.isLavenderTheme &&
    prev.appearance === next.appearance &&
    prev.renderMessageText === next.renderMessageText,
);

// Marks the notice posted for a What to Answer engine error, so the engine's
// own sentence for the same failure can replace it. Not a stream intent: no
// streaming row ever carries it.
const WHAT_TO_SAY_ERROR_INTENT = 'what_to_say_error';

const NativelyInterface: React.FC<NativelyInterfaceProps> = ({
  onMeetingEnded,
  overlayOpacity = OVERLAY_OPACITY_DEFAULT,
  interfaceTheme = 'default',
}) => {
  // Every style but glass and modern follows the app's light or dark theme
  // (Lavender too since 2026-10-31). The hook runs on every render: behind `||` it was skipped while the theme
  // was Lavender, and flipping in or out of Lavender changed the hook order
  // and crashed the overlay ("Should have a queue").
  const resolvedTheme = useResolvedTheme();
  const isLightTheme = resolvedTheme === 'light';
  const isGlassTheme = interfaceTheme === 'liquid-glass';
  const isModernTheme = interfaceTheme === 'modern';
  // Lavender draws its buttons with the website hero's own button
  // (overlay/heroGlass), not the chip classes the other styles share.
  const isLavenderTheme = interfaceTheme === 'lavender';
  const shellRef = React.useRef<HTMLDivElement>(null);
  const t = useT();
  const [isExpanded, setIsExpanded] = useState(true);
  // The first-run guide's overlay steps (guide/OverlayGuide.tsx): a banner fold below.
  // Its step 3 presses What to answer itself once the demo film's question is
  // complete; the same handler as the chip and the shortcut (handlersRef, below).
  const overlayGuide = useOverlayGuide({ whatToAnswer: () => handlersRef.current.handleWhatToSay() });
  // The free trial that starts by itself with a meeting: what to say about it.
  const trial = useOverlayTrial();
  // The automatic stop's "stops in 1 minute" notice, and typing reported to main.
  const autoStop = useMeetingAutoStopNotice();
  // Ambient AI Chat: this meeting captures no audio (overlay/AmbientChatNotice.tsx).
  const ambientChat = useAmbientChatMeeting();
  // Such a meeting says so from its start ("Mic is off"). ✕ hides it until the
  // mic button is pressed; it drops when the meeting gets audio (main clears
  // ambientChat.on), and the next audio-less meeting shows it again.
  const [ambientMicDismissed, setAmbientMicDismissed] = useState(false);
  useEffect(() => {
    if (!ambientChat.on) setAmbientMicDismissed(false);
  }, [ambientChat.on]);
  const showAmbientMicNotice = ambientChat.on && !ambientMicDismissed;
  // "Last time" for a recurring meeting (overlay/LastTimeRecapNotice.tsx).
  const lastTime = useLastTimeRecap();
  // Muted in Zoom / Teams / Meet: the mic is transcribed as silence (main: MeetingMuteSync).
  const meetingMute = useMeetingMute();
  const [inputValue, setInputValue] = useState('');
  // Latest committed value, for the mount-only stealth key listener's copy/cut.
  const inputValueRef = useRef('');
  inputValueRef.current = inputValue;
  const [availableSkills, setAvailableSkills] = useState<SkillSummary[]>([]);
  const [skillPickerIndex, setSkillPickerIndex] = useState(0);
  const { shortcuts, isShortcutPressed, conflicts: shortcutConflicts, globalShortcutsEnabled } = useShortcuts();
  const [messages, setMessages] = useState<Message[]>([]);
  // Keep chat history visible once an answer lands until explicit clear / session reset.
  const [answerPanelPinned, setAnswerPanelPinned] = useState(false);
  const answerPanelPinnedRef = useRef(false);
  const [isConnected, setIsConnected] = useState(false);
  // 'awaiting-audio' is the correct initial state: STT has not yet produced a
  // transcript, so we cannot claim "connected" (green) just because the app
  // launched. Showing green before verifying live audio masks the TCC zero-fill
  // failure mode where permissions look granted but no audio actually flows.
  const [sttUserStatus, setSttUserStatus] = useState<
    'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing'
  >('awaiting-audio');
  const [sttUserError, setSttUserError] = useState<string>('');
  const [sttUserProvider, setSttUserProvider] = useState<string>('');
  const [sttInterviewerStatus, setSttInterviewerStatus] = useState<
    'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing'
  >('awaiting-audio');
  const [sttInterviewerError, setSttInterviewerError] = useState<string>('');
  // A stand-in provider carries a channel while its own is down (main:
  // audio/sttFailover.ts): main's sentence, "Transcribing with X while Y is down."
  const [sttUserFallback, setSttUserFallback] = useState<string>('');
  const [sttInterviewerFallback, setSttInterviewerFallback] = useState<string>('');
  const [sttInterviewerProvider, setSttInterviewerProvider] = useState<string>('');
  // A Pro pack ran out mid-meeting (main: PackMeetingClock → 'pack-ended').
  // Its key is switched off, so Natively transcription and Pro stop together;
  // without this the overlay only said "check your transcription provider and
  // its key", which sends a pack holder to the wrong place. Cleared when a new
  // meeting starts: the clock re-sends it on that meeting's first tick if the
  // pack is still empty. 'hours_used' | 'window_closed' | 'ended'.
  const [packEndedReason, setPackEndedReason] = useState<string | null>(null);
  // Auto Answer was on but is paused: it is Pro, or free with transcript
  // sharing (premium/electron/autoAnswer/autoAnswerAccess.ts). Main sends
  // this once at meeting start; the close holds for the meeting.
  const [autoAnswerAccessNotice, setAutoAnswerAccessNotice] = useState(false);
  // Without Pro a Pro mode was switched off, or the trial's end deleted the
  // résumé (main: services/proStandDownNotice.ts). Sent when it happens and at
  // every meeting start until closed; main forgets it once Pro is back.
  const [proStandDown, setProStandDown] = useState<{ modeName: string | null; pack: 'ai' | 'stt' | 'both' | null; removedResume: boolean; removedJd: boolean } | null>(null);
  // One of the user's own AI keys was refused for good (main: LLMHelper.onOwnKeyRefused,
  // once per key). Held until closed; a later refusal replaces it.
  const [ownKeyRefused, setOwnKeyRefused] = useState<{ provider: 'gemini' | 'groq' | 'openai' | 'deepseek' | 'claude'; reason: 'no_credit' | 'invalid' } | null>(null);
  // #630: the screen was mirrored, so Natively stayed hidden; told once it
  // ends, when only the user can see it (presentationMirrorGuard.ts).
  const [mirrorNotice, setMirrorNotice] = useState<'shown-after-mirror' | 'shown-while-mirrored' | null>(null);
  // A local model is slower than speech (main: `behind` on stt-status,
  // 2026-11-09). Its text still comes, later and later, so it is advice with a
  // close, said once per meeting; it used to count as a reconnect and flash
  // "Transcription Reconnecting" every 30 s.
  const [sttBehind, setSttBehind] = useState(false);
  // The transcription banners closed in this meeting, by key (kind, plus what
  // makes one a different banner: the pack's reason, the stand-in's notice).
  // A banner with another key still shows; the next meeting starts clean.
  const [sttBannerDismissed, setSttBannerDismissed] = useState<readonly string[]>([]);
  // A closed stop or reconnect is keyed by its channels; once both channels are
  // healthy again it is forgotten, so the next outage shows
  // (overlay/sttBannerKeys.mjs).
  useEffect(() => {
    setSttBannerDismissed((prev) => forgetSettledSttOutages(prev, sttUserStatus, sttInterviewerStatus));
  }, [sttUserStatus, sttInterviewerStatus]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  // The notes window (`?window=notes`) is open: the Notes button shows it.
  const [isManualRecording, setIsManualRecording] = useState(false);
  const isRecordingRef = useRef(false); // Ref to track recording state (avoids stale closure)
  // Answer/Stop tail collection — see answerTailWait.mjs. The recording ref
  // stays open after the Stop press until the STT final lands (or a bounded
  // window elapses); answerStopInFlightRef blocks a new Start meanwhile so it
  // cannot reset the buffers mid-snapshot.
  const answerTailWaiterRef = useRef<ReturnType<typeof createTranscriptTailWaiter> | null>(null);
  if (answerTailWaiterRef.current === null) answerTailWaiterRef.current = createTranscriptTailWaiter();
  const answerStopInFlightRef = useRef(false);
  const [manualTranscript, setManualTranscript] = useState('');
  const manualTranscriptRef = useRef<string>('');
  const [showTranscript, setShowTranscript] = useState(() => {
    const stored = localStorage.getItem('natively_interviewer_transcript');
    return stored !== 'false';
  });
  // Analytics State
  const requestStartTimeRef = useRef<number | null>(null);

  // Captured browser page context (from the companion extension). Latent like
  // attachedContext: armed for the NEXT answer and surfaced as a status pill so the
  // capture is visible, then cleared on use / dismiss / timeout. Declared here —
  // ahead of the DOM-bridge effects below that reference it.
  const [pageContext, setPageContext] = useState<{
    title: string;
    url?: string;
    chars: number;
    at: number;
    // Smart Browser Context v2 — when a structured envelope arrives, the chip
    // shows a category-specific label (e.g. "Coding problem · LeetCode · Two Sum").
    category?: import('../types/electron').BrowserContextCategory;
    platform?: string;
    // True when the extractor missed the essential fields (thin capture) — the
    // chip turns amber and invites a manual capture instead of pretending it's
    // complete. `missing` lists what was not captured (for the tooltip).
    partial?: boolean;
    missing?: string[];
  } | null>(null);

  // Why the last Cmd/Ctrl+Shift+Y page capture fell back to a screenshot
  // (extension not connected, site not granted, timeout, …). Surfaced as a
  // warn-tone status pill — previously the fallback was silent and the hotkey
  // looked broken ("Screenshot attached" with no explanation, 2026-08-18).
  const [captureFallback, setCaptureFallback] = useState<
    import('../types/electron').PageCaptureFallbackNotice & { at: number } | null
  >(null);

  // #647 Problem A: the last screenshot answer came back as an assessment
  // refusal and was retried with the capture cropped to the browser's page
  // area. `refusalRetry.cropped` says a crop was made and the banner below
  // suggests a selective screenshot; `improved` says the retry answered and
  // the banner's "Answer re-asked" line tells the user the answer they see
  // is the retried one.
  const [refusalRetryNotice, setRefusalRetryNotice] = useState<
    { at: number; cropped: boolean; improved: boolean } | null
  >(null);

  // The structured capture (Smart Browser Context v2) that arrived with the last
  // page context, if any. Held in a ref so it survives re-renders and is consumed
  // once (cleared) when the answer request reads it.
  const capturedEnvelopeRef = useRef<import('../types/electron').ContextEnvelope | null>(null);

  // Title/URL of the last capture (from the extension's DomCaptureMeta). A ref,
  // not state: handleWhatToSay reads it right after the auto-context await, when
  // a setPageContext from the IPC listener may not have flushed yet. Consumed
  // (and cleared) together with capturedEnvelopeRef to stamp the question card's
  // "Page attached" line.
  const capturedMetaRef = useRef<{ title?: string; url?: string } | null>(null);

  // Timestamp of a ⌘/Ctrl+Y capture currently IN FLIGHT (main announced it,
  // delivery hasn't arrived yet). The one-motion flow — hold ⌘, tap Y then
  // Enter — would otherwise race: handleWhatToSay reads lastCapturedDOM
  // synchronously and the /dom POST can land a beat later. Cleared on
  // delivery (onDomContextReceived) and on the screenshot-fallback notice.
  const pendingPageCaptureAtRef = useRef<number | null>(null);

  // Multi-tab picker: when the user wants to choose which browser tab to capture
  // (e.g. the auto-pick grabbed the wrong one), we ask the extension for its open
  // tabs and show a compact list. null = closed; [] = loading/empty.
  const [tabPicker, setTabPicker] = useState<Array<{ id: number; title: string; url: string }> | null>(null);
  const [tabPickerLoading, setTabPickerLoading] = useState(false);

  const openTabPicker = useCallback(async () => {
    setTabPickerLoading(true);
    setTabPicker([]);
    try {
      const res = await window.electronAPI?.phoneMirrorListTabs?.();
      setTabPicker(res?.tabs ?? []);
    } catch {
      setTabPicker([]);
    } finally {
      setTabPickerLoading(false);
    }
  }, []);

  const pickTab = useCallback(async (tabId: number) => {
    setTabPicker(null);
    try {
      await window.electronAPI?.phoneMirrorCaptureTab?.(tabId);
    } catch (_) {
      /* the desktop logs the reason; the chip will appear on success */
    }
  }, []);

  /**
   * BROWSER DOM CONTEXT INTEGRATION
   * ═════════════════════════════════════════════════════════════════
   *
   * This property acts as a secure bridge between the companion browser
   * extension and the Natively LLM pipeline. The extension captures the
   * active browser tab's DOM structure and writes it to this property,
   * which is then passed through the secure sanitization pipeline before
   * being included in the LLM prompt.
   * 
   * FORMAT & CONSTRAINTS:
   *   - Type:     String only (non-strings rejected with warning)
   *   - Max Size: DOM_CONTEXT_MAX_CHARS = 25,000 characters
   *   - Content:  HTML structure or plain text representation of visible DOM
   *   - Encoding: UTF-8 (HTML entities escaped by PromptAssembler)
   * 
   * SECURITY PROPERTIES:
   *   - Configurable: false (locked against external tampering)
   *   - Trust Level:  UNTRUSTED_SCREEN (treated as user-controllable evidence)
   *   - Sanitized:   HTML escape + prompt injection detection + optional redaction
   * 
   * LIFECYCLE:
   *   1. Companion browser extension POSTs DOM to PhoneMirrorService (HTTP /dom)
   *   2. PhoneMirrorService receives, validates pairing token, caps size, and broadcasts to renderer via IPC
   *   3. Renderer receives IPC 'dom-context-received' event and sets window.lastCapturedDOM securely
   *   4. handleWhatToSay() reads the value
   *   5. Value is immediately cleared to prevent stale DOM leaking
   *   6. DOM passes through escapeUserContent() + escapePromptInjection()
   *   7. If injection detected, DOM block is optionally fully redacted
   *   8. Sanitized DOM included in PromptAssembler context packet
   * 
   * RATE LIMITS / SIZE BUDGETS:
   *   - Per-request max:    25,000 chars (auto-truncated)
   *   - LLM token budget:   6,000 tokens (enforced in buildDomContextBlock)
   *   - Escape overhead:    ~1.2x (HTML entities expand size)
   * 
   * EXAMPLE EXTENSION CODE:
   * 
   *   // In your companion browser extension background/content script:
   *   const capturedDOM = document.documentElement.innerHTML;
   *   fetch('http://localhost:<port>/dom?t=<token>', {
   *     method: 'POST',
   *     headers: { 'Content-Type': 'application/json' },
   *     body: JSON.stringify({ dom: capturedDOM })
   *   });
   */
  useEffect(() => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'lastCapturedDOM');
    // If already defined on window securely (configurable: false from a prior mount), skip redefinition
    // to avoid TypeError under configurable: false, but preserve cleanup reset behavior.
    if (descriptor && descriptor.configurable === false) {
      return () => {
        try {
          (window as any).lastCapturedDOM = '';
        } catch (_) {}
      };
    }

    // Cleanly delete any pre-planted configurable property to prevent conflicts
    if (descriptor) {
      try {
        delete (window as any).lastCapturedDOM;
      } catch (_) {}
    }

    let lastCapturedDOM = '';
    try {
      Object.defineProperty(window, 'lastCapturedDOM', {
        get() {
          return lastCapturedDOM;
        },
        set(value) {
          if (typeof value === 'string') {
            lastCapturedDOM = value.substring(0, DOM_CONTEXT_MAX_CHARS);
          } else {
            console.warn('[Security] Rejected non-string assignment to window.lastCapturedDOM');
          }
        },
        enumerable: true,
        configurable: false, // Locked securely to prevent tampering by external scripts
      });
    } catch (error: any) {
      console.warn('[Security] window.lastCapturedDOM definition skipped:', error?.message || error);
    }

    return () => {
      try {
        (window as any).lastCapturedDOM = '';
      } catch (_) {}
    };
  }, []);

  // Listen to secure cross-process companion browser extension bridge events.
  // The desktop delivers (dom, meta?) — store the DOM for the next answer AND
  // surface a "Page context" status pill so the capture is visible to the user
  // (otherwise the DOM sits invisibly on window.lastCapturedDOM until consumed).
  useEffect(() => {
    let unsubDom: (() => void) | undefined;
    try {
      unsubDom = window.electronAPI?.onDomContextReceived?.((dom, meta, envelope) => {
        (window as any).lastCapturedDOM = dom;
        // Stash the structured envelope (Smart Browser Context v2) so handleWhatToSay
        // can thread it into the answer request alongside the legacy domContext string.
        capturedEnvelopeRef.current = envelope ?? null;
        capturedMetaRef.current = meta?.title || meta?.url ? { title: meta?.title, url: meta?.url } : null;
        pendingPageCaptureAtRef.current = null;
        if (typeof dom === 'string' && dom.trim().length > 0) {
          // A page context arrived — retire any stale "fell back to screenshot"
          // notice so the pills can't contradict each other.
          setCaptureFallback(null);
          // An earlier capture's formula images number another page's formulas.
          setAttachedContext((prev) => withoutFormulaImages(prev));
          setPageContext({
            title: meta?.title?.trim() || hostnameFromUrl(meta?.url) || 'Captured page',
            url: meta?.url,
            chars: dom.length,
            at: Date.now(),
            category: envelope?.category,
            platform: envelope?.meta?.platform,
            partial: envelope?.meta?.partial,
            missing: envelope?.meta?.missing,
          });
        }
      });
    } catch (e) {
      console.warn('[Security] Failed to register onDomContextReceived listener:', e);
    }

    return () => {
      if (unsubDom) {
        try {
          unsubDom();
        } catch (_) {}
      }
    };
  }, []);

  // Page capture → screenshot fallback notices from main (Cmd/Ctrl+Shift+Y).
  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      unsub = window.electronAPI?.onPageCaptureFallback?.((notice) => {
        if (!notice || typeof notice.label !== 'string') return;
        pendingPageCaptureAtRef.current = null;
        setCaptureFallback({ ...notice, at: Date.now() });
      });
    } catch (e) {
      console.warn('[PageCapture] Failed to register onPageCaptureFallback listener:', e);
    }
    return () => {
      try { unsub?.(); } catch (_) {}
    };
  }, []);

  // Track in-flight ⌘/Ctrl+Y captures (see pendingPageCaptureAtRef).
  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      unsub = window.electronAPI?.onPageCaptureStarted?.(() => {
        pendingPageCaptureAtRef.current = Date.now();
      });
    } catch (_) { /* older preload without the channel */ }
    return () => { try { unsub?.(); } catch (_) {} };
  }, []);

  // Auto-expire the fallback notice — it explains a one-off event, so it should
  // not linger like the page-context pill (which arms the next answer).
  useEffect(() => {
    if (!captureFallback) return;
    const timer = setTimeout(() => setCaptureFallback(null), 20_000);
    return () => clearTimeout(timer);
  }, [captureFallback]);

  // The same for "Answer was retried without the browser border" (2026-11-09):
  // it explains one answer, and with no expiry it stayed up for the rest of the
  // meeting and into the next one. Cleared on session reset too.
  useEffect(() => {
    if (!refusalRetryNotice) return;
    const timer = setTimeout(() => setRefusalRetryNotice(null), 20_000);
    return () => clearTimeout(timer);
  }, [refusalRetryNotice]);

  // Auto-expire the captured page-context pill if it's never consumed. The DOM
  // itself is cleared on use (handleWhatToSay) or dismiss; this just stops the
  // pill from lingering indefinitely after a capture the user didn't end up using.
  useEffect(() => {
    if (!pageContext) return;
    const timer = setTimeout(() => {
      setPageContext(null);
      try {
        if (typeof (window as any).lastCapturedDOM === 'string') {
          (window as any).lastCapturedDOM = '';
        }
      } catch (_) {}
    }, 90_000);
    return () => clearTimeout(timer);
  }, [pageContext]);

  // Sync transcript setting
  useEffect(() => {
    const handleStorage = () => {
      const stored = localStorage.getItem('natively_interviewer_transcript');
      setShowTranscript(stored !== 'false');
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Interrupt-aware auto-scroll (see the streaming effect below + the
  // rAF-coalesced scroll listener further down). Every write to
  // scrollContainerRef's scrollTop — ours or the user's native scroll —
  // updates this so the scroll handler can compare direction (decreased =>
  // user scrolled up => interrupt) instead of guessing from distance alone.
  // Declared here (ahead of the streaming effect and pinScrollBottomIfNeeded,
  // both of which read/write it) rather than down near scrollContainerRef's
  // own declaration, to avoid a real TDZ break: these are referenced from
  // dependency arrays, which — unlike refs only touched inside an effect
  // body — are evaluated eagerly during render, not deferred.
  const lastScrollTopRef = useRef<number>(0);
  // Holds the id of the streaming message auto-scroll is currently withheld
  // for (see streamingMsgIdRef, declared further down). null = not
  // suppressed. A ref, not state, because it's written from a hot scroll
  // handler; the paired `showJumpToLatest` state below is what actually
  // drives the "jump to latest" pill's visibility re-render.
  const autoScrollSuppressedForMsgIdRef = useRef<string | null>(null);
  // Settings › Overlay › "Keep the answer's start in view" (#854): the id of
  // the answer the user asked for whose first line the follow stops at, or
  // null to follow the bottom. Set where a user-started answer gets its
  // placeholder (prepareIntelligenceStreamPlaceholder, beginDirectAssist).
  // Dropped when the reader scrolls either way (armAutoScrollInterrupt), by
  // the pill, scrollToLatest and the resets (releaseAnswerStartHold), and when
  // another stream takes over (followTargetFor); never by resumeAutoScroll,
  // which the messages effect calls on every update. Every follow write reads
  // it through followTargetFor.
  const answerStartHoldIdRef = useRef<string | null>(null);
  // Scroll-headroom reservation. Independent of the suppression flag itself:
  // even with suppression correctly armed, a code-block width transition
  // growing scrollContainerRef's clientHeight can shrink the max scrollable
  // position (scrollHeight - clientHeight) far enough that the BROWSER'S OWN
  // native scrollTop clamp fires — no JS write involved — silently dragging
  // the user back toward the bottom. Live-verified: pinScrollBottomIfNeeded
  // correctly no-ops the whole time in that scenario, yet scrollTop still
  // moved, because the clamp happens at layout time, beneath any of our event
  // handlers. clientHeightAtInterruptRef snapshots clientHeight at the moment
  // of interrupt; scrollSpacerRef is a real (flow, not absolute) trailing DOM
  // node whose height is grown in lockstep with clientHeight while suppressed
  // (see reserveScrollHeadroomIfNeeded), which grows scrollHeight by the same
  // amount and gives the browser real room to expand into instead of clamping
  // — preserving the user's chosen distance-from-bottom instead of letting
  // panel growth silently swallow it. Reset to 0 on every re-arm path.
  const clientHeightAtInterruptRef = useRef<number>(0);
  const scrollSpacerRef = useRef<HTMLDivElement>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  // Mirrors showJumpToLatest so the hot scroll handler (fires every rAF frame
  // during streaming, per the streaming effect's per-frame scrollTop writes)
  // can skip the setState call when nothing actually changed.
  const showJumpToLatestRef = useRef(false);
  const setJumpToLatestVisible = useCallback((visible: boolean) => {
    if (showJumpToLatestRef.current === visible) return;
    showJumpToLatestRef.current = visible;
    setShowJumpToLatest(visible);
  }, []);
  // Shared "is auto-scroll currently withheld for the active stream" check —
  // used both by the streaming effect below (to skip its own scroll write)
  // and by startTransition's wasAtBottomRef snapshot (so a width/height
  // transition retriggered by more code streaming in — e.g. a mid-stream
  // code fence keeps calling checkCodeVisibility -> startTransition — can
  // never re-arm the per-frame sticky-bottom pin while the user has an
  // active interrupt in effect, regardless of the raw distance-from-bottom
  // at that instant). Declared once here rather than duplicated inline at
  // both call sites.
  const isAutoScrollSuppressed = useCallback(
    () => isAutoScrollSuppressedFor(autoScrollSuppressedForMsgIdRef.current),
    [],
  );

  // THE one place a scroll-up detaches the chat from the bottom. Every input
  // path calls it synchronously, at the moment of the gesture — wheel, the
  // held-key scroll, the global-shortcut inertial kick, the edge-strip wheel
  // forward, and the scroll listener's delta check — rather than each path
  // hoping the rAF-deferred scroll listener still sees a negative delta by the
  // time it runs. That listener loses the race as soon as anything else writes
  // scrollTop first, which the per-frame stream follow below now does on every
  // frame. Arming keys suppression to the live stream, or to the idle sentinel
  // when nothing is streaming (see suppressionKeyForArm).
  const armAutoScrollInterrupt = useCallback(() => {
    const alreadySuppressed = isAutoScrollSuppressedFor(autoScrollSuppressedForMsgIdRef.current);
    const streamingId = streamingMsgIdRef.current;
    autoScrollSuppressedForMsgIdRef.current = suppressionKeyForArm(streamingId);
    // The reader took over: a held answer start (#854) ends here, so whatever
    // hands control back (the bottom, the pill) resumes the bottom follow
    // instead of jumping the view back up to that start.
    answerStartHoldIdRef.current = null;
    // Reading elsewhere: let the browser's scroll anchoring hold the spot
    // when a row above it changes height (see resumeAutoScroll).
    if (scrollContainerRef.current) scrollContainerRef.current.style.overflowAnchor = '';
    // Stop the width/height-transition sticky-bottom pin from re-fighting the
    // user through that other path too.
    wasAtBottomRef.current = false;
    // Snapshot the headroom baseline only on the FIRST tick of a gesture: a
    // multi-tick flick would otherwise keep moving the start of the escape
    // forward and defeat reserveScrollHeadroomIfNeeded.
    if (!alreadySuppressed) {
      const c = scrollContainerRef.current;
      if (c) clientHeightAtInterruptRef.current = c.clientHeight;
    }
    // The pill promises "there is live output you are not seeing". While idle
    // there isn't any yet — the messages effect raises it if content arrives.
    if (streamingId !== null) setJumpToLatestVisible(true);
  }, [setJumpToLatestVisible]);

  // Every path that hands control back to auto-follow: scrolled back to the
  // bottom by hand, the pill, a user send. Also puts the width/height
  // transition pin back — arming turns wasAtBottomRef off and no re-arm path
  // used to turn it on again, so a code block expanding right after a re-arm
  // left the chat unpinned. Inlines the headroom reset for the same TDZ
  // reason the messages effect below does.
  const resumeAutoScroll = useCallback(() => {
    autoScrollSuppressedForMsgIdRef.current = null;
    // Following the bottom: no scroll anchoring. When an earlier row shrinks,
    // anchoring pulls scrollTop up by that much even while new text grows the
    // bottom in the same layout, which leaves the view above the bottom and
    // reads as the user scrolling up (the overlay then stopped following the
    // newest answer, live repro 2026-12-13). The follow pins the bottom itself.
    if (scrollContainerRef.current) scrollContainerRef.current.style.overflowAnchor = 'none';
    wasAtBottomRef.current = true;
    setJumpToLatestVisible(false);
    if (scrollSpacerRef.current) scrollSpacerRef.current.style.height = '0px';
    clientHeightAtInterruptRef.current = 0;
  }, [setJumpToLatestVisible]);

  // Follow the bottom for the frame that just painted. Called by the reveal
  // ticker after every imperative (plain-text) paint: those tokens bypass
  // React, so the [messages] effect below never runs for them and nothing
  // followed the answer while it streamed — the view sat still until finalize
  // and then jumped. Anything that moved scrollTop UP since our last write is
  // by definition not us, so it detaches instead of being undone.
  // Did the scroller's own height change since the last time anything looked?
  // Growing it makes the browser clamp scrollTop down by itself (see
  // detectExternalUpwardScroll), so callers must not read that as the user.
  // Whoever looks first consumes the change; each also resyncs lastScrollTopRef.
  const lastClientHeightRef = useRef<number>(0);
  const noteViewportResize = useCallback((c: HTMLElement) => {
    const resized = c.clientHeight !== lastClientHeightRef.current;
    lastClientHeightRef.current = c.clientHeight;
    return resized;
  }, []);

  // Where every follow write puts scrollTop: the bottom, or with a held answer
  // (#854) the bottom only until that answer's first line reaches the top of
  // the view. A held answer whose row is not mounted (not yet, or discarded)
  // follows the bottom; one overtaken by another stream is dropped
  // (answerStartHoldState).
  const followTargetFor = useCallback((c: HTMLElement): number => {
    const max = c.scrollHeight - c.clientHeight;
    const holdId = answerStartHoldIdRef.current;
    const state = answerStartHoldState({ holdId, streamingId: streamingMsgIdRef.current });
    if (state === 'stale') answerStartHoldIdRef.current = null;
    if (state !== 'active' || holdId === null) return Math.max(0, max);
    const row = c.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(holdId)}"]`);
    if (!row) return Math.max(0, max);
    const anchorTop = row.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop;
    return answerStartFollowTarget({ maxScroll: max, anchorTop });
  }, []);

  // The held answer's first line is what stops the follow right now, i.e. the
  // answer has grown past the view and there is newer text below.
  const isAnswerStartHoldBinding = useCallback(
    (c: HTMLElement) => followTargetFor(c) < c.scrollHeight - c.clientHeight - 1,
    [followTargetFor],
  );

  const releaseAnswerStartHold = useCallback(() => {
    answerStartHoldIdRef.current = null;
  }, []);

  // The reader moved down past a held answer's start: leave the view where
  // they put it, held like a scroll-up (which also drops the hold) with the
  // pill shown, so reaching the bottom or the pill resumes the ordinary
  // bottom follow. The pill shows even after the answer finished: the newer
  // text below is what it leads to.
  const detachFromAnswerStart = useCallback(() => {
    armAutoScrollInterrupt();
    setJumpToLatestVisible(true);
  }, [armAutoScrollInterrupt, setJumpToLatestVisible]);

  const followStreamBottom = useCallback(() => {
    const c = scrollContainerRef.current;
    if (!c) return;
    if (isAutoScrollSuppressedFor(autoScrollSuppressedForMsgIdRef.current)) return;
    const max = c.scrollHeight - c.clientHeight;
    const resized = noteViewportResize(c);
    if (detectExternalUpwardScroll({ scrollTop: c.scrollTop, lastScrollTop: lastScrollTopRef.current, maxScroll: max, viewportResized: resized })) {
      armAutoScrollInterrupt();
      return;
    }
    const target = followTargetFor(c);
    if (target < max - 1) {
      if (detectExternalDownwardScroll({ scrollTop: c.scrollTop, lastScrollTop: lastScrollTopRef.current, viewportResized: resized })) {
        detachFromAnswerStart();
        return;
      }
      // Newer text is below the held start: keep the way down on screen.
      setJumpToLatestVisible(true);
      if (c.scrollTop !== target) c.scrollTop = target;
    } else if (c.scrollTop < target) {
      c.scrollTop = target;
    }
    lastScrollTopRef.current = c.scrollTop;
  }, [armAutoScrollInterrupt, noteViewportResize, followTargetFor, detachFromAnswerStart, setJumpToLatestVisible]);

  // Auto-scroll to bottom on every messages update, unless a scroll-up
  // interrupt is currently active for this message (see isAutoScrollSuppressed
  // above). A direct scrollTop write (matching pinScrollBottomIfNeeded's
  // style, declared further below) instead of scrollIntoView({ behavior:
  // 'auto' }): the
  // interrupt-detection scroll handler needs to know the EXACT value we just
  // wrote so it can tell our own programmatic scroll apart from a user
  // scroll on the very next frame, and scrollIntoView doesn't hand that back
  // synchronously the same way.
  //
  // Suppression: once the user scrolls up, armAutoScrollInterrupt arms
  // autoScrollSuppressedForMsgIdRef and we withhold the scroll write until
  // something hands control back (resumeAutoScroll): scrolling back to the
  // bottom, the pill, or an answer the user starts. A new stream alone does
  // not lift it, so an Auto Answer the reader did not ask for leaves the view
  // where it is (#723).
  useEffect(() => {
    if (messages.length === 0) return;
    const c = scrollContainerRef.current;
    // A scroll-up that no input path announced (see armAutoScrollInterrupt)
    // still shows up as scrollTop sitting below our last write — adopt it here
    // rather than overwrite it.
    // Looked at only when not held, as before #854: whoever looks first
    // consumes a resize (noteViewportResize).
    const resized = c && !isAutoScrollSuppressed() ? noteViewportResize(c) : false;
    if (
      c &&
      !isAutoScrollSuppressed() &&
      detectExternalUpwardScroll({
        scrollTop: c.scrollTop,
        lastScrollTop: lastScrollTopRef.current,
        maxScroll: c.scrollHeight - c.clientHeight,
        viewportResized: resized,
      })
    ) {
      armAutoScrollInterrupt();
    }
    // A held answer (#854) the reader scrolled down from by a channel that did
    // not announce itself (a held key, the global-shortcut scroll).
    if (
      c &&
      !isAutoScrollSuppressed() &&
      isAnswerStartHoldBinding(c) &&
      detectExternalDownwardScroll({ scrollTop: c.scrollTop, lastScrollTop: lastScrollTopRef.current, viewportResized: resized })
    ) {
      detachFromAnswerStart();
    }
    if (isAutoScrollSuppressed()) {
      // Content changed while the user is reading elsewhere: leave the view
      // alone and make sure the way back is on screen.
      setJumpToLatestVisible(true);
      return;
    }
    // Not (or no longer) suppressed — clear any stale suppression/pill state
    // left over from a prior message and resume following the stream.
    resumeAutoScroll();
    if (c) {
      const target = followTargetFor(c);
      c.scrollTop = target;
      lastScrollTopRef.current = c.scrollTop;
      // Held at an answer's start (#854) with newer text below: the pill is
      // the way down.
      if (target < c.scrollHeight - c.clientHeight - 1) setJumpToLatestVisible(true);
    }
  }, [messages, setJumpToLatestVisible, isAutoScrollSuppressed, armAutoScrollInterrupt, resumeAutoScroll, noteViewportResize, followTargetFor, isAnswerStartHoldBinding, detachFromAnswerStart]);

  const hasActiveSystemAnswer = useMemo(
    () =>
      messages.some(
        (m) =>
          m.role === 'system' &&
          (m.isStreaming || (typeof m.text === 'string' && m.text.trim().length > 0)),
      ),
    [messages],
  );

  // Auto-pin once any system answer row exists (streaming or complete) so a
  // missed pinAnswerPanel() call cannot collapse the chat panel mid-answer.
  useEffect(() => {
    if (hasActiveSystemAnswer) {
      answerPanelPinnedRef.current = true;
      setAnswerPanelPinned(true);
    }
  }, [hasActiveSystemAnswer]);

  useEffect(() => {
    answerPanelPinnedRef.current = answerPanelPinned;
  }, [answerPanelPinned]);

  const [rollingTranscript, setRollingTranscript] = useState(''); // For interviewer rolling text bar
  const [isInterviewerSpeaking, setIsInterviewerSpeaking] = useState(false); // Track if actively speaking
  // Debounce partial STT ticks so answer/solution rows are not drowned in re-renders.
  const rollingPartialDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRollingPartialRef = useRef<string | null>(null);
  // The bar's committed finals; the live partial is drawn after them and never
  // committed (see rollingTranscriptWithPartial).
  const rollingCommittedRef = useRef('');
  const interviewerSpeakingRef = useRef(false);
  const pinAnswerPanelRef = useRef<() => void>(() => {});
  const [voiceInput, setVoiceInput] = useState(''); // Accumulated user voice input
  const voiceInputRef = useRef<string>(''); // Ref for capturing in async handlers
  const textInputRef = useRef<HTMLInputElement>(null); // Ref for input focus
  // Set by the user's own toggle: the one way a collapsed overlay comes back
  // with the keyboard. All else that reopens it (a screenshot landing, a
  // shortcut, a phone question, a warning) leaves the focus in the app it is in.
  // It was the other way round, a "quiet" mark each caller set and a 500 ms timer
  // took away: a capture that took longer took the focus with it (2026-12-25).
  const takeFocusOnShowRef = useRef(false);
  // Startup-flicker guards (restored from 2de1b62, reverted by 18b139b):
  //  - isExpandedEffectInitializedRef: skip the FIRST run of the visibility-sync
  //    effect so the mount-time isExpanded=true does not fire showWindow() and
  //    re-enter switchToOverlay() (double setBounds + focus flash) on top of the
  //    swap main.startMeeting() already performed.
  //  - hasRenderedExpandedRef: suppress the shell's scale/translate entry
  //    animation on the first content render (it is the only moment the OS
  //    window is simultaneously settling its bounds, so the transform tween
  //    would otherwise read as a shake). Re-expansions after mount still animate.
  const isExpandedEffectInitializedRef = useRef(false);
  const hasRenderedExpandedRef = useRef(false);
  // Owned by the auto-scroll-on-reexpand effect only. Separate from
  // isExpandedEffectInitializedRef (which the [isExpanded] show/hide effect
  // sets, and which runs FIRST in the same flush — so piggybacking on it
  // would never skip this effect's own first run). Skips the mount-time pass.
  const autoScrollAfterReexpandInitRef = useRef(false);
  // Snapshotted at the moment of hide (Cmd+B collapse): was the chat pinned
  // to the bottom, and how tall was the scroll content. On re-expand we only
  // auto-jump to the bottom when the user WAS at the bottom AND new content
  // streamed in while hidden (scrollHeight grew). Without these we'd yank a
  // user who deliberately scrolled up back to the bottom — defeating the
  // scroll-persistence this whole change delivers.
  const wasAtBottomBeforeHideRef = useRef(false);
  const scrollHeightBeforeHideRef = useRef(0);
  // CGEventTap stealth-typing state. Driven by IPC from main; ref shadows
  // the state so the captured-key handler can early-out without depending
  // on React's render cycle for stop signals.
  const [stealthTapActive, setStealthTapActive] = useState<boolean>(false);
  // Ctrl/Cmd+A while stealth typing selects the whole box (it has no caret, so
  // "everything" is the only selection); the next keystroke replaces it. Ref for
  // the mount-only key listener, state to paint the highlight.
  const stealthAllSelectedRef = useRef(false);
  const stealthSelectedValueRef = useRef('');
  const [stealthAllSelected, setStealthAllSelectedState] = useState(false);
  const markStealthAllSelected = useCallback((on: boolean) => {
    stealthAllSelectedRef.current = on;
    stealthSelectedValueRef.current = on ? inputValueRef.current : '';
    setStealthAllSelectedState(on);
  }, []);
  // A selection ends with the session, and with the text it covered: Esc, a
  // submit, or any other path that puts new text in the box.
  useEffect(() => {
    if (stealthAllSelectedRef.current && (!stealthTapActive || inputValue !== stealthSelectedValueRef.current)) {
      markStealthAllSelected(false);
    }
  }, [stealthTapActive, inputValue, markStealthAllSelected]);
  // Settings › Overlay › "Text size" (overlayTextSize.ts): the size of what is
  // read and typed here. It changes how tall the content is and nothing about
  // how the panel follows it: widths, scroll limits and curves are the same at
  // every size.
  const overlayTextSize = useOverlayTextSize();
  const stealthTapActiveRef = useRef<boolean>(false);
  const caretMirrorRef = useRef<HTMLDivElement>(null);
  // While the stealth hook is engaged the input is never DOM-focused (always
  // on Windows), so the browser does not scroll it to the insertion point as
  // text is appended: a sentence longer than the box stays pinned to its start
  // and the drawn caret runs off past the right edge. Scroll the input to its
  // end and give the caret mirror the same offset, so the glyphs and the caret
  // shift together and the caret stays on the last character. A new text size
  // changes the line's width, so it runs again for that.
  useLayoutEffect(() => {
    const input = textInputRef.current;
    const mirror = caretMirrorRef.current;
    if (!stealthTapActive || !input || !mirror) return;
    input.scrollLeft = input.scrollWidth;
    mirror.scrollLeft = input.scrollLeft;
  }, [stealthTapActive, inputValue, overlayTextSize]);
  // True when the click-to-engage stealth path is safe. False when an IME
  // (Pinyin / Hangul / Kanji / …) is enabled in macOS HIToolbox: the tap
  // captures below the IME so composition would never reach the chat box.
  // Resolved once on mount via IPC (default true so non-macOS / probe
  // failure falls back to existing behaviour).
  const stealthAutoEngageOkRef = useRef<boolean>(true);
  // True when CGEventTap is available on this platform. Defaults false so input remains clickable until availability is confirmed.
  const isCgEventTapAvailableRef = useRef<boolean>(false);
  // Latest-handler ref so the captured-key listener (mounted with [] deps)
  // calls the CURRENT handleManualSubmit closure — not the one captured at
  // first render, which reads inputValue="" and silently no-ops on submit.
  // Updated on every render below.
  const handleManualSubmitRef = useRef<() => void>(() => {});
  /** Blocks concurrent typed submits (double-click / key repeat) before React state updates. */
  const manualSubmitInFlightRef = useRef(false);
  // A question typed while the previous answer still streams (2026-11-06). The
  // flag above used to stay set until that answer FINISHED, so Enter did
  // nothing and the question sat in the box. It is now released once the
  // question is sent; main stops the older stream. The older stream's last
  // tokens, done and error are kept out of the new card: from a send until
  // main's gemini-stream-started for it, every desktop chat event is an older
  // stream's, and after it the floor is that stream's id minus one
  // (isStaleDesktopChatEvent). The sequence number keeps a replaced send's own
  // error path off the new card.
  const awaitingChatStreamStartRef = useRef(false);
  const replacedChatStreamFloorRef = useRef<number | null>(null);
  const manualSubmitSeqRef = useRef(0);
  // Refs only, so the stream listeners (mounted once) can call any render's copy.
  const staleDesktopChatEvent = (streamId: unknown, source: unknown) => isStaleDesktopChatEvent(
    { awaitingStart: awaitingChatStreamStartRef.current, floor: replacedChatStreamFloorRef.current },
    typeof streamId === 'number' ? streamId : undefined,
    typeof source === 'string' ? source : undefined,
  );
  const lastManualSubmitRef = useRef<{ text: string; atMs: number } | null>(null);
  /** Blocks duplicate quick-action LLM calls (Clarify, Follow-up, Brainstorm, Answer). */
  const overlayActionInFlightRef = useRef(new Set<string>());
  // Those of them whose answer is no longer wanted: stopped, or (Code hint and
  // Brainstorm) replaced by another one. What still arrives for them is not
  // shown (src/lib/overlayPressAnswers.mjs).
  const mutedPressesRef = useRef(new Set<string>());
  // Those still waiting here for their page or screenshot: the engine has not been asked yet.
  const waitingPressesRef = useRef(new Set<string>());
  const lastOverlayActionRef = useRef<{ key: string; atMs: number } | null>(null);
  // Set when the user tried to engage the tap but Accessibility isn't
  // granted yet. Renders the inline permission banner so we never silently
  // fail — Cluely's onboarding is its UX moat; we mirror it.
  const [stealthPermissionMissing, setStealthPermissionMissing] = useState<boolean>(false);
  // Set when KeybindManager reports the stealth-typing global shortcut
  // failed to register (OS already owns it — common with Cmd+Shift+Space
  // if another app claimed it, or with the macOS input source switcher
  // in some configs). Stores the attempted accelerator so the banner can
  // tell the user exactly what conflicted.
  const [stealthHotkeyConflict, setStealthHotkeyConflict] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const rafDimUpdateRef = useRef<number | null>(null);
  const codeExpandedRef = useRef(false);
  // Set when token streaming has proven the current row is code before React has
  // mounted a [data-code-msg] row. While true, the visibility scanner must not
  // immediately contradict eager expansion and schedule a collapse.
  const eagerCodeExpansionHoldRef = useRef(false);
  const animationControlsRef = useRef<ReturnType<typeof animate> | null>(null);
  // The width the latest startTransition was sent to — so a collapsed width
  // that changes mid-flight can tell a panel heading to the OLD collapsed width
  // from one heading somewhere else.
  const transitionTargetRef = useRef<number | null>(null);
  // Honors the OS "Reduce Motion" accessibility setting (WCAG 2.3.3). When the
  // user prefers reduced motion we SNAP the shell width instead of springing it
  // — same final state, zero animated travel. A ref (not state) so the
  // streaming-hot startTransition reads it without a re-render; refreshed live
  // by the matchMedia listener below so toggling the OS setting takes effect
  // without an app restart.
  const prefersReducedMotionRef = useRef(
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  // Wall-clock deadline until which the CSS width animation is running. The OS
  // window is a FIXED WIDTH (OVERLAY_WINDOW_WIDTH = 732) and never
  // width-resizes; only the CSS panel animates 600↔732 centered inside it.
  // But that CSS width change reflows content HEIGHT every frame, firing the
  // ResizeObserver ~60×, and a height setBounds on every one re-rasterizes
  // the transparent backdrop-blur window → flicker. So while now < this
  // deadline the ResizeObserver's own height reporting is SUPPRESSED; the
  // width animation instead drives a single RATE-LIMITED (~30fps) height
  // channel itself + one authoritative settle at onComplete (see
  // startTransition). (Width is never reported as anything but the fixed 732,
  // so there is no width setBounds to suppress — that is the whole point.)
  //
  // A self-expiring DEADLINE (not a boolean cleared by framer's onComplete) is
  // deliberate: framer's stop() does NOT fire onComplete, so a boolean could
  // stick true forever on an interrupted/retargeted animation and permanently
  // freeze height reporting. A deadline lapses on its own. Set to 0 to release
  // immediately (session reset).
  const heightReportSuppressedUntilRef = useRef(0);
  // True for the duration of a user resize drag. Declared up here because the
  // ResizeObserver (above the drag handler) gates its height reporting on it.
  const isResizingRef = useRef(false);
  // ── Streaming-height headroom-buffer state ────────────────────────────
  // See STREAMING_HEIGHT_GROW_BUFFER_PX's comment near the top of this file
  // for the full rationale (an earlier springed/interpolated version of this
  // was unsafe: it let the native window lag behind contentRef's real,
  // instantly-laid-out height, clipping the footer chrome). This tracks the
  // height we've most recently told the OS window during the CURRENT stream
  // — always measured-height + buffer, so it's always >= the real content.
  const streamingHeightCommittedRef = useRef(-1);
  // Which streaming message this state belongs to. A change means a brand
  // new answer card just started — that first measurement should commit
  // fresh (with its own buffer), not be compared against whatever the
  // previous (unrelated) message left behind.
  const streamingHeightStreamIdRef = useRef<string | null>(null);
  // Indirection so the ResizeObserver effect (declared further up the
  // component, before driveStreamingHeight exists) can call "whatever the
  // current driveStreamingHeight closure is" without referencing the `const`
  // itself before its declaration runs (a real TDZ crash, not just a lint
  // warning — unlike reading a ref's `.current` inside a callback body that
  // only executes after the full render has completed, a dependency array is
  // evaluated immediately at that line). Kept in sync by a plain assignment
  // right after driveStreamingHeight is created below — no effect needed,
  // since refs don't need to participate in the render/commit cycle.
  const driveStreamingHeightRef = useRef<(height: number) => void>(() => {});
  // Stability gate for code-visibility transitions. Scroll fires at ~60Hz; this
  // debounces the scanner so a code block flickering across the viewport edge
  // during a fast scroll does not issue a transition on every frame. The width
  // animation is now an interrupt-safe SPRING that retargets with velocity
  // continuity (so a mid-flight re-trigger no longer hitches — that was the old
  // bezier-restart stutter), but the gate is still worth keeping: it batches
  // rapid edge-crossings into one committed direction and avoids needless
  // animate() churn. The pending visibility must hold its new state for
  // STABILITY_MS before we commit.
  const stableVisibilityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingVisibilityRef = useRef<boolean | null>(null);
  // Sticky-bottom across expand/contract. Captured at the start of each
  // transition: if the chat was scrolled to (or within 8 px of) the bottom,
  // the rAF loop pins scrollTop to bottom on every spring frame so the
  // bottom of the conversation stays visually pinned as scrollMaxH grows.
  // iMessage does the same when its window resizes.
  const wasAtBottomRef = useRef<boolean>(true);
  // Captures data from onCaptureAndProcess before the React state flush so
  // handleWhatToSay() can access it even in React 18 concurrent mode (where
  // a plain setTimeout(0) may fire before setAttachedContext flushes).
  const pendingCaptureRef = useRef<{ path: string; preview: string } | null>(null);
  // ⌘/Ctrl+H captures still in flight. A send pressed in that ~0.5 s gap waits
  // for them and takes them along (src/lib/pendingScreenshots.mjs).
  const pendingShotsRef = useRef(createPendingScreenshots<{ path: string; preview: string }>());

  // Latent Context State (Screenshots attached but not sent)
  const [attachedContext, setAttachedContext] = useState<
    Array<{ path: string; preview: string; formulaCapture?: string }>
  >([]);
  // Phone Mirror: preview → path of every screenshot the tray held lately, so a
  // sent question card (which keeps only previews) can name its screenshots.
  const phoneShotPathsRef = useRef(new Map<string, string>());
  const phoneSentShotCardsRef = useRef(new Set<string>());
  // The tray as of the last render, for listeners registered once.
  const attachedContextRef = useRef(attachedContext);

  // Settings State with Persistence
  const [isUndetectable, setIsUndetectable] = useState(false);
  // Direct Assist is a persisted SettingsManager flag (default OFF, with a
  // main-process kill switch). It is deliberately not mirrored to localStorage:
  // every renderer must observe the same effective value the backend enforces.
  const [directAssistEnabled, setDirectAssistEnabled] = useState(false);
  const [hideChatHidesWidget, setHideChatHidesWidget] = useState(() => {
    const stored = localStorage.getItem('natively_hideChatHidesWidget');
    return stored ? stored === 'true' : true;
  });

  // Active mode name. (A mode/sources chip rendered here briefly on
  // 2026-07-31 and was removed on user feedback — the zero-sources signal
  // lives in Settings' per-file index badges and the [V3] attachedFiles log
  // field instead.)
  const [activeModeLabel, setActiveModeLabel] = useState<string | null>(null);
  const [llmProviderLabel, setLlmProviderLabel] = useState<string>('unknown');
  const [llmPrivacyLabel, setLlmPrivacyLabel] = useState<string | null>(null);
  const [screenContextStatus, setScreenContextStatus] = useState<
    'not_available' | 'available' | 'failed'
  >('not_available');
  const [latestUsedImageInput, setLatestUsedImageInput] = useState(false);
  // Vision-first provenance — populated from the generateWhatToSay response.
  const [latestVisionProviderUsed, setLatestVisionProviderUsed] = useState<string | undefined>(
    undefined,
  );
  const [latestVisionModelUsed, setLatestVisionModelUsed] = useState<string | undefined>(undefined);
  const [latestVisionFailureReason, setLatestVisionFailureReason] = useState<string | undefined>(
    undefined,
  );

  useEffect(() => {
    // Load initial active mode name
    window.electronAPI
      ?.modesGetActive?.()
      .then((mode: { name: string } | null) => setActiveModeLabel(mode?.name ?? null))
      .catch(() => {});
    // Live-update whenever mode is activated/deactivated
    const unsub = window.electronAPI?.onModeChanged?.(
      (data: { id: string | null; name: string | null }) => {
        setActiveModeLabel(data.name);
        // Defect G (2026-08-01): a mode switch must tear down in-flight chat
        // UI state, not just relabel the badge — otherwise an answer planned
        // under the old mode keeps its placeholder alive and lands visually
        // as the NEW mode's answer. cancelActiveChatStream stops the active
        // stream (main-side gemini-chat-stream-stop), finalizes any partial
        // text, and drops a tokenless placeholder; committed history rows are
        // never touched. Referencing it inside this closure (not the deps
        // array) is deliberate: it is declared later in the component, so the
        // deps array would evaluate it in its temporal dead zone at first
        // render, while this IPC callback only ever runs after mount. It is a
        // stable useCallback, so no re-subscription is needed.
        cancelActiveChatStream();
      },
    );
    return () => unsub?.();
  }, []);

  useEffect(() => {
    window.electronAPI?.skillsRefresh?.()
      // Filter disabled skills out of the autocomplete picker as a defensive
      // measure — the SkillsManager still carries an `enabled` field (set via
      // a future IPC that doesn't exist yet today) and the server-side gate
      // in ipcHandlers.ts honors it. Today every skill returned by
      // skillsRefresh has enabled === true, so this filter is a no-op; once
      // a future feature exposes disable, the picker already filters correctly.
      .then((list: SkillSummary[]) => setAvailableSkills(
        Array.isArray(list) ? list.filter(s => s.enabled !== false) : [],
      ))
      .catch(() => {});
  }, []);

  // NOTE: live-refresh subscription removed (onSkillsChanged broadcast went
  // with the toggle UI). The picker is fetched once on mount. Users who
  // delete a skill in Settings then switch back to the overlay will see a
  // stale autocomplete until the next mount — acceptable for v1. A future
  // fix could re-fetch on overlay focus, but that's a polish item separate
  // from this feature.

  useEffect(() => {
    let mounted = true;
    const loadLlmRoute = async () => {
      const config = await window.electronAPI?.getCurrentLlmConfig?.().catch(() => null);
      if (!mounted || !config) return;
      setLlmProviderLabel(formatProviderLabel(config.provider));
      setLlmPrivacyLabel(
        config.provider === 'ollama' || config.provider === 'codex-cli'
          ? 'Local/private route'
          : config.provider === 'custom'
            ? 'Custom endpoint route'
            : null,
      );
    };
    loadLlmRoute();
    const unsub = window.electronAPI?.onModelChanged?.(() => {
      loadLlmRoute();
    });
    return () => {
      mounted = false;
      unsub?.();
    };
  }, []);

  // Model Selection State
  const [currentModel, setCurrentModel] = useState<string>('gemini-3-flash-preview');
  // Human-readable label for `currentModel`. Authoritative source is the
  // `getCurrentLlmConfig.displayName` IPC field (always fresh, including for
  // custom-provider UUIDs whose user-defined name can change while the
  // overlay is open). Falls back to `currentModel` itself if the IPC has not
  // resolved yet.
  const [currentModelDisplayName, setCurrentModelDisplayName] = useState<string>('gemini-3-flash-preview');

  const refreshCurrentModel = useCallback(async () => {
    try {
      const config = await window.electronAPI?.getCurrentLlmConfig?.();
      if (!config) return;
      // `modelId` is the stable identifier (UUID for custom providers).
      setCurrentModel(config.modelId);
      if (config.displayName) setCurrentModelDisplayName(config.displayName);
      chatProviderLabelRef.current = config.provider ? modelSelectorGroupLabel(config.provider) : '';
    } catch {
      // Non-fatal: keep last known values.
    }
  }, []);

  // A failure on any answer path other than Direct Assist (a quick action, a
  // typed or spoken question on the legacy stream, an engine error) arrives as
  // whatever was thrown. It is sorted into the same data a direct-ask failure
  // carries, so the row draws DirectAssistNotice: the cause in words, never
  // an emoji cross and a dump. `text` is the one plain sentence Copy takes.
  // Reads through refs: the callers are long-lived IPC subscriptions.
  const chatProviderLabelRef = useRef('');
  const chatFailureT = useRef(t);
  chatFailureT.current = t;
  // An answer that arrives long after its question says which question it
  // answers, as a note above it (it used to be written into the answer as
  // "(Late answer to: …)"). The note is set on the live row, which the
  // finalize keeps; with no live row to carry it, the old prefix is the
  // fallback, so the label is never lost.
  const labelLateAnswer = useCallback((liveRowId: string | null, question: string | undefined, answer: string) => {
    if (!question) return answer;
    if (liveRowId == null) return `${chatNoteText({ kind: 'late', question }, chatFailureT.current)}\n\n${answer}`;
    setMessages((prev) => prev.map((m) => (m.id === liveRowId ? { ...m, note: { kind: 'late', question } } : m)));
    return answer;
  }, []);

  // The engine's own sentence for a provider failure has arrived as the
  // answer: the notice posted for its raw error a moment before said the same
  // thing, so it goes. Only while it is still the last row, so an older notice
  // is never removed.
  const takeBackWhatToSayNotice = useCallback((answer: string | null | undefined) => {
    if (!isProviderFailureSentence(answer)) return;
    setMessages((prev) => (prev[prev.length - 1]?.intent === WHAT_TO_SAY_ERROR_INTENT ? prev.slice(0, -1) : prev));
  }, []);
  const failedLine = useCallback((raw: unknown): { text: string; failure: DirectAssistAnswerFailure } => {
    const failure = chatFailureFromError(raw, { provider: chatProviderLabelRef.current });
    reportAnswerFailed(failure, raw);
    return { text: directAssistFailureText(failure, chatFailureT.current), failure };
  }, []);
  // An answer that ended without a word.
  const emptyAnswerLine = useCallback((): { text: string; failure: DirectAssistAnswerFailure } => {
    const failure: DirectAssistAnswerFailure = { code: 'INCOMPLETE_STREAM', message: '', provider: chatProviderLabelRef.current || undefined };
    reportAnswerFailed(failure);
    return { text: directAssistFailureText(failure, chatFailureT.current), failure };
  }, []);

  useEffect(() => {
    refreshCurrentModel();
  }, [refreshCurrentModel]);

  useEffect(() => {
    if (!window.electronAPI?.onModelChanged) return;
    const unsubscribe = window.electronAPI.onModelChanged(() => {
      // Re-fetch so displayName stays in sync with the active model — covers
      // custom-provider renames that don't otherwise trigger a refresh.
      refreshCurrentModel();
    });
    return () => unsubscribe();
  }, [refreshCurrentModel]);

  useEffect(() => {
    let mounted = true;
    window.electronAPI?.getDirectAssistEnabled?.()
      .then((enabled) => {
        if (mounted) setDirectAssistEnabled(enabled === true);
      })
      .catch(() => {
        if (mounted) setDirectAssistEnabled(false);
      });
    const unsubscribe = window.electronAPI?.onDirectAssistEnabledChanged?.((enabled) => {
      if (mounted) setDirectAssistEnabled(enabled === true);
    });
    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, []);

  // Glass and modern keep a dark panel under the light app theme; default and
  // lavender follow the app. Text drawn ON the panel (message rows, inline
  // code, quotes, answer labels) goes by this, not by isLightTheme: under the
  // light app theme glass and modern painted near-black text on their dark
  // panel (support report, 2026-11-30).
  const isLightSurface = interfaceThemeSurface(interfaceTheme, isLightTheme ? 'light' : 'dark') === 'light';
  // Lavender's code sits in a well of its own glass (2026-10-30), light or
  // dark with the app (2026-10-31), so it takes the matching code theme.
  const useDarkCodeTheme = !isLightSurface;
  const codeTheme = useDarkCodeTheme ? vividDarkCodeTheme : oneLight;
  const codeLineNumberColor = useDarkCodeTheme ? VIVID_DARK_LINE_NUMBER_COLOR : 'rgba(24,24,24,0.4)';
  // Header only shows for the light theme and the modern/glass interface
  // themes (which already have their own header CSS via
  // [data-interface-theme] variables) — the new vivid-black default dark
  // theme drops the header row in favor of a floating hover-reveal language
  // tag + copy button (see HighlightedCode / StreamingHighlightedCode).
  const showCodeHeader = !useDarkCodeTheme || isModernTheme || isGlassTheme || isLavenderTheme;
  const appearance = useMemo(
    () =>
      isCssOwnedInterfaceTheme(interfaceTheme)
        ? getGlassOverlayAppearance()
        : getOverlayAppearance(overlayOpacity, isLightTheme ? 'light' : 'dark'),
    [overlayOpacity, isLightTheme, interfaceTheme],
  );
  const overlayPanelClass = 'overlay-text-primary';
  const codeBlockClass = 'overlay-code-block-surface';
  const codeHeaderClass = 'overlay-code-header-surface';
  const codeHeaderTextClass = 'overlay-text-muted';
  const quickActionClass = 'overlay-chip-surface overlay-text-interactive';
  const inputClass = `aurora-focus overlay-input-surface overlay-input-text`;
  const controlSurfaceClass = 'overlay-control-surface overlay-text-interactive';

  // PERF: hoist ReactMarkdown `components` maps for every streaming intent
  // into a single useMemo so their identity is stable across renders. Each
  // inline <ReactMarkdown components={{...}}> would create a fresh object
  // literal per render — defeating ReactMarkdown's internal render-bailout.
  //
  // ALL 6 message-intent branches stream tokens (per IntelligenceEngine emits):
  //   - standard:              plain system text bubbles (fallback render)
  //   - codeText:              text parts inside a code-bubble
  //   - whatToAnswerText:      `what_to_answer` card body (suggested_answer_token;
  //                            emerald theme)
  //   - recapText:             `recap` body (recap_token; indigo theme)
  //   - followUpQuestionsText: `follow_up_questions` body
  //                            (follow_up_questions_token; amber theme)
  //   - shortenText:           `shorten` body — IMPORTANT: shorten streams
  //                            via refined_answer_token with intent='shorten'
  //                            (IntelligenceEngine.ts:406, triggered by
  //                            handleFollowUp('shorten') at line 2657);
  //                            cyan theme.
  //
  // No intent is rendered with an inline `components={{...}}` literal.
  const mdComponents = useMemo(
    () => ({
      standard: {
        img: MarkdownImage,
        p: ({ node, ...props }: any) => (
          <p className="mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14 whitespace-pre-wrap" {...props} />
        ),
        strong: ({ node, ...props }: any) => (
          <strong className="font-semibold overlay-hotword" {...props} />
        ),
        em: ({ node, ...props }: any) => (
          <em className="italic opacity-90 overlay-text-secondary" {...props} />
        ),
        ul: ({ node, ...props }: any) => (
          <ul className="list-disc ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />
        ),
        ol: ({ node, ...props }: any) => (
          <ol className="list-decimal ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />
        ),
        li: ({ node, ...props }: any) => <li className="pl-1 mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14" {...props} />,
        code: ({ node, className, children, ...props }: any) => {
          const match = /language-([\w+#-]+)/.exec(className || '');
          const isBlock = isBlockCode(className, String(children));
          if (isBlock) {
            const lang = match ? match[1] : '';
            const code = String(children).replace(/\n$/, '');
            return (
              <HighlightedCode
                code={code}
                lang={lang}
                isLightTheme={isLightTheme}
                codeTheme={codeTheme}
                codeBlockClass={codeBlockClass}
                codeHeaderClass={codeHeaderClass}
                codeHeaderTextClass={codeHeaderTextClass}
                codeLineNumberColor={codeLineNumberColor}
                appearance={appearance}
                isModernTheme={isModernTheme}
                isGlassTheme={isGlassTheme}
                showCodeHeader={showCodeHeader}
              />
            );
          }
          return (
            <code
              className={`overlay-inline-code-surface rounded px-1 py-0.5 text-ov-13 font-mono ${isLightSurface ? 'text-slate-800' : ''}`}
              {...props}
            >
              {children}
            </code>
          );
        },
        a: ({ node, ...props }: any) => (
          <a
            className="underline hover:opacity-80"
            target="_blank"
            rel="noopener noreferrer"
            {...props}
          />
        ),
      },
      codeText: {
        img: MarkdownImage,
        p: ({ node, ...props }: any) => (
          <p className="mb-[2.5px] last:mb-0 leading-[1.45] whitespace-pre-wrap text-ov-14" {...props} />
        ),
        strong: ({ node, ...props }: any) => (
          <strong className="font-bold opacity-100 overlay-text-strong" {...props} />
        ),
        em: ({ node, ...props }: any) => (
          <em className="italic overlay-text-secondary" {...props} />
        ),
        ul: ({ node, ...props }: any) => (
          <ul className="list-disc ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />
        ),
        ol: ({ node, ...props }: any) => (
          <ol className="list-decimal ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />
        ),
        li: ({ node, ...props }: any) => <li className="pl-1 mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14" {...props} />,
        h1: ({ node, ...props }: any) => (
          <h1 className="text-ov-15 font-bold mb-[2.5px] mt-1.5 leading-[1.45] overlay-text-strong uppercase tracking-wide" {...props} />
        ),
        h2: ({ node, ...props }: any) => (
          <h2 className="text-ov-13 font-bold mb-[2.5px] mt-1 leading-[1.45] overlay-text-strong uppercase tracking-wide" {...props} />
        ),
        h3: ({ node, ...props }: any) => (
          <h3 className="text-ov-13 font-semibold mb-[2.5px] mt-1 leading-[1.45] overlay-text-primary" {...props} />
        ),
        code: ({ node, ...props }: any) => (
          <code
            className="overlay-inline-code-surface rounded px-1 py-0.5 text-ov-13 font-mono whitespace-pre-wrap"
            {...props}
          />
        ),
        blockquote: ({ node, ...props }: any) => (
          <blockquote
            className={`border-l-2 pl-3 italic my-1 ${isLightSurface ? 'border-slate-300 text-slate-600' : 'border-slate-700 text-slate-400'}`}
            {...props}
          />
        ),
        a: ({ node, ...props }: any) => (
          <a
            className="hover:underline text-accent-primary hover:text-accent-hover"
            target="_blank"
            rel="noopener noreferrer"
            {...props}
          />
        ),
      },
      whatToAnswerText: {
        img: MarkdownImage,
        p: ({ node, ...props }: any) => <p className="mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14 whitespace-pre-wrap" {...props} />,
        strong: ({ node, ...props }: any) => (
          <strong
            className="font-semibold overlay-hotword"
            {...props}
          />
        ),
        em: ({ node, ...props }: any) => (
          <em
            className="italic opacity-90 overlay-text-secondary"
            {...props}
          />
        ),
        ul: ({ node, ...props }: any) => (
          <ul className="list-disc ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />
        ),
        ol: ({ node, ...props }: any) => (
          <ol className="list-decimal ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />
        ),
        li: ({ node, ...props }: any) => <li className="pl-1 mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14" {...props} />,
      },
      recapText: {
        img: MarkdownImage,
        p: ({ node, ...props }: any) => <p className="mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14 whitespace-pre-wrap" {...props} />,
        strong: ({ node, ...props }: any) => (
          <strong
            className="font-bold opacity-100 overlay-text-strong"
            {...props}
          />
        ),
        ul: ({ node, ...props }: any) => <ul className="list-disc ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />,
        li: ({ node, ...props }: any) => <li className="pl-1 mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14" {...props} />,
      },
      followUpQuestionsText: {
        img: MarkdownImage,
        p: ({ node, ...props }: any) => <p className="mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14 whitespace-pre-wrap" {...props} />,
        strong: ({ node, ...props }: any) => (
          <strong
            className="font-bold opacity-100 overlay-text-strong"
            {...props}
          />
        ),
        ul: ({ node, ...props }: any) => <ol className="list-decimal ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />,
        ol: ({ node, ...props }: any) => <ol className="list-decimal ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />,
        li: ({ node, ...props }: any) => <li className="pl-1 mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14" {...props} />,
      },
      shortenText: {
        img: MarkdownImage,
        p: ({ node, ...props }: any) => <p className="mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14 whitespace-pre-wrap" {...props} />,
        strong: ({ node, ...props }: any) => (
          <strong
            className="font-semibold overlay-hotword"
            {...props}
          />
        ),
        ul: ({ node, ...props }: any) => <ul className="list-disc ml-ov-4 mt-[2.5px] mb-[2.5px] space-y-0 leading-[1.45] text-ov-14" {...props} />,
        li: ({ node, ...props }: any) => <li className="pl-1 mb-[2.5px] last:mb-0 leading-[1.45] text-ov-14" {...props} />,
      },
    }),
    [isLightSurface],
  );

  // ── Code-expansion spring ────────────────────────────────────────────────
  // Architecture: the OS window is a FIXED WIDTH (732 = SHELL_WIDTH_EXPANDED)
  // for its whole visible lifetime; only the CSS panel animates 600↔732,
  // CENTERED (mx-auto) inside it. Width motion is PURELY renderer-side — no
  // width setBounds ever, so the window's X origin never moves, the panel's
  // center is pixel-stable (symmetric growth), and the pill aux window
  // (centered over this window by the main process) is pixel-STATIONARY.
  // The TopPill and resize toggle live in their own aux BrowserWindows
  // (OverlayAuxWindows.tsx); the toggle rides the panel's live top-right
  // corner via the sendOverlayToggleAnchor stream below.
  //
  // The collapsed state leaves 66px transparent margins each side INSIDE this
  // window; they are click-through via the hover hit-test effect below
  // (setOverlayHoverInteractive), so they don't swallow clicks meant for apps
  // beneath — while the painted panel is ALWAYS interactive (drag-safe).
  //
  // `shellWidth` is a MotionValue driven by OVERLAY_RESIZE_SPRING and bound
  // directly to the panel's CSS `width`. Content reflows to the real panel width
  // on every frame (correct at every in-between width — no clip/scale/transform).
  // Only HEIGHT flows to the OS, via the ResizeObserver / reportShellSize (and
  // a rate-limited channel during the tween).
  // The overlay's size is NOT remembered across launches or meetings: every
  // meeting starts in the default state (154 tall at rest, 732 wide), and a
  // manual size lasts for the meeting it was made in. Evin (2026-09-07): "when
  // a new session starts no need to remember last session's size". Older
  // builds persisted it in localStorage; those keys are cleared once here so
  // they cannot resurface if a later build reads them again.
  const restoredOverlaySize: { width: number | null; height: number | null } = useState(() => {
    clearCustomOverlaySize(typeof window !== 'undefined' ? window.localStorage : null);
    return { width: null, height: null };
  })[0];
  // ── Overlay window size ───────────────────────────────────────────────────
  // The OS window's width used to be a compile-time constant (732). It is now a
  // value the USER can change by dragging a resize handle — but it is still
  // FIXED for the entire lifetime of an expand/collapse spring, so there is
  // still no width setBounds during an animation (the flicker that the old
  // fixed-width design existed to prevent).
  //
  // Critically, this is the SINGLE SOURCE OF TRUTH: the three consumers that
  // derive geometry from the window width — the toggle aux window's anchor
  // (sendOverlayToggleAnchor below), the settings/model popover margin
  // (WindowHelper.getOverlayPanelLeftMargin) and the click-through hover gate —
  // all read it, so they cannot disagree about how wide the window is.
  // See src/lib/overlayCustomSize.mjs for the full rationale.
  // Two different numbers, previously conflated into one:
  //   customWindowWidth  — what the USER pinned. Persisted. Drives the REQUEST.
  //   appliedWindowWidth — what the main process actually granted after its
  //                        floor(workArea * 0.9) clamp. Session-only. Drives
  //                        every geometry consumer, so the panel never renders
  //                        wider than the window it lives in.
  // Collapsing them made a clamp sticky: on a display too small for the 732
  // default the clamped value became the renderer's "custom" width and was
  // re-requested verbatim forever, so moving to a larger display never restored
  // the default.
  const [customWindowWidth, setCustomWindowWidth] = useState<number | null>(
    restoredOverlaySize.width,
  );
  const [appliedWindowWidth, setAppliedWindowWidth] = useState<number | null>(null);
  // The pinned window HEIGHT is a ref, not state: nothing RENDERS from its
  // VALUE (the scroll budget flows through the `verticalCap` motion value, and
  // the size reporters read it imperatively), so holding it in state would only
  // add a re-render of this whole component on every frame of a height drag.
  const customOverlayHeightRef = useRef<number | null>(restoredOverlaySize.height);
  // WHETHER a height is pinned is state, because one thing does render from
  // it: the chat viewport must be mounted to absorb a pinned height, even with
  // no messages yet. It flips only on pin/unpin events (grab, reset, restore)
  // — never per frame — so it costs no re-render during a drag.
  const [heightPinned, setHeightPinned] = useState(restoredOverlaySize.height !== null);
  // A pin has two lives, mirroring manualWidthOverrideRef: a LID for the
  // answer it was taken on (the chat scrolls inside the chosen size, so a long
  // chat can be shrunk and stay shrunk), and only a FLOOR once the NEXT answer
  // starts — the overlay then grows to show that answer, with the unchanged
  // auto budget, instead of streaming it into a slot the user reads as "no
  // answer". True after a drag and on restore; false at the first token of a
  // new stream (the same moment the width pin is relinquished).
  const heightPinIsCeilingRef = useRef(restoredOverlaySize.height !== null);
  // The stream (if any) that was live when the pin was taken. Tokens of THAT
  // stream keep the ceiling (the user sized the overlay around the answer in
  // progress); the first token of any OTHER stream relaxes it. Keyed on the
  // id rather than on "id not yet reserved", because a typed question
  // reserves its streaming id before its first token arrives.
  const heightPinStreamIdRef = useRef<string | null>(null);

  // The panel fills the window when expanded; the collapsed width scales with
  // it. With no custom size that is 720 expanded and 604 collapsed (widened
  // from 590 so Interview Mode's Brainstorm row fits; see
  // OVERLAY_DEFAULT_COLLAPSED_WIDTH). Recomputed per render like
  // the old literals were — every dependency array that listed the literals
  // already lists these, so no memoisation is needed or wanted.
  // What we ASK the OS for — the user's pin, else the default. Never the
  // clamped result, or a clamp would latch permanently.
  const REQUESTED_WINDOW_WIDTH = customWindowWidth ?? OVERLAY_DEFAULT_WINDOW_WIDTH;
  // What the window actually IS. All anchor/hover-gate/OS geometry uses this.
  const WINDOW_WIDTH = appliedWindowWidth ?? REQUESTED_WINDOW_WIDTH;
  // The panel is inset from the window by OVERLAY_PANEL_INSET on every side
  // (the padding on contentRef below), so that undetectable mode's ring has
  // transparent room to paint OUTSIDE the card. Before this the expanded panel
  // WAS the window width edge-to-edge, and the card was flush to the window on
  // all four sides — measured live at y=0 in a 154px window — so an outward
  // ring was clipped away entirely on the vertical axis and at full width on
  // the horizontal one.
  //
  // The window keeps its exact previous numbers: every OS-facing value (the
  // startup-slide birth width, the display budgets, persisted custom sizes, the
  // min/max clamps in overlayCustomSize) is still expressed in window terms and
  // is untouched. Only the PANEL gets narrower, by 2 x the inset.
  //
  // Horizontal slack is not a new idea here — the collapsed panel has always
  // sat 66px in from each window edge, and panelLeft/mx-auto/the hover gate/the
  // toggle anchor all already handle a panel narrower than its window. What is
  // new is that the slack now also exists on the VERTICAL axis, and at the
  // panel's fully expanded width.
  const SHELL_WIDTH_EXPANDED = WINDOW_WIDTH - OVERLAY_PANEL_INSET * 2;
  // The quick-action row's single-line width, measured from a hidden copy of
  // the row (0 until the first measure). The collapsed panel grows past its
  // default only as far as the row needs, so the five buttons picked in
  // Settings › Overlay never push one onto a second line in any language.
  // See the measuring effect after handleManualResizeToggle.
  const [quickRowNeed, setQuickRowNeed] = useState(0);
  const SHELL_WIDTH_COLLAPSED = collapsedWidthForRow(
    collapsedWidthFor(SHELL_WIDTH_EXPANDED),
    SHELL_WIDTH_EXPANDED,
    quickRowNeed,
  );
  // The same rule at the DEFAULT window, for the reset paths (session reset,
  // double-click reset). They live in long-lived callbacks, so they read it
  // through a ref rather than closing over this render's value.
  const defaultCollapsedForRowRef = useRef(defaultCollapsedPanelWidth());
  defaultCollapsedForRowRef.current = collapsedWidthForRow(
    defaultCollapsedPanelWidth(),
    panelWidthForWindow(OVERLAY_DEFAULT_WINDOW_WIDTH),
    quickRowNeed,
  );
  // The OS overlay window's width. Equals SHELL_WIDTH_EXPANDED always (the
  // panel fills the window edge-to-edge when expanded), and at its default
  // equals WindowHelper.OVERLAY_DEFAULT_WIDTH (the window's birth width — the
  // startup-slide invariant).
  const OVERLAY_WINDOW_WIDTH = WINDOW_WIDTH;
  // Latest-value ref for the two long-lived subscriptions below (the toggle
  // anchor stream and the hover gate). They must read the LIVE window width but
  // must NOT re-subscribe when it changes: a drag updates it ~30x/second, and
  // depending on it would tear down and rebuild both subscriptions every frame
  // — re-sending the hover-gate handshake IPC each time.
  const overlayWindowWidthRef = useRef(OVERLAY_WINDOW_WIDTH);
  overlayWindowWidthRef.current = OVERLAY_WINDOW_WIDTH;
  // Non-null for the duration of a resize drag: the panel's LEFT inside the
  // window, frozen at grab. While the window sits at its resize envelope the
  // centred (windowW + w)/2 formula no longer describes the panel's edge, so
  // the toggle-anchor stream sends panelLeft + w instead.
  const dragPanelLeftRef = useRef<number | null>(null);
  // The size reporters ask for this, not for the effective width.
  const requestedWindowWidthRef = useRef(REQUESTED_WINDOW_WIDTH);
  requestedWindowWidthRef.current = REQUESTED_WINDOW_WIDTH;
  // The PANEL always starts COLLAPSED. A restored custom size sizes the
  // WINDOW, not the panel's expand state — seeding the panel with the window
  // width would boot it visually expanded while codeExpandedRef and
  // isShellWide both still read "collapsed".
  const shellWidth = useMotionValue(
    collapsedPanelForWindow(restoredOverlaySize.width ?? OVERLAY_DEFAULT_WINDOW_WIDTH),
  );
  // Vertical budget cap for the chat scroll area. Default Infinity = "not yet
  // measured / unbounded", so the width-derived aesthetic max applies until we
  // know the display height. measureVerticalCap (below) sets the real value:
  // floor(workArea.height*0.9) - chrome, mirroring the main-process clamp in
  // WindowHelper.setOverlayDimensionsAnchored. This keeps total content height
  // ≤ the budget the OS window will be granted, so the footer (model selector /
  // settings / send) can never be cropped below the clamped window edge.
  const verticalCap = useMotionValue(Infinity);
  // 1 while the user has pinned a window height. widthDerivedScrollMax tops out
  // at 560, and the shell is an auto-height column, so with the width bound
  // still applied the PANEL could never exceed chrome+560 however tall the
  // WINDOW was told to be — leaving a tall transparent strip below the panel
  // that still swallowed clicks (the hover gate tests clientX only). When a
  // height is pinned, the measured cap is the only bound that should apply.
  const heightIsPinned = useMotionValue(0);
  // The pinned slot (pin − chrome, ≥ 0): the viewport's min-height whenever a
  // height is pinned, in BOTH of the pin's lives. In ceiling mode it equals
  // the cap; in floor mode it is the minimum the content may grow above.
  const pinnedRoom = useMotionValue(0);
  // scrollMaxH is the chat viewport's MAX-HEIGHT, derived from the LIVE
  // `shellWidth` motion value (the panel's actual animating width) mins'd against
  // the measured vertical budget cap. Binding it to the live width means the
  // scroll area's tall/short budget grows/shrinks IN STEP with the panel as the
  // spring runs (widthDerivedScrollMax: 320px collapsed → 560px expanded), so the
  // visible chat region tracks the panel size frame-for-frame. This is a motion
  // value bound to a style, so it updates without a React re-render.
  // A user-pinned window height does NOT get its own branch here: it is folded
  // into `verticalCap` by measureVerticalCap, which already knows the measured
  // chrome height. That keeps one code path, reuses the tested
  // verticalScrollCap helper instead of an ad-hoc `height - 160`, and — because
  // verticalCap is a motion value — makes a pure-height drag (the `s` handle,
  // which never changes shellWidth) actually recompute the scroll budget.
  const scrollMaxH = useTransform(
    [shellWidth, verticalCap, heightIsPinned],
    ([w, cap, pinned]: number[]) =>
      pinned
        ? cap
        : Math.min(
            widthDerivedScrollMax(w, {
              collapsedWidth: SHELL_WIDTH_COLLAPSED,
              expandedWidth: SHELL_WIDTH_EXPANDED,
            }),
            cap,
          ),
  );
  // A pinned height is a FLOOR on the viewport as well as a cap. The window is
  // set to the pinned height by reportShellSize; without this the panel only
  // grew when content overflowed, and everything under a short panel was
  // window with nothing painted in it — it looked like the desktop and
  // swallowed clicks. The panel and the window are one size, exactly as they
  // are under auto expand/contract; the extra room is empty chat area. Unpinned
  // the floor is 0 and the viewport is content-sized, bit-identical to before.
  // A px STRING, not a number: framer-motion appends units only for the keys
  // in motion-dom's number map, which has maxHeight but not minHeight — a bare
  // number is set as `style.minHeight = 450`, which CSSOM rejects, leaving
  // the previous value in place (verified live: the panel never grew).
  const scrollMinH = useTransform(
    [pinnedRoom],
    ([room]: number[]) => (room > 0 ? `${Math.round(room)}px` : '0px'),
  );
  // NOTE: the resize toggle and the TopPill no longer render in this window at
  // all — each lives in its OWN tiny BrowserWindow (see
  // WindowHelper.createOverlayAuxWindows + OverlayAuxWindows.tsx), positioned
  // by the main process around this window's bounds. This window contains
  // ONLY the shell card, so its rectangle has no transparent-but-interactive
  // region. State flows to them via the sendOverlayUiState broadcast below;
  // their actions come back via onOverlayUiAction.

  // isExpanded mirror for closures inside refs/observers that must not
  // re-bind on every toggle.
  const isExpandedRef = useRef(true);

  // ── Manual width override ─────────────────────────────────────────────────
  // The shell width is normally owned by the auto-resize machinery
  // (checkCodeVisibility scroll-scan + queueToken eager-expand). When the user
  // clicks the manual resize toggle we pin the width and SUSPEND auto-resize so
  // the two don't fight (e.g. user collapses while code is on-screen → scanner
  // would instantly re-expand). The override is a ref because the streaming hot
  // path (200–400 tok/s) reads it inside queueToken/checkCodeVisibility and
  // must not trigger re-renders. The button's icon is driven separately by
  // `isShellWide` (derived from the live width), not from this override.
  //
  // Cleared on: (a) session reset, (b) the first token of the NEXT answer
  // stream — so a manual pin applies to THIS answer, and the next question gets
  // fresh auto-behaviour. NOT cleared on scroll (that would spring it back open
  // the moment the user nudges the wheel — the exact fight we're killing).
  const manualWidthOverrideRef = useRef<number | null>(null);
  // A size picked while the chat is open makes every row taller or shorter in
  // one step. The view keeps its place: still at the newest text (or a held
  // answer's start, #854) if it was following, else at the same spot of the row
  // the reader had at the top. The place is noted when the pick arrives, before
  // React redraws, because the new layout no longer says where the view was.
  const textSizePlaceRef = useRef<'follow' | { row: Element; part: number } | null>(null);
  useEffect(() => subscribeOverlayTextSize(() => {
    const c = scrollContainerRef.current;
    textSizePlaceRef.current = null;
    if (!c) return;
    const atEnd = c.scrollHeight - (c.scrollTop + c.clientHeight) <= 8;
    if (!isAutoScrollSuppressed() && (atEnd || isAnswerStartHoldBinding(c))) {
      textSizePlaceRef.current = 'follow';
      return;
    }
    const top = c.getBoundingClientRect().top;
    for (const row of Array.from(c.querySelectorAll('[data-msg-id]'))) {
      const box = row.getBoundingClientRect();
      if (box.bottom <= top || box.height <= 0) continue;
      textSizePlaceRef.current = { row, part: (top - box.top) / box.height };
      return;
    }
  }), [isAutoScrollSuppressed, isAnswerStartHoldBinding]);
  useLayoutEffect(() => {
    const place = textSizePlaceRef.current;
    textSizePlaceRef.current = null;
    if (!place) return;
    const keep = () => {
      const c = scrollContainerRef.current;
      if (!c) return;
      if (place === 'follow') {
        if (isAutoScrollSuppressed()) return;
        const target = followTargetFor(c);
        c.scrollTop = target;
        // Held at an answer's start (#854): the pill is there when the answer
        // now runs past the view, and gone when all of it fits.
        setJumpToLatestVisible(target < c.scrollHeight - c.clientHeight - 1);
      } else {
        const box = place.row.getBoundingClientRect();
        c.scrollTop += box.top + place.part * box.height - c.getBoundingClientRect().top;
      }
      // Our own write, so it does not read as the user scrolling.
      lastScrollTopRef.current = c.scrollTop;
    };
    // The question box changed height with the text, and the chat's limit is
    // measured again from it on the next frame.
    const settled = () => {
      if (place === 'follow') return keep();
      // Shorter text can bring a reader who had scrolled up to the newest line.
      // That is the bottom reached by hand: follow the next answer again.
      const c = scrollContainerRef.current;
      if (c && isAutoScrollSuppressed() && c.scrollHeight - c.clientHeight - c.scrollTop <= 2) resumeAutoScroll();
    };
    keep();
    let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(settled); });
    return () => cancelAnimationFrame(raf);
  }, [overlayTextSize, isAutoScrollSuppressed, followTargetFor, resumeAutoScroll, setJumpToLatestVisible]);
  // Settings → Advanced → "Keep overlay size" (overlaySizeSetting.ts), on by
  // default: the width a code answer opened, a width set with the resize button
  // and a dragged height all stay for the next answers. Off: the overlay narrows
  // when no code is in view and each new answer starts from the automatic size.
  // A ref, read on the token path; a change applies from the next resize.
  const holdOverlaySizeRef = useRef<boolean>(isKeepOverlaySizeEnabled());
  useEffect(() => {
    const follow = () => { holdOverlaySizeRef.current = isKeepOverlaySizeEnabled(); };
    follow();
    return subscribeKeepOverlaySize(follow);
  }, []);
  // `isShellWide` drives the resize button's icon (Maximize2 ↔ Minimize2). It is
  // derived from the live shellWidth motion value crossing the midpoint, so it
  // self-reconciles for BOTH manual toggles and automatic code-expansion — the
  // icon always reflects the real width no matter who drove it. The subscription
  // flips this at most once per transition (low frequency), so it's render-safe
  // even though the underlying motion value updates every frame.
  const [isShellWide, setIsShellWide] = useState(false);

  useEffect(() => {
    // Load the persisted default model (not the runtime model)
    // Each new meeting starts with the default from settings.
    // StrictMode-safe: dev-mode mount→unmount→remount would otherwise set the
    // runtime model twice, clobbering any session-only pick from `handleModelSelect`.
    let cancelled = false;
    if (window.electronAPI?.getDefaultModel) {
      window.electronAPI
        .getDefaultModel()
        .then((result: any) => {
          if (cancelled) return;
          if (result && result.model) {
            setCurrentModel(result.model);
            // Also set the runtime model to the default
            window.electronAPI.setModel(result.model).catch(() => {});
          }
        })
        .catch((err: any) => console.error('Failed to fetch default model:', err));
    }
    return () => { cancelled = true; };
  }, []);

  const handleModelSelect = (modelId: string) => {
    setCurrentModel(modelId);
    // Session-only: update runtime but don't persist as default
    window.electronAPI
      .setModel(modelId)
      .catch((err: any) => console.error('Failed to set model:', err));
  };

  // Global State Sync
  useEffect(() => {
    // Fetch initial state
    if (window.electronAPI?.getUndetectable) {
      window.electronAPI.getUndetectable().then(setIsUndetectable).catch(() => {});
    }

    if (window.electronAPI?.onUndetectableChanged) {
      const unsubscribe = window.electronAPI.onUndetectableChanged((state) => {
        setIsUndetectable(state);
      });
      return () => unsubscribe();
    }
  }, []);

  // Persist Settings
  useEffect(() => {
    localStorage.setItem('natively_undetectable', String(isUndetectable));
    localStorage.setItem('natively_hideChatHidesWidget', String(hideChatHidesWidget));
  }, [isUndetectable, hideChatHidesWidget]);

  // Mouse Passthrough State
  const [isMousePassthrough, setIsMousePassthrough] = useState(false);
  // Main refused click-through because its exit shortcut cannot fire, most
  // likely held by another app (issue #845); a banner says so.
  const [clickThroughRefused, setClickThroughRefused] = useState(false);
  useEffect(() => {
    window.electronAPI
      ?.getOverlayMousePassthrough?.()
      .then(setIsMousePassthrough)
      .catch(() => {});
    const unsub = window.electronAPI?.onOverlayMousePassthroughChanged?.((v) => {
      setIsMousePassthrough(v);
      // Turned on after all (the hotkey, or Settings): the refusal is old news.
      if (v) setClickThroughRefused(false);
    });
    return () => unsub?.();
  }, []);
  // Every click-through request from this window: the button and the focused
  // keydown. Off shows at once. On waits for main, which can refuse it, so
  // the exit-key pill never opens for a mode that did not start.
  const requestMousePassthrough = (next: boolean) => {
    if (next) setClickThroughRefused(false);
    else setIsMousePassthrough(false);
    window.electronAPI?.setOverlayMousePassthrough?.(next)
      .then((result) => {
        if (typeof result?.enabled !== 'boolean') return;
        setIsMousePassthrough(result.enabled);
        if (next && !result.enabled) setClickThroughRefused(true);
      })
      .catch(() => {});
  };

  // Audio capture / screen-recording warning banner. Two distinct IPC
  // events feed the same banner surface but require different title and
  // action: the macOS screen-recording-permission denial points at the
  // OS Privacy pane, while generic audio-capture failures (no-chunks
  // watchdog, TCC zero-fill, terminal STT init failure, SCK errors) are
  // cross-platform and should open Natively's own Settings. Bundling
  // both under a hardcoded "Screen Recording Permission Denied" title
  // with an x-apple.systempreferences action was issue #252: on Windows
  // the audio-capture-failed path fired, the user saw a macOS-only title
  // and the Open Settings button handed Windows shell a URI scheme it
  // couldn't resolve (Microsoft Store popup).
  // UX3: `channel` lets the banner button deep-link to the right macOS
  // System Settings pane (Microphone vs Screen Recording) instead of just
  // opening Natively's internal Settings, which is one extra click and
  // doesn't actually take the user to the system pane they need.
  type SystemAudioWarning = {
    kind: 'screen-recording-permission' | 'audio-capture-failure';
    message: string;
    channel?: 'system' | 'mic';
    // i18n key for the banner heading, produced by main.ts `permissionTitleKey`
    // and shipped over IPC as a KEY rather than a rendered string so titles stay
    // localisable. Absent for emitters that predate it and for the in-app TCC
    // repair result, which is constructed locally below.
    titleKey?: string;
    // True when main gave up (no more recovery attempts). Decides the banner's
    // tone: a terminal fault is an error, a stuck-but-retrying one a warning.
    terminal?: boolean;
    // Main is still retrying; neither this nor `terminal` is advice only.
    stuck?: boolean;
    // false: the channel carrying audio again does not clear it (main.ts).
    clearsOnRecovery?: boolean;
    // A blocked permission reported mid-meeting as stuck (main.ts sets it).
    permission?: boolean;
  };
  // Every warning is held until it no longer holds; the banner shows the most
  // serious, and a milder one waits under it instead of being lost
  // (overlay/audioWarningSlots.mjs, 2026-11-09). The single slot used to take
  // whatever arrived last.
  const [audioWarnings, setAudioWarnings] = useState<AudioWarningState<SystemAudioWarning>>(EMPTY_AUDIO_WARNINGS);
  const systemAudioWarning = shownAudioWarning(audioWarnings);
  const setSystemAudioWarning = useCallback((w: SystemAudioWarning) => {
    setAudioWarnings((s) => offerAudioWarning(s, w));
  }, []);
  // A warning that stops the meeting being heard (a blocked permission, a
  // capture that gave up) reopens a collapsed overlay, without focus
  // (takeFocusOnShowRef). A warning that main is still
  // retrying, or advice, only sets the banner: someone who hid the overlay
  // mid-call is not interrupted for it.
  const revealOverlayForWarning = useCallback(() => setIsExpanded(true), []);
  // UX2: in-flight guard for the "Repair Permissions" button so a double-click
  // can't fire two concurrent tccutil sequences (whose second-arriving response
  // would clobber the first's banner mid-render).
  const [tccRepairing, setTccRepairing] = useState(false);
  // Guards the "Restart Now" button on the screen-recording banner — macOS
  // often doesn't apply a fresh Screen Recording grant to an already-running
  // process, so a real relaunch is the only reliable fix once the user has
  // granted permission in System Settings but still sees this banner.
  const [appRestarting, setAppRestarting] = useState(false);
  // Which settings pane the user has already been sent to, keyed by the warning
  // that sent them. The banner shows exactly ONE action plus close, so a
  // permission warning surfaces "Open ... Settings" first and only becomes
  // "Restart Now" once the user has actually visited the pane — macOS does not
  // apply a fresh grant until the app relaunches, but a Restart button offered
  // before the grant exists is an action that cannot work yet.
  const [permissionPaneVisited, setPermissionPaneVisited] = useState<string | null>(null);
  useEffect(() => {
    const unsub = window.electronAPI?.onSystemAudioPermissionDenied?.((message: string, titleKey?: string) => {
      // screen-recording-permission is implicitly system-channel (it's the
      // Screen Recording TCC pane). Set channel for consistency so the
      // button-resolution logic has a single source of truth.
      setSystemAudioWarning({ kind: 'screen-recording-permission', message, channel: 'system', titleKey });
      revealOverlayForWarning();
    });
    return () => unsub?.();
  }, []);

  useEffect(() => {
    const unsub = window.electronAPI?.onAudioCaptureFailed?.((payload) => {
      // Surface both 'system' and 'mic' failures. Earlier code dropped the
      // 'mic' channel under the assumption that STT status would surface
      // mic problems, but stt-status only reports WebSocket state — when
      // TCC has silently zero-filled the mic, the WS stays "connected"
      // while audio is dead silence, so the user saw a green status with
      // no transcript and no banner. The main-process zero-fill detector
      // emits the right payload (channel:'mic', stuck:true, mic-zero-fill
      // message); we just need to display it.
      //
      // The channel carries real audio again after a stuck or terminal
      // report (main.ts noteCaptureAudio): its warning is no longer true.
      if (payload.recovered) {
        setAudioWarnings((s) => clearAudioWarning(s, payload.channel, clearedByRecovery));
        return;
      }
      // Only surface terminal failures or the stuck signal — transient
      // recovery attempts shouldn't spam the banner since recovery
      // typically succeeds within ~1.5s.
      if (payload.terminal || payload.stuck) {
        setSystemAudioWarning({
          kind: 'audio-capture-failure',
          message: payload.message,
          channel: payload.channel,
          titleKey: payload.titleKey,
          terminal: !!payload.terminal,
          stuck: !!payload.stuck,
          clearsOnRecovery: payload.clearsOnRecovery,
          permission: !!payload.permission,
        });
        // A capture that gave up, or a permission lost mid-meeting (sent as
        // stuck: main keeps probing), reopens a hidden overlay, quietly.
        if (payload.terminal || payload.permission) revealOverlayForWarning();
      } else if (payload.advisory) {
        // Advice that is still true but changes nothing on its own (a
        // Bluetooth mic in call mode): once per meeting, lowest priority,
        // never over a real fault (audioWarningSlots.mjs).
        setSystemAudioWarning({
          kind: 'audio-capture-failure',
          message: payload.message,
          channel: payload.channel,
          titleKey: payload.titleKey,
        });
      }
    });
    return () => unsub?.();
  }, []);

  // The overlay window outlives meetings, so a meeting's audio warnings end
  // with it (2026-11-09): one left up said the next meeting's audio was
  // broken before it had started. Not on the start-side session reset: main
  // checks the permissions BEFORE it sends that, and the meeting's own
  // "Screen Recording Blocked" would be wiped as it arrived.
  useEffect(() => {
    const unsub = window.electronAPI?.onMeetingStateChanged?.((data) => {
      if (!data?.isActive) setAudioWarnings(resetAudioWarnings());
    });
    return () => unsub?.();
  }, []);

  // A route flow (default-output change, device-mismatch switch, Settings
  // reconfigure) just rebuilt the system capture on a working device, so a
  // terminal "system audio gave up" banner describes a capture that no longer
  // exists. Only terminal ones: a non-terminal warning (e.g. "meeting audio is
  // on another device") may still be true, and is shown once per meeting.
  // Permission banners are left alone — a rebuild fixes neither.
  useEffect(() => {
    const unsub = window.electronAPI?.onDeviceSelectionApplied?.((payload) => {
      if (payload.kind !== 'output' || payload.fellBack) return;
      setAudioWarnings((s) => clearAudioWarning(s, 'system', clearedByRebuild));
    });
    return () => unsub?.();
  }, []);

  // PR #173: STT not configured warning — shown when provider is 'none' during a meeting
  const [sttNotConfigured, setSttNotConfigured] = useState(false);
  useEffect(() => {
    let mounted = true;
    // Track whether the live listener has fired — if it has, the mount-time
    // promise must not overwrite it (prevents race where slow getSttProvider()
    // clobbers a fresher stt-config-changed event that arrived first).
    let liveListenerHasFired = false;

    // Check current STT config on mount
    window.electronAPI
      ?.getSttProvider?.()
      .then((provider: string) => {
        // Only apply this result if the live listener hasn't already given us
        // a more recent value. This prevents the false-positive "Transcription
        // Not Configured" banner that appeared when the config-changed event
        // fired while this promise was in flight.
        if (mounted && !liveListenerHasFired) {
          setSttNotConfigured(provider === 'none');
        }
      })
      .catch(() => {});

    // Listen for live config changes (e.g. user saves a key in Settings while meeting is active)
    const unsub = window.electronAPI?.onSttConfigChanged?.(
      (data: { configured: boolean; provider: string }) => {
        if (mounted) {
          liveListenerHasFired = true;
          setSttNotConfigured(!data.configured);
        }
      },
    );
    return () => {
      mounted = false;
      unsub?.();
    };
  }, []);

  // Keep the closure-free isExpanded mirror in sync.
  useEffect(() => {
    isExpandedRef.current = isExpanded;
  }, [isExpanded]);

  // Live-track the OS "Reduce Motion" preference so toggling it applies without
  // an app restart. startTransition reads prefersReducedMotionRef synchronously.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => {
      prefersReducedMotionRef.current = e.matches;
    };
    prefersReducedMotionRef.current = mql.matches;
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  // This is called by every channel that ever sets the native window height
  // directly (this function, resizeOverlayWindow's width-transition
  // callers, and the streaming-height buffer below via resizeOverlayWindow
  // itself is a pure sender — this one carries the side effect) to keep
  // streamingHeightCommittedRef in sync with whatever the OS window's real
  // height now is. Without this, whichever channel last won would leave that
  // ref stale, and driveStreamingHeight could wrongly believe the window is
  // already tall enough (comparing against a stale, too-large committed
  // value) and skip a grow that's actually needed — reopening the exact
  // clipping window the buffer design exists to close. No dependencies: it
  // only touches a ref, so it's declared here (before reportShellSize, which
  // needs to call it) rather than near driveStreamingHeight further down.
  const syncStreamingHeightBaseline = useCallback((height: number) => {
    streamingHeightCommittedRef.current = height;
  }, []);

  // measureVerticalCap is declared below (it needs reportShellSize's neighbours);
  // adoptAppliedSize has to reach it without listing it as a dependency.
  const measureVerticalCapRef = useRef<(() => void) | null>(null);

  // Adopt the size the main process ACTUALLY applied.
  //
  // This runs on EVERY report, not only at the end of a drag. The restore path
  // is the case that matters: a width persisted on a 1920px external monitor is
  // re-applied on a 1366px laptop, where the main process clamps it to
  // floor(1366*0.9). If the renderer kept the requested width, the panel would
  // render wider than its window and be clipped, the toggle anchor would stream
  // (requested + panelW)/2 while getOverlayPanelLeftMargin measures the REAL
  // width, and the two would disagree by exactly the offset that method exists
  // to prevent. Converges in one extra round-trip: adopting re-reports the
  // clamped value, which main applies verbatim and echoes back unchanged.
  const adoptAppliedSize = useCallback((applied?: { width: number; height: number }) => {
    if (!applied) return;
    const { width, height } = applied;
    if (typeof width === 'number' && width > 0 && width !== overlayWindowWidthRef.current) {
      // The PANEL has to move with the window. Leaving shellWidth alone let a
      // width restored from a bigger display sit wider than the window it was
      // clamped into: the hover gate then computes a NEGATIVE margin and
      // reports the whole window interactive, and the streamed panelRight
      // points past the window's own right edge. Setting it is also the only
      // thing that re-anchors the toggle and popover windows at all — that
      // stream fires from shellWidth's 'change', nothing else.
      // Compared against the PANEL's expanded width, not the window's: with the
      // gutter they differ by 2 x the inset, and testing against the window
      // would read a fully expanded panel as collapsed on every reconcile.
      const wasExpanded = shellWidth.get() >= panelWidthForWindow(overlayWindowWidthRef.current) - 1;
      // Written before the state update so the toggle-anchor stream and the
      // hover gate — both of which read this ref — are correct immediately,
      // not one render late.
      overlayWindowWidthRef.current = width;
      setAppliedWindowWidth(width);
      shellWidth.set(wasExpanded ? panelWidthForWindow(width) : collapsedPanelForWindow(width));
    }
    // Only reconcile the height when the user actually pinned one; otherwise
    // the window is content-sized and there is nothing to hold. And only
    // DOWNWARD: a clamp (the restore-on-a-smaller-display case this exists
    // for) can only ever shrink the request. An applied height ABOVE the pin
    // is the window following a chrome that has outgrown the pin
    // (reportShellSize sends max(pin, panel)); adopting it would silently
    // lift the pin to the transcript's height and never return.
    if (
      typeof height === 'number' &&
      height > 0 &&
      customOverlayHeightRef.current !== null &&
      height < customOverlayHeightRef.current
    ) {
      customOverlayHeightRef.current = height;
      measureVerticalCapRef.current?.();
    }
  }, [shellWidth]);

  // Single canonical size-reporter. Width is ALWAYS the fixed
  // OVERLAY_WINDOW_WIDTH (the OS window never width-resizes — the CSS panel
  // animates inside it), so this is effectively a height-only reporter;
  // height is from the ResizeObserver-measured content rect. Also the channel
  // that settles the streaming-height buffer back to the exact final size
  // once a stream ends (see the ResizeObserver call site below: once
  // streamingMsgIdRef.current goes null, the next observer fire takes this
  // branch instead of driveStreamingHeight). NOTE: ResizeObserver fires on
  // SIZE change, not DOM/text change — for a long answer that has already
  // plateaued at its scroll cap (see overlayScrollBudget.mjs), the final
  // tokens change text but not contentRef's offsetHeight, so the observer
  // may not fire again at all once streaming ends. In that case the window
  // simply stays at `plateau + STREAMING_HEIGHT_GROW_BUFFER_PX` until the
  // next unrelated size-changing event (a new message, an attachment, etc.)
  // — harmless since that headroom is transparent, top-anchored empty space
  // below the (already fully visible) content, not a clip. Only SHORT
  // answers that end below the scroll cap are guaranteed an exact settle
  // immediately (their last real text change is still a size change).
  // The last window height this renderer ASKED for (reportShellSize and
  // resizeOverlayWindow are the only two senders). window.innerHeight trails a
  // request by an IPC round trip, so "would this report grow the window?" is
  // asked of this instead.
  const lastWindowHeightAskedRef = useRef(0);
  const reportShellSize = useCallback(() => {
    if (!contentRef.current) return;
    // Skip IPC while the shell is hidden (Cmd+B has fired hideWindow and the
    // OS window is offscreen). ResizeObserver still wakes us on transient
    // layout shifts; reporting them would burn IPC and could cause the OS
    // window to re-rasterize in the background. Re-enabled the moment
    // isExpanded flips back to true.
    if (!isExpandedRef.current) return;
    // A user resize drag owns the size channel for its duration: it reports at
    // its own ~30fps cadence. Without this guard, every setCustomWindowWidth
    // during the drag changes this callback's identity, re-runs the sizing
    // effect, and fires a SECOND rAF-scheduled report per frame against the
    // same window.
    if (isResizingRef.current) return;
    // An expand/contract transition owns the height channel for its duration and
    // drives the OS window itself (leading on growth, following on shrink). The
    // ResizeObserver already honours this deadline before routing here, but
    // several effects call this reporter DIRECTLY on their own rAF/timer, and
    // one of them fires on the send path: traced live, `reportShellSize` landed
    // 1ms after a tween had led the window to its arrival height and pushed it
    // straight back to the pre-growth 329px, under a panel already at 439 —
    // a sliced footer until the next frame healed it. The deadline is the one
    // place that knows a transition is in flight, so the guard belongs here at
    // the choke point rather than at each caller. Self-expiring, and the
    // transition's own onComplete clears it and then re-reports the exact
    // settled height, so nothing skipped here is lost.
    if (Date.now() < heightReportSuppressedUntilRef.current) return;
    // offsetHeight is the LAYOUT (untransformed) border-box height. We must NOT
    // use getBoundingClientRect().height here: that returns the POST-transform
    // box, so the shell's scale 0.95→1 / y 20→0 entry animation would feed a
    // continuously-changing height into this OS-resize channel, and the native
    // setBounds() would chase the CSS transform frame-by-frame on a separate
    // clock — the startup shake. Layout height is immune to descendant
    // transforms, so genuine content growth still flows through while the
    // entry flourish stays purely compositor-side.
    // The WINDOW width — never the live CSS panel width. The panel tweens
    // inside the window; reporting its in-between width would push a native
    // width setBounds on every frame of the spring (re-rastering a transparent
    // blurred window) and would desynchronise the toggle anchor, the popover
    // margin and the hover gate, all of which are computed against the window.
    const width = requestedWindowWidthRef.current;
    // A user-pinned height wins over measured content: the chat scrolls inside
    // the chosen size rather than growing the window (measureVerticalCap has
    // already bounded the scroll area to match). But never BELOW the panel:
    // the chrome can outgrow a pin after the fact (a rolling transcript or a
    // status pill appearing over a pin taken at the empty floor), and the
    // viewport can shrink only to zero — the panel is then taller than the
    // pin, and holding the window at the pin cuts the footer off. The window
    // follows the panel up and returns to the pin when the chrome recedes.
    const measured = contentRef.current.offsetHeight;
    const pinned = customOverlayHeightRef.current;
    const height = pinned !== null ? Math.max(pinned, measured) : measured;
    if (process.env.NODE_ENV === 'development') {
      const scrollEl = scrollContainerRef.current;
      console.log('[overlay-resize] reportShellSize', {
        width,
        height,
        attachedContextCount: attachedContext.length,
        scrollClientHeight: scrollEl?.clientHeight,
        scrollScrollHeight: scrollEl?.scrollHeight,
        screenAvailHeight: window.screen?.availHeight,
      });
    }
    lastWindowHeightAskedRef.current = height;
    if (window.electronAPI?.updateContentDimensionsCentered) {
      void window.electronAPI
        .updateContentDimensionsCentered({ width, height })
        .then(adoptAppliedSize)
        .catch(() => {
          /* window gone; nothing to reconcile against */
        });
    } else {
      void window.electronAPI?.updateContentDimensions({ width, height });
    }
    syncStreamingHeightBaseline(height);
    // Deliberately NOT dependent on OVERLAY_WINDOW_WIDTH — it reads the ref. A
    // drag changes that width ~30x/second, and depending on it would give this
    // callback a new identity every frame, tearing down and rebuilding the
    // ResizeObserver (and every effect keyed on it) each time.
  }, [attachedContext.length, syncStreamingHeightBaseline, adoptAppliedSize]);

  // Compute the vertical budget cap for the chat scroll area and push it into
  // the `verticalCap` motion value (which scrollMaxH mins against the
  // width-derived max). Without this, the chat scroll max was width-only
  // (320→560), so on a short display expanded view + an attached screenshot
  // made total content exceed the main-process clamp (workArea.height*0.9);
  // the OS window was clamped but the overflow-hidden shell laid out taller,
  // cropping the footer (model selector / settings / send) below the edge.
  //
  // chrome = total content height − the scroll viewport's OWN client height.
  // This is every non-scroll pixel (TopPill+gap, status pills, quick actions,
  // input area, attached-screenshot strip, footer, paddings). It is invariant
  // under scroll-height changes, so feeding it back to bound the scroll height
  // is not circular. availHeight uses the display the window sits on.
  const measureVerticalCap = useCallback(() => {
    const scrollEl = scrollContainerRef.current;
    const contentEl = contentRef.current;
    // No chat panel mounted → nothing to cap; let the width bound apply.
    if (!scrollEl || !contentEl) {
      verticalCap.set(Infinity);
      heightIsPinned.set(0);
      pinnedRoom.set(0);
      return;
    }
    const availHeight = typeof window !== 'undefined' ? window.screen?.availHeight ?? 0 : 0;
    // Subtract the ANIMATED BOX, not the scroller. The card's height is
    // `chrome + viewportBox`, and during an expand/contract tween the box and
    // the scroller inside it differ by exactly the travel still to come. Using
    // the scroller here would make `chrome` wrong for the length of every tween,
    // which would move the cap, which would move the scroller's max-height —
    // i.e. the viewport would breathe against its own animation. The box is the
    // term that actually appears in the card's height, so it is the exact one.
    const viewportBoxEl = viewportBoxRef.current;
    const chromeHeight =
      contentEl.offsetHeight - (viewportBoxEl?.offsetHeight ?? scrollEl.clientHeight);
    // A pinned height is the vertical budget while it is a ceiling (the chat
    // scrolls inside the size the user chose); once a new answer has started
    // it is only a floor and the AUTO budget applies above it. The pin is
    // still subject to the main-process clamp: a height restored from a
    // taller display cannot size the viewport for a window the OS will never
    // grant. See pinnedViewportBudget for the rule and the numbers.
    const budget = pinnedViewportBudget({
      pinnedHeight: customOverlayHeightRef.current,
      pinIsCeiling: heightPinIsCeilingRef.current,
      chromeHeight,
      availHeight,
    });
    if (process.env.NODE_ENV === 'development') {
      console.log('[overlay-resize] measureVerticalCap', {
        availHeight,
        chromeHeight,
        contentOffsetHeight: contentEl.offsetHeight,
        scrollClientHeight: scrollEl.clientHeight,
        budget,
        attachedContextCount: attachedContext.length,
      });
    }
    verticalCap.set(budget.cap);
    heightIsPinned.set(budget.ceiling ? 1 : 0);
    pinnedRoom.set(budget.room);
  }, [attachedContext.length, verticalCap, heightIsPinned, pinnedRoom]);
  measureVerticalCapRef.current = measureVerticalCap;

  // NOTE: the old per-frame "chase" subscriber that pushed the live shell width
  // to setBounds every frame is GONE. The OS window is a fixed width (732) for
  // its whole lifetime, so there is nothing to chase — the panel animates
  // 600↔732 purely renderer-side (CSS `width` bound to the shellWidth spring),
  // with no native width resize at all. Only HEIGHT flows to the OS, via
  // reportShellSize / the ResizeObserver.

  // ResizeObserver: rAF-debounced so the spring can update height without
  useLayoutEffect(() => {
    if (!contentRef.current) return;

    // Stream-end settle. The streaming branch below commits `content + 96px`
    // of headroom, and the settle back to the exact height was left to "the
    // next observer fire after streamingMsgIdRef goes null" — which for most
    // answers never comes: the last size change lands while the stream is
    // still live, so it takes the buffered branch, and the window then sits
    // 96px taller than the panel (measured: 499 over a 403 panel). Arm a
    // quiet-period timer on every streaming fire; when it fires with the
    // stream over, report the real height once. While the stream is still
    // live (a plateaued answer at its scroll cap), keep waiting.
    const STREAM_SETTLE_MS = 400;
    let streamSettleTimer: number | null = null;
    const armStreamSettle = () => {
      if (streamSettleTimer !== null) window.clearTimeout(streamSettleTimer);
      streamSettleTimer = window.setTimeout(() => {
        streamSettleTimer = null;
        if (isResizingRef.current) return;
        if (
          streamingMsgIdRef.current !== null ||
          Date.now() < heightReportSuppressedUntilRef.current
        ) {
          armStreamSettle();
          return;
        }
        measureVerticalCap();
        reportShellSize();
      }, STREAM_SETTLE_MS);
    };

    const observer = new ResizeObserver(() => {
      if (rafDimUpdateRef.current) cancelAnimationFrame(rafDimUpdateRef.current);
      rafDimUpdateRef.current = requestAnimationFrame(() => {
        rafDimUpdateRef.current = null;
        // Order matters: re-derive the vertical cap from current chrome FIRST,
        // so the scroll area absorbs any overflow, then report the (already
        // bounded) content height to the OS. If the cap shrinks the scroll,
        // the observer fires again and this self-converges in ≤2 frames; chrome
        // height is scroll-invariant, so there is no feedback loop.
        measureVerticalCap();
        // FLICKER GUARD: during the CSS width tween the panel width changes every
        // frame, which reflows content height every frame and fires this observer
        // ~60×; each reportShellSize() would do a native height setBounds, and
        // every setBounds re-rasterizes the transparent backdrop-blur window →
        // the flicker. measureVerticalCap above keeps the scroll area bounded
        // meanwhile; the single authoritative height settle is deferred to the
        // transition's onComplete (one setBounds, not one per frame).
        // `isResizingRef` covers a user resize drag, which has no deadline —
        // it ends when the pointer is released. Gating on the ref rather than a
        // long timestamp means a lost pointerup can never wedge height
        // reporting off for a fixed number of seconds; the drag's own teardown
        // (including its pointercancel / lostpointercapture / blur paths) is
        // the single thing that clears it.
        if (isResizingRef.current || Date.now() < heightReportSuppressedUntilRef.current) {
          return;
        }
        // While a message is actively streaming, route through the
        // headroom-buffered height channel (see driveStreamingHeight below)
        // instead of reportShellSize's immediate raw-height forward on EVERY
        // wrapped line — that per-line forwarding is the "staircase" jitter
        // the user feels while an answer is generating. Every OTHER trigger
        // of this observer (a new message mounting, an attached-screenshot
        // strip, status pills appearing/disappearing, the Cmd+B re-expand
        // force-remeasure, the end of THIS stream, etc.) is a discrete,
        // infrequent event that should still resize immediately and exactly
        // — those keep going through reportShellSize exactly as before.
        if (streamingMsgIdRef.current !== null) {
          if (contentRef.current && isExpandedRef.current) {
            driveStreamingHeightRef.current(contentRef.current.offsetHeight);
          }
          armStreamSettle();
        } else {
          reportShellSize();
        }
      });
    });

    observer.observe(contentRef.current);
    return () => {
      observer.disconnect();
      if (streamSettleTimer !== null) {
        window.clearTimeout(streamSettleTimer);
        streamSettleTimer = null;
      }
      if (rafDimUpdateRef.current) {
        cancelAnimationFrame(rafDimUpdateRef.current);
        rafDimUpdateRef.current = null;
      }
    };
  }, [reportShellSize, measureVerticalCap]);

  // attachedContext (screenshots add/remove) and initial-sizing safety:
  // both re-derive the vertical cap (a screenshot strip grows chrome) and
  // re-run the canonical reporter — no more "what width should I use right
  // now?" branching against animation flags.
  // `customWindowWidth` is in the deps because reportShellSize is now
  // identity-stable across width changes (it reads a ref). A reset, or a
  // restored size at mount, therefore has no other path to the OS.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      measureVerticalCap();
      reportShellSize();
    });
    return () => cancelAnimationFrame(id);
  }, [attachedContext, customWindowWidth, reportShellSize, measureVerticalCap]);

  useEffect(() => {
    const timer = setTimeout(() => {
      measureVerticalCap();
      reportShellSize();
    }, 600);
    return () => clearTimeout(timer);
  }, [reportShellSize, measureVerticalCap]);

  // ── Code-expansion (renderer-only width spring, fixed-width window) ─────────
  // The expand/contract travel is a renderer-only CSS `width` animation: the
  // `shellWidth` spring is bound to the panel's `width` style, so the content
  // reflows (text re-wrap + code re-layout) to the real panel width on every
  // frame and is correct at every in-between width — no clipping, no phantom
  // layout width, no transform distortion. Per-frame reflow cost is held down
  // by `contain: layout style` on the shell (scopes the reflow) + memoized
  // syntax highlighting (a width change re-wraps without re-tokenizing).
  //
  // The OS window is a FIXED WIDTH — there is NO width setBounds during the
  // interaction at all. Why: Chromium does NOT synchronize a programmatic
  // setBounds with the renderer's paint on macOS, so a setBounds that moves
  // painted pixels shows the old framebuffer at the new origin for one frame
  // — repeating that per frame WAS the historical flicker, and a boundary
  // resize of a CENTERED panel flashes the same way once. A fixed window
  // sidesteps the whole class: the panel grows symmetrically in CSS around a
  // pixel-stable center.
  //
  // HEIGHT flows to the OS continuously (content/streaming growth), via a
  // height-only, top-anchored setBounds — which does not move X. During the CSS
  // width animation the height reflows every frame, so the ResizeObserver's own
  // reporting is SUPPRESSED (heightReportSuppressedUntilRef) and the animation
  // instead drives height itself, rate-limited to ~30fps (see startTransition),
  // with a final authoritative settle at onComplete.
  const resizeOverlayWindow = useCallback(
    (height: number) => {
      if (height <= 0) return;
      // Window width, not panel width — see reportShellSize. During the spring
      // this is constant, so the main process still sees widthDelta 0 and the
      // resize collapses to a pure height-only, top-anchored setBounds.
      const width = requestedWindowWidthRef.current;
      // Pinned: the chat scrolls inside the pin, so the streaming headroom is
      // not wanted — but the window still may not sit below the panel (see
      // reportShellSize: a chrome that outgrew the pin).
      const pinned = customOverlayHeightRef.current;
      const measured = contentRef.current?.offsetHeight ?? 0;
      const targetHeight =
        pinned === null
          ? height
          : heightPinIsCeilingRef.current
            ? Math.max(pinned, measured)
            : // Floor: the answer grows the window exactly as auto would
              // (buffered headroom, settled at stream end), never below the pin.
              Math.max(pinned, height);
      // RETURNS the IPC promise. Callers that only push a height ignore it; the
      // expand tween awaits it, because "the window has been ASKED for 496" and
      // "the window IS 496" are one round trip apart and the difference is a
      // frame of clipped footer.
      lastWindowHeightAskedRef.current = targetHeight;
      if (window.electronAPI?.updateContentDimensionsCentered) {
        return window.electronAPI
          .updateContentDimensionsCentered({ width, height: targetHeight })
          .then(adoptAppliedSize)
          .catch(() => {});
      }
      return Promise.resolve(
        window.electronAPI?.updateContentDimensions({ width, height: targetHeight }),
      )
        .then(() => {})
        .catch(() => {});
    },
    [adoptAppliedSize],
  );

  // Height channel used by the ResizeObserver WHILE a message is actively
  // streaming (streamingMsgIdRef.current !== null — see the call site below).
  // Called with the freshly-measured raw content height on every observer
  // fire. See STREAMING_HEIGHT_GROW_BUFFER_PX's comment near the top of this
  // file for why this commits `measured + buffer` immediately on every real
  // grow rather than interpolating toward it: the native window must never
  // be smaller than contentRef's real (instantly-laid-out) height, or the
  // footer chrome at the bottom of contentRef gets sliced off by the window
  // edge. Committing ahead of need, then doing nothing until content catches
  // up to the reserved headroom, cuts the native call frequency from
  // "every wrapped line" to "every few wrapped lines" while keeping that
  // invariant exactly true at every instant — no lag, ever.
  //
  // The branching lives in src/lib/streamingHeightDecision.mjs (table-tested).
  // 2026-09-12 live repro of the "window size changes rapidly when sending
  // screenshots" review: the headroom was committed the instant the EMPTY
  // placeholder row mounted, then the exact height was reported again 0.6s
  // later, before any token — a +96/-96 bounce on every send. Headroom now
  // waits for the first token (`hasText`); an empty placeholder reports its
  // exact height and is not adopted as the current stream, so the first
  // token still takes the brand-new-card branch and gets its own headroom.
  // A chrome fold that runs while an answer streams (the screenshot tray
  // folding on send) can't take the height channel: the stream's growth must
  // keep flowing. It holds only this: until the fold settles, a streaming
  // report that would not GROW the window is skipped. Before the first token
  // the stream reports its exact height every frame, so without the hold a
  // fold there is one native setBounds per frame on the glass window.
  const streamShrinkHoldsRef = useRef(0);
  const streamShrinkHoldUntilRef = useRef(0);
  const driveStreamingHeight = useCallback(
    (targetHeight: number) => {
      const decision = decideStreamingHeightCommit({
        streamId: streamingMsgIdRef.current,
        lastStreamId: streamingHeightStreamIdRef.current,
        committedHeight: streamingHeightCommittedRef.current,
        measuredHeight: targetHeight,
        hasText: streamingTextRef.current.length > 0,
        bufferPx: STREAMING_HEIGHT_GROW_BUFFER_PX,
      });
      streamingHeightStreamIdRef.current = decision.nextStreamId;
      streamingHeightCommittedRef.current = decision.nextCommittedHeight;
      if (decision.action === 'none') return;
      if (
        streamShrinkHoldsRef.current > 0 &&
        Date.now() < streamShrinkHoldUntilRef.current &&
        decision.height <= lastWindowHeightAskedRef.current
      ) {
        return;
      }
      resizeOverlayWindow(decision.height);
    },
    [resizeOverlayWindow],
  );
  // Keep the ResizeObserver's indirection ref current (see
  // driveStreamingHeightRef's declaration above for why this can't just be a
  // dependency-array entry). Plain assignment, not an effect: it must be in
  // place before the ResizeObserver can possibly fire for this render, and
  // effects run after paint.
  driveStreamingHeightRef.current = driveStreamingHeight;

  // The chat viewport's MOUNT GATE. Declared here rather than beside the JSX
  // because the height channel below keys its measuring effect on it: that flip
  // is the edge which starts both the expand and the contract.
  const hasChatContent =
    messages.length > 0 || isManualRecording || isProcessing || answerPanelPinned;
  // `heightPinned`: a user-chosen height needs the viewport mounted to fill it,
  // messages or not — otherwise the window is that tall and the panel is not.
  const showAnswerPanel = hasChatContent || heightPinned;

  // ── AUTO EXPAND / CONTRACT: the height channel ────────────────────────────
  //
  // The card's height used to be a pure consequence of layout: a row mounts,
  // the panel is instantly taller, and the OS window follows in the same frame.
  // Correct, and completely uncushioned — every discrete change was a cut.
  // This gives that axis the same card-resize signature the width now carries
  // (OVERLAY_RESIZE_TWEEN: 300ms / cubic-bezier(0.22, 1, 0.36, 1)).
  //
  // WHAT MOVES: a clipping wrapper around the chat viewport (`viewportBoxRef`),
  // NOT the card. The card is `overflow-hidden` with the footer at the bottom of
  // a flex column, so a card whose height lags its own content slices the footer
  // off for the whole tween — the failure the streaming headroom exists to
  // prevent. The viewport is the card's only elastic element, so animating its
  // box keeps `cardHeight === chrome + viewportBox` true at EVERY instant of the
  // tween: there is no frame in which the window can be shorter than the panel.
  //
  // WHAT DOES NOT MOVE: anything already owned by another clock. See
  // decideHeightCommit in src/lib/overlayHeightTween.mjs — a WIDTH TRANSITION
  // (the height is that motion's own consequence, and must stay in lockstep with
  // it), streaming (its channel commits headroom AHEAD of content; a tween
  // chases), a user resize drag (the pointer is the clock), a hidden window and
  // reduced motion all SNAP.
  const viewportHeight = useMotionValue(0);
  // px STRING, not a bare number. motion-dom appends units only for the keys in
  // its number map; emitting the string makes this immune to that trap either
  // way (see scrollMinH's comment for the minHeight case that cost a build).
  const viewportHeightPx = useTransform(viewportHeight, (h: number) =>
    `${Math.max(0, Math.round(h))}px`,
  );
  const viewportBoxRef = useRef<HTMLDivElement>(null);
  // The height currently COMMITTED to the box. `null` = never measured, which
  // makes the next commit snap. Seeded on mount below: an overlay that is born
  // with chat already in it (Cmd+B re-expand, a restored session) must not play
  // an expand — it was already open.
  const viewportAppliedRef = useRef<number | null>(null);
  const viewportTweenRef = useRef<ReturnType<typeof animate> | null>(null);
  const viewportTweenTargetRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    // At mount: a viewport already in the DOM means the overlay opened WITH
    // content, so the first commit snaps to it. No viewport means the overlay
    // opened empty and its true height is 0 — the first answer then tweens open
    // from 0 rather than snapping, which is the moment this whole channel is for.
    viewportAppliedRef.current = scrollContainerRef.current ? null : 0;
    viewportHeight.set(0);
  }, [viewportHeight]);

  const commitViewportHeight = useCallback(
    (measured: number) => {
      const decision = decideHeightCommit({
        from: viewportAppliedRef.current,
        to: measured,
        // NOT "a stream exists" — a typed question reserves its streaming id
        // before the first token, and that wait can run for seconds. Gating on
        // the id alone made the overlay CUT open on send instead of gliding
        // (measured live: 0 → 145px in one frame). This is the same predicate
        // decideStreamingHeightCommit uses for its own headroom, so the two
        // channels change hands at exactly one instant.
        streamingWithText:
          streamingMsgIdRef.current !== null && streamingTextRef.current.length > 0,
        // A width transition owns the height for its duration — the viewport's
        // natural height is re-wrapping under it every frame, so this is not a
        // discrete change to animate, it is the width's own motion expressed on
        // the other axis. See decideHeightCommit for why this one is the
        // definition of the motion rather than an optimisation.
        widthAnimating: animationControlsRef.current !== null,
        resizing: isResizingRef.current,
        // Cmd+B has hidden the OS window: there is nothing to watch, and a tween
        // would spend 300ms pushing setBounds at an offscreen window and then
        // reveal it mid-travel on re-expand. Treated as reduced motion — same
        // branch, same snap.
        reducedMotion: prefersReducedMotionRef.current || !isExpandedRef.current,
      });
      if (decision.action === 'none') return;
      if (decision.action === 'snap') {
        // A stopped tween never runs its onComplete, so the observer hold it
        // armed and its settle are lost with it. The first quick-action answer
        // is that case: the answer starts streaming mid-expand ('streaming'
        // snap), grows the panel while every observer report is skipped, and
        // the hold then expires on its timer with nothing left to report.
        // Traced live: a 310px window under a 352px panel, footer cut off,
        // until the next press re-measured. Do what onComplete does.
        // The target is set before the window lead is awaited, the tween ref
        // only once it runs; a snap in that gap leaves the same hold behind.
        const interruptedTween =
          viewportTweenRef.current !== null || viewportTweenTargetRef.current !== null;
        viewportTweenRef.current?.stop();
        viewportTweenRef.current = null;
        viewportTweenTargetRef.current = null;
        viewportAppliedRef.current = decision.height;
        viewportHeight.set(decision.height);
        // A width transition owns the hold and settles it itself; so does a drag.
        if (interruptedTween && !animationControlsRef.current && !isResizingRef.current) {
          heightReportSuppressedUntilRef.current = 0;
          requestAnimationFrame(() => {
            measureVerticalCapRef.current?.();
            const settled = contentRef.current?.offsetHeight ?? 0;
            if (settled > 0) {
              resizeOverlayWindow(settled);
              syncStreamingHeightBaseline(settled);
            }
          });
        }
        return;
      }
      // Already travelling to exactly this height — let it finish rather than
      // restarting the curve from zero velocity on a repeat measurement.
      if (viewportTweenTargetRef.current === decision.height) return;
      viewportAppliedRef.current = decision.height;
      viewportTweenTargetRef.current = decision.height;

      // HOW THE OS WINDOW FOLLOWS. The two directions are NOT symmetric, and
      // treating them as one channel is what put a clip on screen.
      //
      // GROWING — the window LEADS, in one setBounds, to the height the panel is
      // travelling to. This is the streaming channel's own rule ("commit ahead
      // of need, never chase") applied to the tween. Rate-limiting a follower
      // instead leaves the window 30ms behind a panel that is getting taller,
      // and since the card is `overflow-hidden` with the footer at the bottom,
      // 30ms behind is a visibly sliced send button. Measured live before this:
      // at t=474ms the card was 412 and the window still 380. Leading also cuts
      // the native calls for an expand from ~9 to 1.
      // SHRINKING — the window FOLLOWS the animated height, rate-limited. It may
      // not shrink ahead of the panel (that clips), and a follower's lag leaves
      // the window a few px taller than the panel for ~30ms, which is
      // transparent and gone by the settle. The persistent version of that gap
      // is the dead strip that swallowed desktop clicks; a transient one is not.
      //
      // The suppression deadline EXTENDS rather than resets, so a height tween
      // overlapping a width tween cannot hand reporting back early.
      heightReportSuppressedUntilRef.current = Math.max(
        heightReportSuppressedUntilRef.current,
        Date.now() + OVERLAY_RESIZE_TWEEN_MS + RESIZE_SUPPRESSION_TAIL_MS,
      );
      const growing = decision.height > viewportHeight.get();
      // chrome = everything in the card that is not the animated box. Constant
      // for the run, so chrome + target is exactly the card's height on arrival.
      const chromeNow =
        (contentRef.current?.offsetHeight ?? 0) - (viewportBoxRef.current?.offsetHeight ?? 0);
      let lastReportAt = 0;
      let lastReported = -1;
      let healsIssued = 0;
      let leadPending: Promise<void> | null = null;
      if (growing && chromeNow > 0) {
        lastReported = Math.round(chromeNow + decision.height);
        lastReportAt = Date.now();
        leadPending = resizeOverlayWindow(lastReported) ?? null;
        syncStreamingHeightBaseline(lastReported);
      }
      const runTween = () => {
      viewportTweenRef.current = animate(viewportHeight, decision.height, {
        ...OVERLAY_RESIZE_TWEEN,
        onUpdate: () => {
          const h = contentRef.current?.offsetHeight ?? 0;
          const now = Date.now();
          if (growing && h <= lastReported) {
            // The window is already at the arrival height and the panel has not
            // outgrown it — but the lead can be UNDONE by a report that was
            // already in flight when the tween started. The send path is exactly
            // that case: pressing Enter mounts the viewport, whose observer
            // reports the pre-growth height one rAF before this tween arms its
            // suppression, and if that IPC lands second it shrinks the window
            // back under a panel that is still growing. Measured live: the
            // window led to 496 at t=474ms, was pulled back to 329 at t=490ms,
            // and stayed there under a 496px panel until onComplete — a quarter
            // second of sliced footer. So the lead is ASSERTED, not just set:
            // one cheap read of the window's own height per frame, re-issued at
            // the same 30fps gate if anything has undercut it. Self-healing
            // against any racing writer, present or future, and a no-op once the
            // window is where it belongs.
            if (window.innerHeight >= lastReported) return;
            // NOT rate-limited. The 33ms gate exists to stop a FOLLOWER issuing
            // a setBounds per frame; a heal is not a follower — it fires only
            // while something has the window below the panel, and stops the
            // moment it is fixed. Gating it cost exactly one frame of sliced
            // footer in the live trace (the undercut landed 16ms after the
            // lead, inside the window the gate was holding). Capped so the one
            // case where the window can NEVER reach the asked-for height — the
            // main process clamping to floor(workArea.height * 0.9) on a short
            // display — retries a few times instead of every frame for 300ms.
            if (healsIssued >= 4) return;
            healsIssued += 1;
            lastReportAt = now;
            resizeOverlayWindow(lastReported);
            return;
          }
          if (!shouldReportTweenHeight({ now, lastReportAt, lastReported, height: h })) return;
          lastReportAt = now;
          lastReported = Math.round(h);
          resizeOverlayWindow(h);
          syncStreamingHeightBaseline(h);
        },
        onComplete: () => {
          viewportTweenRef.current = null;
          viewportTweenTargetRef.current = null;
          // Hand reporting back BEFORE the settle, or the settle is swallowed by
          // the very suppression it is meant to end — but ONLY if the WIDTH
          // channel is not still running. Whichever transition finishes LAST
          // releases the shared deadline; see startTransition's onComplete.
          if (!animationControlsRef.current) heightReportSuppressedUntilRef.current = 0;
          measureVerticalCapRef.current?.();
          const settled = contentRef.current?.offsetHeight ?? 0;
          if (settled > 0) {
            resizeOverlayWindow(settled);
            syncStreamingHeightBaseline(settled);
          }
        },
      });
      };

      // START THE TWEEN ONLY ONCE THE LEAD HAS LANDED. Issuing the setBounds and
      // animating in the same frame still clipped: the renderer paints frame 1
      // of the tween before the main process has applied the new bounds, so the
      // card overhangs the window by whatever that frame travelled (measured: 38px).
      // Waiting for the IPC round trip — typically 1-3ms, well inside a frame —
      // makes "the window is big enough" true before the first painted frame.
      // The 80ms deadline is not optimism management: if the IPC is slow or the
      // window is gone, the animation must still run, because the viewport is
      // already mounted and a tween that never starts is a permanently wrong box.
      if (leadPending) {
        let started = false;
        const startOnce = () => {
          if (started) return;
          started = true;
          // A newer commit may have superseded this one while we waited.
          if (viewportTweenTargetRef.current !== decision.height) return;
          runTween();
        };
        void leadPending.then(startOnce, startOnce);
        window.setTimeout(startOnce, 80);
      } else {
        runTween();
      }
    },
    [viewportHeight, resizeOverlayWindow, syncStreamingHeightBaseline],
  );

  // Put the animated box on the viewport's CURRENT natural height, right now,
  // in the caller's frame.
  //
  // The ResizeObserver path below is rAF-debounced, so it is always one frame
  // behind — fine for a discrete change that is about to be tweened anyway, and
  // NOT fine while the width is animating, where one frame of lag between the
  // two axes is precisely the artifact being removed. The width transition
  // therefore calls this from its own onUpdate: reading the scroller's
  // offsetHeight there flushes layout at the width framer has just written, so
  // the height applied is the one that width implies, in the same frame.
  const syncViewportHeightToContent = useCallback(() => {
    // Stop any in-flight height tween FIRST, before the "nothing to do" check.
    // Calling this at all means another clock has taken the height over, and a
    // tween must not keep running underneath it. Ordering it after the check
    // left a hole: if the tween's target happened to equal the current natural
    // height for a frame, the early return let it carry on animating on its own
    // clock in the middle of a width transition.
    if (viewportTweenRef.current) {
      viewportTweenRef.current.stop();
      viewportTweenRef.current = null;
      viewportTweenTargetRef.current = null;
    }
    const el = scrollContainerRef.current;
    const natural = el ? Math.max(0, Math.round(el.offsetHeight)) : 0;
    if (viewportAppliedRef.current === natural) return;
    viewportAppliedRef.current = natural;
    viewportHeight.set(natural);
  }, [viewportHeight]);

  // The height AUTO sizing would choose RIGHT NOW, computed rather than
  // remembered — a recorded value goes stale while a pin is in force, which is
  // exactly when a release needs to consult it (pin, let three answers stream
  // in, drag back: the remembered height is the one from before the pin).
  //
  // THERE IS DELIBERATELY NO CACHE BEHIND THIS. A previous version kept the last
  // auto height in a ref as a fallback, refreshed from the reporter and both
  // animation onCompletes. Instrumented against the real app it was both wrong
  // and unused: clearing a pin let the reporter accept two STALE heights (553,
  // then 537, where auto was 527) before onComplete corrected it, and the
  // fallback never fired once — this function returned the right answer, to the
  // pixel, every time. A cache that is only consulted when this returns 0 can
  // only be consulted when there is no contentRef at all, and a release with no
  // shell has nothing to decide.
  //
  // chrome + min(natural viewport, the caps that would apply unpinned). The
  // viewport's natural height is not readable while pinned, because the pin is
  // a min-height on it — so the floor is dropped with a DIRECT style write and
  // put straight back. Direct, not through the MotionValue, because framer
  // flushes styles on its own frame and this must be true for the very next
  // layout read; framer rewrites the property next frame regardless.
  //
  // Returns 0 when it cannot be computed (no viewport mounted), which the
  // caller treats as "fall back to the recorded height".
  const measureAutoHeight = useCallback(() => {
    const contentEl = contentRef.current;
    if (!contentEl) return 0;
    const boxEl = viewportBoxRef.current;
    const scrollEl = scrollContainerRef.current;
    // No viewport in the DOM: the panel IS its chrome, and that is the auto size.
    if (!boxEl || !scrollEl) return contentEl.offsetHeight;
    const chromeHeight = contentEl.offsetHeight - boxEl.offsetHeight;
    if (!(chromeHeight >= 0)) return 0;
    // RESTORED IN `finally`, and that is not ceremony. framer writes this
    // property only when the MotionValue behind it CHANGES, and dropping the
    // floor here does not change it — so a restore that is skipped is never
    // written again. Probed in the real app by throwing between the write and
    // the restore: the viewport kept `min-height: 0px` indefinitely, the pin's
    // floor was gone, and the window sat 221px taller than the panel. That is
    // the transparent dead strip, arrived at from a new direction.
    const previousMinHeight = scrollEl.style.minHeight;
    let naturalViewport = 0;
    try {
      scrollEl.style.minHeight = '0px';
      naturalViewport = scrollEl.scrollHeight;
    } finally {
      scrollEl.style.minHeight = previousMinHeight;
    }
    const availHeight = typeof window !== 'undefined' ? window.screen?.availHeight ?? 0 : 0;
    // Both bounds scrollMaxH applies when nothing is pinned. The width-derived
    // one is read at the CURRENT panel width; a release that also changes the
    // width can therefore be off by the 320↔560 difference, which only bites on
    // content long enough to be capped either way.
    const cap = Math.min(
      widthDerivedScrollMax(shellWidth.get(), {
        collapsedWidth: SHELL_WIDTH_COLLAPSED,
        expandedWidth: SHELL_WIDTH_EXPANDED,
      }),
      verticalScrollCap({ availHeight, chromeHeight }),
    );
    return chromeHeight + Math.min(naturalViewport, cap);
  }, [shellWidth, SHELL_WIDTH_COLLAPSED, SHELL_WIDTH_EXPANDED]);

  // Measure the viewport's NATURAL height and feed it to the commit rule.
  //
  // The observer watches the INNER scroller, whose height is still content-
  // driven exactly as before — the animated height lives on the wrapper. That
  // separation is what keeps this from being a feedback loop: writing the
  // wrapper's height cannot change what is being measured.
  useLayoutEffect(() => {
    let raf: number | null = null;
    const measure = () => {
      raf = null;
      const el = scrollContainerRef.current;
      commitViewportHeight(el ? el.offsetHeight : 0);
    };
    const schedule = () => {
      if (raf !== null) return;
      raf = requestAnimationFrame(measure);
    };
    const el = scrollContainerRef.current;
    // No viewport in the DOM: the panel is empty, so the box contracts to 0.
    // This is the CONTRACT half of auto expand/contract — it runs on the same
    // curve as the expand because it goes through the same commit rule.
    if (!el) {
      commitViewportHeight(0);
      return;
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    schedule();
    return () => {
      observer.disconnect();
      if (raf !== null) cancelAnimationFrame(raf);
    };
    // showAnswerPanel is the mount gate for the scroller, so this must re-run
    // when it flips — that is the edge that starts both the expand and the
    // contract.
  }, [showAnswerPanel, commitViewportHeight]);

  // The answer area's faded edges (index.css, .overlay-scroll-fade), for as
  // long as the scroller is mounted.
  useLayoutEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    return attachScrollFade(scroller, { top: 24, bottom: 32, name: '--ov-fade' });
  }, [showAnswerPanel]);

  useEffect(
    () => () => {
      viewportTweenRef.current?.stop();
      viewportTweenRef.current = null;
    },
    [],
  );


  // Re-pin the chat to the bottom for the current frame (iMessage-style sticky
  // bottom). Hoisted out of the animation callback so both the spring's
  // per-frame onUpdate and the reduced-motion snap path share one definition.
  // A single layout read + single write, no forced flush.
  const pinScrollBottomIfNeeded = useCallback(() => {
    if (!wasAtBottomRef.current) return;
    const c = scrollContainerRef.current;
    if (c) {
      // The bottom, or a held answer's start (#854).
      c.scrollTop = followTargetFor(c);
      // Keep the interrupt-detection ref (see the scroll listener below)
      // in sync with this programmatic write. Without this, a width/height
      // transition that SHRINKS scrollHeight (e.g. a code block collapsing
      // reflows text to fewer lines) would make this write's new scrollTop
      // read as a decrease from the stale lastScrollTopRef value on the next
      // scroll event, misread as a user-initiated upward scroll, and falsely
      // arm auto-scroll suppression mid-stream.
      lastScrollTopRef.current = c.scrollTop;
    }
  }, [followTargetFor]);

  // Sibling of pinScrollBottomIfNeeded for the OPPOSITE case: called from the
  // same per-frame site, active exactly when the user has an armed interrupt
  // (see clientHeightAtInterruptRef's comment above for why this exists).
  // Grows a trailing spacer node to match whatever clientHeight has grown by
  // since the interrupt, so scrollHeight keeps pace and the browser never
  // needs to clamp scrollTop to fit a taller viewport into the same content
  // — the user's chosen distance-from-bottom stays exactly what they left it
  // at, instead of shrinking as the panel grows around them.
  const reserveScrollHeadroomIfNeeded = useCallback(() => {
    if (autoScrollSuppressedForMsgIdRef.current === null) return;
    const c = scrollContainerRef.current;
    const spacer = scrollSpacerRef.current;
    if (!c || !spacer) return;
    const growth = c.clientHeight - clientHeightAtInterruptRef.current;
    if (growth > 0) spacer.style.height = `${growth}px`;
  }, []);

  const startTransition = useCallback(
    (targetWidth: number) => {
      // The user's drag owns `shellWidth` for its duration. Without this the
      // first token of a code answer arriving mid-drag would call
      // startTransition (queueToken's eager-expand path) and animate the panel
      // out from under the pointer, fighting the drag's own .set() every frame.
      // Guarding the single choke point covers all four callers — the manual
      // toggle, checkCodeVisibility, the aux-window action and queueToken.
      if (isResizingRef.current) return;
      codeExpandedRef.current = targetWidth === SHELL_WIDTH_EXPANDED;
      transitionTargetRef.current = targetWidth;

      const fromWidth = Math.round(shellWidth.get());

      // iMessage-style sticky bottom. Capture the user's scroll intent now,
      // before scrollMaxH starts changing. If they were at (or near) the
      // bottom, we keep them pinned there throughout the animation so growing
      // viewport height doesn't reveal stale history below the visible chat.
      const container = scrollContainerRef.current;
      if (container) {
        const distanceFromBottom =
          container.scrollHeight - (container.scrollTop + container.clientHeight);
        // Never re-arm the sticky-bottom pin while the user has an active
        // auto-scroll interrupt in effect for the current stream — otherwise
        // a transition retriggered mid-stream (e.g. more code streaming in
        // re-firing checkCodeVisibility -> startTransition) would snapshot
        // wasAtBottomRef purely from raw distance, and pinScrollBottomIfNeeded
        // would then fight the user's scroll-up for the transition's whole
        // duration regardless of the suppression ref being armed elsewhere.
        // Held at an answer's start (#854) counts as following: the pin then
        // keeps that first line in place while the reflow moves it.
        wasAtBottomRef.current = (distanceFromBottom <= 8 || isAnswerStartHoldBinding(container)) && !isAutoScrollSuppressed();
      }

      // No meaningful width change: nothing to animate, no native resize.
      if (Math.abs(targetWidth - fromWidth) <= 1) {
        if (animationControlsRef.current) animationControlsRef.current.stop();
        animationControlsRef.current = null;
        // Snap the live width to the target so the box rests at the exact width.
        shellWidth.set(targetWidth);
        return;
      }

      // ACCESSIBILITY (WCAG 2.3.3): honor "Reduce Motion" — snap to the target
      // width with no animated travel, then settle height once. No suppression
      // window needed because there is no multi-frame tween to protect against.
      if (prefersReducedMotionRef.current) {
        if (animationControlsRef.current) animationControlsRef.current.stop();
        animationControlsRef.current = null;
        // Same rule as onComplete: only if nothing else owns the channel.
        if (!viewportTweenRef.current) heightReportSuppressedUntilRef.current = 0;
        // Snap the width to the target with no animated travel; content reflows
        // once to the final width.
        shellWidth.set(targetWidth);
        pinScrollBottomIfNeeded();
        reserveScrollHeadroomIfNeeded();
        // The width just changed, so the viewport's natural height did too.
        syncViewportHeightToContent();
        const h = contentRef.current?.offsetHeight ?? 0;
        if (h > 0) {
          resizeOverlayWindow(h);
          syncStreamingHeightBaseline(h);
        }
        return;
      }

      // Suppress the ResizeObserver's own per-frame HEIGHT reporting for the
      // whole animation: the live `width` animation reflows content height every
      // frame, so the ResizeObserver fires ~60× and each height setBounds would
      // re-raster the transparent backdrop-blur window → flicker. (There is NO
      // width setBounds to suppress — the window width is fixed.) Instead the
      // animation drives a single, RATE-LIMITED height channel below. The
      // deadline EXTENDS on every (re)trigger so a mid-flight scroll retarget
      // keeps the observer suppressed across the blended motion; a generous tail
      // covers the spring's settle past visualDuration. Self-expiring so an
      // interrupted spring can never wedge reporting off. Math.max, not a bare
      // assignment: a height tween may already have armed a deadline, and this
      // must never SHORTEN one. It is a fail-safe either way — onComplete clears
      // it explicitly, and only once the other channel is idle too.
      heightReportSuppressedUntilRef.current = Math.max(
        heightReportSuppressedUntilRef.current,
        Date.now() + OVERLAY_RESIZE_DURATION_MS + RESIZE_SUPPRESSION_TAIL_MS,
      );

      // Height channel for the animation. The chat scroll viewport's max-height
      // is derived from the LIVE width (widthDerivedScrollMax: 320px collapsed →
      // 560px expanded), so it ramps up with the spring on EXPAND. If we only
      // settled height at onComplete the OS window would stay short for the whole
      // expand and CLIP the bottom of the growing content until it jumped at the
      // end. So we track height during the animation, but:
      //   • driven from the spring's onUpdate (same frame it reads offsetHeight
      //     from, so the window edge and the panel are computed from one
      //     consistent layout, never a frame apart);
      //   • rate-limited to ~30fps (33ms) so a height step from streaming growth
      //     mid-tween stays below perception;
      //   • integer-deduped, so a stable height issues no redundant setBounds
      //     (no needless blur re-raster).
      // 30fps stays well under 60fps, so it does not reintroduce the per-frame
      // native setBounds that the suppression machinery exists to prevent.
      let lastHeightReportAt = 0;
      const HEIGHT_REPORT_INTERVAL_MS = 33; // ~30fps
      // What the OS window has been TOLD. ARM THE HEADROOM UP FRONT rather than
      // seeding with the panel's current height: the grow branch below can only
      // react on the frame AFTER the panel crosses this value, so with no
      // runway the first growth step clips by exactly that step. Measured: 27px
      // and 22px single-frame clips, which is one line-wrap. One extra setBounds
      // at the start buys ~4 lines of runway and the invariant holds from frame
      // one. On a transition whose height SHRINKS this leaves the window a
      // buffer too tall for the run — transparent, not hit-tested (the hover
      // gate uses the panel rect), and settled exactly by onComplete.
      let committedWindowHeight = contentRef.current?.offsetHeight ?? 0;
      if (committedWindowHeight > 0) {
        committedWindowHeight += STREAMING_HEIGHT_GROW_BUFFER_PX;
        lastHeightReportAt = Date.now();
        resizeOverlayWindow(committedWindowHeight);
        syncStreamingHeightBaseline(committedWindowHeight);
      }

      // WIDTH SPRING on the renderer clock (600↔732 inside the fixed window).
      // Why a spring instead of the old duration+bezier tween:
      //
      //   The scroll scanner re-fires startTransition whenever a code block
      //   crosses the viewport edge during a scroll. A duration+bezier RESTARTS
      //   from progress 0 (zero velocity) at the current width on each re-fire,
      //   so a scroll through mixed code/text stacked velocity discontinuities
      //   = the perceived stutter. We deliberately DO NOT call .stop() before
      //   re-issuing: framer-motion reads the motion value's CURRENT velocity
      //   and retargets the spring in-flight, blending consecutive expand /
      //   contract scans into one continuous motion. stop() would zero that
      //   velocity and reintroduce the hitch, so it is reserved for the
      //   no-op / reduced-motion / unmount paths only.
      //
      //   bounce:0 (critically damped, see OVERLAY_RESIZE_SPRING) means an
      //   uninterrupted run has NO overshoot and reads identically to the old
      //   drawer tween. Any micro-overshoot during an interrupted retarget is
      //   renderer-only (it nudges the CSS width, never a native width setBounds —
      //   the window width is fixed), so it is safe.
      //
      // 2026-09-13 — THE WIDTH KEEPS THIS SPRING, UNCHANGED. The overlay's auto
      // expand/contract was reworked to give the HEIGHT axis a card-resize tween
      // (300ms / cubic-bezier(0.22, 1, 0.36, 1) — see the viewport height channel
      // above); the width was briefly moved to that curve too and then moved
      // back, by choice, after watching the two side by side in the real overlay.
      // Width stays the 420ms weighted spring it has always been.
      //
      // That decision also deleted machinery rather than adding it. A tweened
      // width needed a hybrid — tween on a fresh transition, spring on a retarget
      // — because a tween restarts from progress 0 and therefore from ZERO
      // velocity, and the scroll scanner re-fires startTransition every time a
      // code block crosses the viewport edge. Measured over five retargets at
      // 150ms (scripts/overlay-motion/ab-retarget-probe.mjs, live CSS width
      // sampled per rAF, velocity step read AT each retarget instant):
      //     spring          mean step 0.55 px/ms
      //     pure tween      mean step 1.86 px/ms   ← 3.4x the discontinuity
      //     tween + spring  mean step 0.54 px/ms
      // A spring needs none of that: framer retargets it in flight, carrying the
      // current velocity into the new target, which is why .stop() is deliberately
      // NOT called before re-issuing here. The rig still reaches the rejected
      // variants for anyone re-opening the question — `?v=before,after` on
      // overlayResizeHarness.html, plus `retarget=tween`.
      animationControlsRef.current = animate(shellWidth, targetWidth, {
        ...OVERLAY_RESIZE_SPRING,
        onUpdate: () => {
          pinScrollBottomIfNeeded();
          reserveScrollHeadroomIfNeeded();
          // BEFORE the rate-limit check, and before reading contentRef: the two
          // axes have to move together. The panel is a little wider than it was
          // last frame, so the text has re-wrapped and the viewport's natural
          // height has changed; the animated box takes that value now, in this
          // frame, rather than one frame later via the observer. Rate-limiting
          // this would be rate-limiting the height animation itself.
          syncViewportHeightToContent();
          const h = contentRef.current?.offsetHeight ?? 0;
          if (h <= 0) return;

          // THE WINDOW MUST LEAD A GROWING PANEL, NOT FOLLOW IT. The card is
          // `overflow-hidden` with the footer at the bottom, so any frame where
          // the window is shorter than the panel is a visibly sliced send
          // button. A 30fps follower left 9 such frames, worst 36px, on the
          // manual width toggle. Reporting every growth frame instead was not
          // enough either — `resizeOverlayWindow` is async IPC, so the setBounds
          // lands a frame late and a single 34px re-wrap step still clipped.
          //
          // So commit AHEAD, which is the rule the streaming height channel
          // already runs on: overshoot by STREAMING_HEIGHT_GROW_BUFFER_PX (~4
          // lines) and do nothing until the panel catches up to it. Fewer native
          // calls than a follower, not more, and the invariant holds at every
          // instant. The extra transparent height is not a dead strip that eats
          // clicks — the hover gate hit-tests the PANEL's rect, not the window's
          // — and onComplete settles the window to the exact height.
          // Top up on a LOW-WATER MARK, not on the crossing. Reacting when the
          // panel has already passed the committed height is inherently one
          // frame late — measured as a single 25px clipped frame even with the
          // headroom armed up front, because a line-wrap step lands entirely
          // within one frame. Re-committing while half the buffer is still
          // unused means the panel never reaches the window's edge at all, so
          // any single-frame step below that half can't clip.
          if (h + STREAMING_HEIGHT_GROW_BUFFER_PX / 2 > committedWindowHeight) {
            committedWindowHeight = h + STREAMING_HEIGHT_GROW_BUFFER_PX;
            lastHeightReportAt = Date.now();
            resizeOverlayWindow(committedWindowHeight);
            syncStreamingHeightBaseline(committedWindowHeight);
            return;
          }

          // SHRINKING follows, rate-limited — a window taller than the panel is
          // transparent and harmless, so it can lag. The `- BUFFER` guard is
          // what stops this branch from immediately undoing the headroom the
          // grow branch just committed and oscillating (+96/-96) against it:
          // while the panel is still climbing INTO that headroom it is by
          // definition within a buffer of the window, so nothing is reported.
          const now = Date.now();
          if (h >= committedWindowHeight - STREAMING_HEIGHT_GROW_BUFFER_PX) return;
          if (now - lastHeightReportAt < HEIGHT_REPORT_INTERVAL_MS) return;
          lastHeightReportAt = now;
          committedWindowHeight = h;
          resizeOverlayWindow(h);
          syncStreamingHeightBaseline(h);
        },
        onComplete: () => {
          animationControlsRef.current = null;
          // Hand reporting back to normal FIRST so the settle below actually
          // fires (the ResizeObserver early-returns while suppression is live) —
          // but ONLY if the HEIGHT channel is not still mid-tween. The two
          // overlap routinely: a code block appearing widens the panel AND grows
          // the viewport, so both transitions run, and whichever finished first
          // would otherwise zero the shared deadline out from under the other.
          // That hands the channel back to `reportShellSize` while a tween is
          // still driving it — two writers, the exact clobber the guard inside
          // reportShellSize exists to prevent. The settle below does not need the
          // deadline cleared: it calls resizeOverlayWindow directly, and the
          // other channel clears the deadline when IT finishes.
          if (!viewportTweenRef.current) heightReportSuppressedUntilRef.current = 0;
          // Authoritative HEIGHT settle: one setBounds for the final, exact
          // content height after the width (and therefore the width-derived
          // scroll max) has fully settled — guarantees the final frame is exact
          // even if the last rate-limited sample landed a few px short.
          syncViewportHeightToContent();
          const settledHeight = contentRef.current?.offsetHeight ?? 0;
          resizeOverlayWindow(settledHeight);
          syncStreamingHeightBaseline(settledHeight);
        },
      });
    },
    [
      shellWidth,
      SHELL_WIDTH_EXPANDED,
      resizeOverlayWindow,
      syncStreamingHeightBaseline,
      pinScrollBottomIfNeeded,
      reserveScrollHeadroomIfNeeded,
      isAutoScrollSuppressed,
      isAnswerStartHoldBinding,
      syncViewportHeightToContent,
    ],
  );

  // Manual resize toggle. Reads the LIVE shell width (not codeExpandedRef) so it
  // toggles correctly even mid-tween, pins the chosen width as a manual override
  // (suspending auto-resize), and animates through the SAME startTransition path
  // the auto-machinery uses — so manual and automatic expansion are visually
  // identical (both CSS-only now).
  const handleManualResizeToggle = useCallback(() => {
    const current = Math.round(shellWidth.get());
    const target =
      current >= SHELL_WIDTH_EXPANDED ? SHELL_WIDTH_COLLAPSED : SHELL_WIDTH_EXPANDED;
    manualWidthOverrideRef.current = target;
    startTransition(target);
  }, [shellWidth, startTransition, SHELL_WIDTH_COLLAPSED, SHELL_WIDTH_EXPANDED]);

  // ── Collapsed width follows the quick-action row ──────────────────────────
  // The row holds whichever five buttons Settings › Overlay put there, and in
  // several languages a long pick (What did I miss?, Brainstorm) pushes the
  // last chip onto a second line at the default collapsed width. So the row is
  // measured from layout and the collapsed width grows to fit it
  // (collapsedWidthForRow: never below the default, never above the expanded
  // width). English with Inter and the default five fits the default.
  const overlayButtonOrder = useOverlayButtonOrder();
  const overlayRow = overlayRowOf(overlayButtonOrder);
  const overlayCustomButtons = useOverlayCustomButtons();
  const quickRowRef = useRef<HTMLDivElement>(null);
  const rowMeasureRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = quickRowRef.current;
    const card = shellRef.current;
    const measureRow = rowMeasureRef.current;
    if (!row || !card || !measureRow || typeof ResizeObserver === 'undefined') return;
    const px = (v: string) => parseFloat(v) || 0;
    const measure = () => {
      // The hidden row is the real chips laid out on one line at their
      // natural width, so its width IS the single-line need; add the card
      // chrome around the row (its borders: card width minus row width).
      const chrome = px(getComputedStyle(card).width) - px(getComputedStyle(row).width);
      const next = px(getComputedStyle(measureRow).width) + chrome;
      setQuickRowNeed((prev) => (Math.abs(prev - next) < 0.25 ? prev : next));
    };
    measure();
    // Fires on language changes, when Inter finishes loading over the
    // fallback font, and when Settings › Overlay changes the row's buttons.
    // Answer/Stop does not move this row.
    const ro = new ResizeObserver(measure);
    ro.observe(measureRow);
    return () => ro.disconnect();
  }, []);

  // When the collapsed width changes, move a panel that is resting at (or
  // heading to) the old collapsed width onto the new one. Expanded, dragged
  // and custom widths are left alone. Only a change of the row's buttons
  // animates; the first measure and a late-loading font snap, inside the
  // reflow they come with. A spring already in flight is redirected, never
  // stopped: its completion is what settles the window height.
  const quickRowKey = overlayRow.join('|');
  const appliedRowKeyRef = useRef(quickRowKey);
  const appliedCollapsedRef = useRef(SHELL_WIDTH_COLLAPSED);
  useLayoutEffect(() => {
    const rowDriven = appliedRowKeyRef.current !== quickRowKey;
    appliedRowKeyRef.current = quickRowKey;
    const previous = appliedCollapsedRef.current;
    appliedCollapsedRef.current = SHELL_WIDTH_COLLAPSED;
    if (previous === SHELL_WIDTH_COLLAPSED) return;
    if (isResizingRef.current || codeExpandedRef.current) return;
    const inFlight = animationControlsRef.current !== null;
    const atPrevious = inFlight
      ? transitionTargetRef.current === previous
      : Math.abs(shellWidth.get() - previous) <= 1;
    if (!atPrevious) return;
    if (manualWidthOverrideRef.current !== null) {
      manualWidthOverrideRef.current = SHELL_WIDTH_COLLAPSED;
    }
    if (inFlight || (rowDriven && hasRenderedExpandedRef.current)) {
      startTransition(SHELL_WIDTH_COLLAPSED);
      return;
    }
    transitionTargetRef.current = SHELL_WIDTH_COLLAPSED;
    shellWidth.set(SHELL_WIDTH_COLLAPSED);
  }, [SHELL_WIDTH_COLLAPSED, quickRowKey, shellWidth, startTransition]);

  // ── Free-form resize handles ──────────────────────────────────────────────
  // EAST-side directions only ('e', 's', 'se'). A west-side handle would need
  // the window's X origin to move, which setOverlayDimensionsAnchored
  // deliberately never does: an X-origin move flashes for a frame on macOS
  // because Chromium does not sync setBounds to renderer paint. Growing
  // rightward from a left-anchored window is the only artifact-free direction,
  // so it is the only one offered — rather than shipping 'w'/'sw' handles that
  // compute (startWidth - dx) while the window still grows rightward, which
  // makes dragging the west edge leftward push the panel to the RIGHT.
  //
  // Pointer events are the single input path, so Windows never starts a
  // duplicate mouse drag session alongside the pointer one.
  // Content presence decides the PANEL's width floor (600 collapsed with
  // nothing asked, 732 once there is content). A ref, so the drag callback
  // does not take a new identity on every message.
  const hasContentRef = useRef(false);
  hasContentRef.current = messages.length > 0;

  const handleResizePointerDown = useCallback(
    (direction: OverlayResizeDirection, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || isResizingRef.current) return;
      // NOT preventDefault(): calling it on pointerdown suppresses the
      // compatibility mouse events, and with them the `dblclick` that the
      // reset gesture is built on. Text selection is prevented by
      // `user-select: none` on .resize-handle instead, and window dragging by
      // its -webkit-app-region: no-drag.
      e.stopPropagation();

      const handleEl = e.currentTarget;
      const { pointerId } = e;
      // Capture keeps the move stream coming even when the pointer leaves the
      // 16px strip; best-effort because a detached node can reject it.
      try {
        handleEl.setPointerCapture(pointerId);
      } catch {
        /* capture is an optimisation, not a requirement */
      }

      const contentEl = contentRef.current;
      const scrollEl = scrollContainerRef.current;
      const startX = e.clientX;
      const startY = e.clientY;
      const widthDriven = direction === 'e' || direction === 'se';
      // DIRECT MANIPULATION. The edge under the pointer is the PANEL's edge and
      // it starts where it visibly is — not at the window width (which snapped
      // a collapsed panel 132px wider on the first move) and not at the
      // pointer's x (which left a 66px dead zone against the floor). Wherever
      // in the 16px strip the user grabbed, that offset to the edge holds for
      // the whole drag, so the edge moves exactly as far as the pointer does.
      const startWidth = Math.round(shellWidth.get());
      // Where the window actually IS: the pin, or the panel when it stands
      // taller than the pin (a floor-mode pin the answer has grown past, or a
      // chrome that outgrew it).
      const startHeight = Math.round(
        Math.max(
          customOverlayHeightRef.current ?? 0,
          contentEl?.offsetHeight ?? OVERLAY_MIN_WINDOW_HEIGHT,
        ),
      );
      // The panel's left inside the window (66 collapsed, 0 expanded), frozen
      // for the drag: only the edge under the pointer moves.
      const panelLeft = Math.round(contentEl?.getBoundingClientRect().left ?? 0);
      const availWidth = window.screen?.availWidth ?? 0;
      const availHeight = window.screen?.availHeight ?? 0;
      const pinsHeight = pinsHeightFor(direction, customOverlayHeightRef.current !== null);
      // (There used to be a `pinsWidth` here, consumed by a single
      // `if (pinsWidth) setCustomWindowWidth(...)` that sat INSIDE a
      // `if (widthDriven)` — where `customWindowWidth !== null || widthDriven`
      // is true by construction. The release path now decides per axis through
      // planResizeRelease, so the dead term is gone rather than moved.)
      const previousManualOverride = manualWidthOverrideRef.current;
      const previousPinIsCeiling = heightPinIsCeilingRef.current;
      const previousPinStreamId = heightPinStreamIdRef.current;

      // Floors — the controlled range. Panel widths, in the numbers the user
      // sees; heights as the overlay would size itself right now. Both are
      // bounded by where the drag starts, so a floor can never be a jump.
      const minWidth = panelWidthFloorFor({ hasContent: hasContentRef.current, startWidth });
      // Height: the chrome when empty (the default state), 450 once there are
      // responses — a manual floor only. Auto expand/contract never consults
      // it: it reports the content height whenever no height is pinned.
      const minHeight = contentEl
        ? manualHeightFloorFor({
            hasContent: hasContentRef.current,
            chromeHeight: scrollEl
              ? contentEl.offsetHeight - scrollEl.clientHeight
              : contentEl.offsetHeight,
            maxHeight: maxWindowHeightFor(availHeight),
          })
        : OVERLAY_MIN_WINDOW_HEIGHT;
      // Ceilings — what the window IS right now, until the envelope echo lands
      // (one IPC round-trip, about a frame) and raises them. The panel cannot
      // outgrow the window it is painted in, so the interim ceiling is the
      // current window, never the display.
      // panelLeft is contentEl's rect (the padding box), while startWidth is the
      // CARD's width — different boxes since the panel became inset. Give back
      // both insets or the drag lets the card grow into the ring's gutter.
      let maxWidth = Math.max(
        startWidth,
        overlayWindowWidthRef.current - panelLeft - OVERLAY_PANEL_INSET * 2,
      );
      let maxHeight = startHeight;

      isResizingRef.current = true;
      dragPanelLeftRef.current = panelLeft;
      // Mount the chat viewport before the first move so the panel can grow
      // with the pointer (the drag renders in CSS through verticalCap), instead
      // of the window growing under a panel that stays its chrome height.
      if (pinsHeight) {
        setHeightPinned(true);
        // The drag renders through the pinned cap: the size under the pointer
        // is the panel's size, exactly.
        heightPinIsCeilingRef.current = true;
        // Only a stream that has already SHOWN text keeps the ceiling: the
        // user sized the overlay around an answer they can see. A question
        // whose placeholder is reserved but has no tokens yet (the wait for
        // the first token can run several seconds) must still grow the
        // overlay when it arrives — otherwise a resize made while waiting
        // reads as "no answer was produced".
        heightPinStreamIdRef.current = streamingTextRef.current
          ? streamingMsgIdRef.current
          : null;
      }
      // Pin the panel where it is: mx-auto would re-centre it the instant the
      // window grows to its envelope. Inline margins override the class; they
      // are cleared once the window has shrunk back to fit, when centring
      // resolves to the same place.
      if (contentEl) {
        contentEl.style.marginLeft = `${panelLeft}px`;
        contentEl.style.marginRight = '0px';
      }
      // A manual WIDTH suspends auto expand/collapse, like the toggle does. A
      // height-only drag leaves the width channel exactly as it found it.
      if (widthDriven) manualWidthOverrideRef.current = startWidth;
      // The hover gate is suppressed for the drag; make sure the window is
      // interactive before it stops looking.
      void window.electronAPI?.setOverlayHoverInteractive?.(true).catch(() => {});

      // ONE native resize: grow to the envelope so the entire drag can render in
      // CSS. Everything native waits on this promise so a release can never
      // overtake the grab.
      const envelopeApi = window.electronAPI?.overlayResizeEnvelope;
      const envelopeReady: Promise<void> = envelopeApi
        ? Promise.resolve(
            envelopeApi({
              phase: 'begin',
              // Diagnostic only: lets the main-process trace tell a south drag
              // from an east one, and shows the floors the drag was bounded by.
              drag: { direction, startWidth, startHeight, minWidth, minHeight, panelLeft },
            }),
          )
            .then((env) => {
              if (!env || !isResizingRef.current) return;
              maxWidth = Math.max(maxWidth, env.width - panelLeft - OVERLAY_PANEL_INSET * 2);
              maxHeight = Math.max(maxHeight, env.height);
            })
            .catch(() => {
              /* no envelope: the drag is bounded by the current window */
            })
        : Promise.resolve();

      let latest = { width: startWidth, height: startHeight };
      // A pointerdown that never moves is a CLICK, not a resize. Without this
      // every click on a handle would pin the overlay at its current size —
      // and, because the two clicks of a double-click each run this handler,
      // the trailing end()'s async persist would race the reset that the
      // dblclick just performed and write the cleared size straight back.
      let moved = false;
      // Pointer TRAVEL, not "the computed frame differs from the start frame".
      const DRAG_THRESHOLD_PX = 3;

      const move = (event: PointerEvent) => {
        if (!isResizingRef.current) return;
        // Self-healing net: if the button is already up we missed the pointerup
        // (capture stolen by an OS gesture, release outside every Natively
        // window). Ending here on the next move cannot false-positive the way a
        // window 'blur' listener would — the overlay is a non-activating panel
        // and blurs for reasons that have nothing to do with the drag.
        if (event.buttons === 0) {
          end();
          return;
        }
        const dx = event.clientX - startX;
        const dy = event.clientY - startY;
        if (!moved) {
          if (Math.abs(dx) <= DRAG_THRESHOLD_PX && Math.abs(dy) <= DRAG_THRESHOLD_PX) return;
          moved = true;
        }
        const next = computeResizeFrame({
          direction,
          dx,
          dy,
          startWidth,
          startHeight,
          maxWidth,
          maxHeight,
          minWidth,
          minHeight,
        });
        if (next.width === latest.width && next.height === latest.height) return;
        // CSS only — no native call per frame. The panel is bound to shellWidth
        // and the chat viewport to verticalCap (via measureVerticalCap), both
        // MotionValues that update at display refresh rate without a render.
        if (next.width !== latest.width) shellWidth.set(next.width);
        if (pinsHeight && next.height !== latest.height) {
          customOverlayHeightRef.current = next.height;
          measureVerticalCap();
        }
        latest = next;
      };

      const detach = () => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', end, true);
        window.removeEventListener('pointercancel', end, true);
        window.removeEventListener('lostpointercapture', end, true);
      };

      // Second native resize: fit the result (or, for a click, return to the
      // pre-drag size). Always after the grab has landed.
      const finishEnvelope = (final?: { width: number; height: number }) =>
        envelopeReady.then(() => Promise.resolve(envelopeApi?.({ phase: 'end', final })));

      const restoreCentering = () => {
        dragPanelLeftRef.current = null;
        if (contentEl) {
          contentEl.style.marginLeft = '';
          contentEl.style.marginRight = '';
        }
      };

      function end() {
        if (!isResizingRef.current) return;
        // Cleared FIRST and unconditionally: the ResizeObserver gates on this
        // ref, so nothing below can leave height reporting wedged off.
        isResizingRef.current = false;
        detach();
        try {
          handleEl.releasePointerCapture(pointerId);
        } catch {
          /* already released, or the node is gone */
        }

        if (!moved) {
          // A click (or one half of a double-click). Nothing pinned, nothing
          // persisted; the window returns to the size it had. Centring is
          // restored only once it has — mx-auto inside the envelope would
          // jump the panel for a frame.
          manualWidthOverrideRef.current = previousManualOverride;
          heightPinIsCeilingRef.current = previousPinIsCeiling;
          heightPinStreamIdRef.current = previousPinStreamId;
          // The viewport was mounted at grab for a drag that never came:
          // unmount it again unless a height was already pinned, or a bare
          // click on the south handle leaves an empty padded viewport behind.
          setHeightPinned(customOverlayHeightRef.current !== null);
          void finishEnvelope().catch(() => {}).finally(restoreCentering);
          return;
        }

        const panelWidth = latest.width;
        // A height-only drag must not touch the window's width: the panel may be
        // sitting collapsed (856) inside a window the user widened earlier
        // (1044), and fitting the window to the PANEL would shrink it by 188px
        // on a drag that never moved the east edge. Only a width-driven drag
        // re-fits the window; then the panel is flush when it fills the window
        // and centred in the slack when it is narrower than the default.
        const windowWidth = widthDriven
          ? releaseWindowWidthFor(panelWidth + OVERLAY_PANEL_INSET * 2, availWidth)
          : overlayWindowWidthRef.current;
        const targetLeft = widthDriven ? Math.round((windowWidth - panelWidth) / 2) : panelLeft;
        const settleHeight = pinsHeight ? latest.height : (contentEl?.offsetHeight ?? latest.height);

        // Release settle. A collapsed panel was grabbed 66px in from the window
        // edge; it glides home on the same spring the width channel uses —
        // inside the still-transparent envelope, so nothing clips — and only
        // then does the window shrink to fit. An expanded panel is already
        // home: no glide, immediate fit. Reduce Motion snaps, as the spring
        // itself does.
        const glideHome = () =>
          new Promise<void>((resolve) => {
            if (!contentEl || targetLeft === panelLeft || prefersReducedMotionRef.current) {
              if (contentEl) contentEl.style.marginLeft = `${targetLeft}px`;
              resolve();
              return;
            }
            const left = motionValue(panelLeft);
            const unsubscribe = left.on('change', (v: number) => {
              contentEl.style.marginLeft = `${v}px`;
              // The glide moves the panel's LEFT, which shellWidth's stream
              // never sees — keep the pill and toggle on the panel through it.
              const l = Math.round(v);
              window.electronAPI
                ?.sendOverlayToggleAnchor?.({ panelRight: l + panelWidth, panelLeft: l })
                .catch(() => {});
            });
            animate(left, targetLeft, {
              ...OVERLAY_RESIZE_SPRING,
              onComplete: () => {
                unsubscribe();
                contentEl.style.marginLeft = `${targetLeft}px`;
                resolve();
              },
            });
          });

        void glideHome()
          .then(() => finishEnvelope({ width: windowWidth, height: settleHeight }))
          .then((applied) => {
            // Adopt the size the window ACTUALLY became: the main process clamps
            // to the work area of the display the window sits on, which can
            // differ from window.screen on a multi-monitor setup.
            const settledWidth =
              typeof applied?.width === 'number' && applied.width > 0 ? applied.width : windowWidth;
            const settledHeight =
              typeof applied?.height === 'number' && applied.height > 0
                ? applied.height
                : settleHeight;
            // Bounded by the panel width the settled WINDOW can hold, not by the
            // window itself — the panel has to leave its gutter free.
            // Bounded by the panel width the settled WINDOW can hold, not by the
            // window itself — the panel has to leave its gutter free.
            const settledPanel = Math.min(panelWidth, panelWidthForWindow(settledWidth));
            overlayWindowWidthRef.current = settledWidth;
            setAppliedWindowWidth(settledWidth);

            // DID THEY MEAN AUTO? A drag that lands within a tolerance band of
            // the size auto sizing would have chosen is read as an aim AT auto,
            // not as a pin — you cannot hit the auto size by eye, and pinning a
            // visually identical size would switch auto sizing off for the rest
            // of the meeting. Per axis, because the pins are. The plan itself is
            // pure and tested: planResizeRelease in src/lib/overlaySnapToAuto.mjs.
            //
            // The width's auto target is the CLAMPED default, not the bare 732:
            // on a display too narrow for that, auto width is what the main
            // process will actually grant, and comparing against 732 would put
            // the band around a width the window can never take — swallowing
            // deliberate pins below it.
            const autoWidth = minWindowWidthFor(availWidth);
            const plan = planResizeRelease({
              widthDriven,
              pinsHeight,
              settledWidth,
              settledHeight,
              autoWidth,
              autoHeight: measureAutoHeight(),
            });

            if (plan.width === 'auto') {
              // Same end state as the double-click reset's width half: no pin,
              // no panel override, auto width restored.
              setCustomWindowWidth(null);
              // The REFS too, not just the state. reportShellSize sends
              // `requestedWindowWidthRef`, which is assigned from
              // `customWindowWidth` during RENDER — so the report below (and any
              // observer fire before React re-renders) would otherwise keep
              // asking for the dragged width and the window would sit at it.
              // Measured: the window stayed at 746 instead of returning to 732.
              requestedWindowWidthRef.current = autoWidth;
              overlayWindowWidthRef.current = autoWidth;
              setAppliedWindowWidth(autoWidth);
              manualWidthOverrideRef.current = null;
              // TARGET THE WIDTH AUTO ACTUALLY WANTS, which is not always the
              // collapsed one. `codeExpandedRef` still holds the auto expansion
              // state from before the drag (the drag never writes it; only the
              // pin branch below does), so it is the answer already. Forcing
              // collapsed here instead made the panel dip to collapsed and then
              // glide back up as the scroll scanner re-expanded it — measured in
              // the real app with a code answer on screen: panelW bottomed out
              // at 590 and returned to 718, a visible double animation on every
              // release.
              //
              // Handing the decision to the scanner instead does NOT work: it
              // early-returns when its computed visibility already equals
              // `codeExpandedRef`, so in the no-code case nothing would move and
              // the panel would simply stay at the dragged width.
              const autoPanel = codeExpandedRef.current
                ? panelWidthForWindow(autoWidth)
                : collapsedPanelForWindow(autoWidth);
              // Animated, not snapped: this is a release that hands the panel
              // back to auto sizing, and everything else auto sizing does to the
              // width is sprung. (The double-click RESET stays instant on
              // purpose — it reads as "undo", not as a motion.)
              if (prefersReducedMotionRef.current) shellWidth.set(autoPanel);
              else animate(shellWidth, autoPanel, OVERLAY_RESIZE_SPRING);
            } else if (plan.width === 'pin') {
              setCustomWindowWidth(settledWidth);
              shellWidth.set(settledPanel);
              // The chosen panel width holds until the next stream (queueToken
              // clears the override), exactly like the manual toggle.
              manualWidthOverrideRef.current = settledPanel;
              codeExpandedRef.current = settledPanel >= panelWidthForWindow(settledWidth) - 1;
            }

            if (plan.height === 'auto') {
              // Drop the pin AND its two companions, or the height would stay
              // suspended in the ceiling/stream bookkeeping with no pin left to
              // justify it (see handleResizeReset, which clears the same three).
              customOverlayHeightRef.current = null;
              heightPinIsCeilingRef.current = false;
              heightPinStreamIdRef.current = null;
              setHeightPinned(false);
            } else if (plan.height === 'pin') {
              customOverlayHeightRef.current = settledHeight;
            }
            measureVerticalCap();
            // Clearing a pin leaves the WINDOW at the dragged size with nothing
            // to pull it back: the content did not move, so the ResizeObserver
            // stays silent. Report once.
            //
            // This settles the WIDTH exactly (the refs above are already the
            // auto width). It does NOT settle the height in this tick — the
            // viewport still carries the pin's min-height here, because framer
            // flushes that style on its own frame, so the height in this report
            // is still the pinned one. The height converges a moment later
            // through its own channel: the viewport shrinks, the measuring
            // observer fires, and the tween settles the window exactly at its
            // onComplete. Verified live: pin 802 -> aim back -> 582, the auto
            // height, with the viewport's min-height back to 0px.
            if (plan.width === 'auto' || plan.height === 'auto') {
              reportShellSize();
            }
            // Session-only by design: nothing is persisted (see restoredOverlaySize).
          })
          .catch(() => {
            /* the window went away mid-drag; local state is already correct */
          })
          .finally(restoreCentering);
      }

      window.addEventListener('pointermove', move, { passive: false, capture: true });
      window.addEventListener('pointerup', end, { capture: true });
      window.addEventListener('pointercancel', end, { capture: true });
      // Safety net: a pointer stream can end without a pointerup when the
      // capture is stolen (an OS gesture, a window-manager grab). Together with
      // the buttons===0 check in `move`, this is what guarantees a drag cannot
      // stay "live" and leave height reporting suppressed.
      window.addEventListener('lostpointercapture', end, { capture: true });
    },
    // measureAutoHeight is listed because it closes over SHELL_WIDTH_EXPANDED
    // (= WINDOW_WIDTH − inset·2, recomputed per render). Without it this
    // callback keeps its cached closure whenever the other four deps are
    // unchanged, and the release would size the auto height against a stale
    // panel width. The one path that changes WINDOW_WIDTH without also changing
    // `customWindowWidth` is adoptAppliedSize reconciling a width the main
    // process clamped — a work-area or multi-monitor change, which is why this
    // is a hygiene fix and not a reproduced one.
    [customWindowWidth, shellWidth, measureVerticalCap, reportShellSize, measureAutoHeight],
  );

  // Double-click any handle to forget the custom size and return to
  // auto-sizing for the rest of this meeting (a new meeting resets it anyway).
  const handleResizeReset = useCallback(() => {
    if (isResizingRef.current) return;
    customOverlayHeightRef.current = null;
    heightPinIsCeilingRef.current = false;
    heightPinStreamIdRef.current = null;
    setHeightPinned(false);
    setCustomWindowWidth(null);
    setAppliedWindowWidth(null);
    manualWidthOverrideRef.current = null;
    shellWidth.set(defaultCollapsedForRowRef.current);
    // A WIDTH pin re-reports through the sizing effect (it lists
    // `customWindowWidth` in its deps). A height-only pin has no such path:
    // clearing a null width is not a state change, the content did not move
    // so the ResizeObserver stays silent, and both the viewport floor
    // (heightIsPinned → minHeight) and the window would keep the old pinned
    // size with nothing left to clear them. Re-derive the cap now the ref is
    // null — the viewport drops back to content height synchronously — then
    // report that height so the window contracts with it. (The width these
    // read is a ref, not this render's closure, so nothing stale is sent.)
    measureVerticalCap();
    reportShellSize();
  }, [shellWidth, measureVerticalCap, reportShellSize]);

  // ── Aux-window bridge ─────────────────────────────────────────────────────
  // The TopPill and resize toggle live in their own BrowserWindows. Broadcast
  // the UI state they render from; execute the actions they send back.
  useEffect(() => {
    window.electronAPI
      ?.sendOverlayUiState?.({
        expanded: isExpanded,
        shellWide: isShellWide,
        hasContent: messages.length > 0,
        overlayOpacity,
        themeMode: isLightTheme ? 'light' : 'dark',
        interfaceTheme,
      })
      .catch(() => {});
  }, [
    isExpanded,
    isShellWide,
    messages.length,
    overlayOpacity,
    isLightTheme,
    interfaceTheme,
  ]);

  // Cmd/Ctrl+B and the pill's Hide / Show.
  const toggleExpanded = useCallback(() => {
    // Set with the state: of two presses before React draws, the second takes the first one back.
    setIsExpanded((prev) => {
      takeFocusOnShowRef.current = !prev;
      return !prev;
    });
  }, []);

  useEffect(() => {
    const unsubscribe = window.electronAPI?.onOverlayUiAction?.((action) => {
      switch (action?.type) {
        case 'toggle-width':
          handleManualResizeToggle();
          break;
        case 'toggle-expand':
          toggleExpanded();
          break;
        // Main has already ended the meeting (the pill's Stop no longer
        // round-trips through this renderer); this is bookkeeping only.
        case 'meeting-ended':
          onMeetingEnded?.();
          break;
      }
    });
    return () => unsubscribe?.();
  }, [handleManualResizeToggle, onMeetingEnded]);

  // Stream the panel's LIVE right edge (px from the window's left edge) to the
  // main process so the toggle aux window rides the panel's top-right corner
  // through the width spring — the same corner-riding the old in-window
  // MotionValue gave. The panel is centered in the fixed window, so
  // right edge = (OVERLAY_WINDOW_WIDTH + shellWidth) / 2. MotionValue 'change'
  // fires per spring frame AND on imperative .set()s (session reset, no-op
  // snap, reduced-motion), so every path that moves the corner is covered;
  // integer dedupe keeps the IPC rate at ~60 msgs for a 0.3s spring, and
  // moving a 36px window is a compositor-only surface move (no re-raster).
  useEffect(() => {
    let lastSent = '';
    const send = (w: number) => {
      const dragLeft = dragPanelLeftRef.current;
      // Both edges: the toggle rides the right one, the pill is centred
      // between them. While a drag renders inside a wider envelope the panel
      // is left-anchored, so the centred derivation is wrong by the slack.
      const panelLeft = Math.round(
        // dragLeft is contentEl's rect — the PADDING box. The toggle rides the
        // CARD's top-right corner, one inset further in. The centred branch
        // needs no correction: it derives the card's left from the card's own
        // width, and the gutter is symmetric.
        dragLeft !== null ? dragLeft + OVERLAY_PANEL_INSET : (overlayWindowWidthRef.current - w) / 2,
      );
      const panelRight = Math.round(panelLeft + w);
      const key = `${panelLeft}:${panelRight}`;
      if (key === lastSent) return;
      lastSent = key;
      window.electronAPI?.sendOverlayToggleAnchor?.({ panelRight, panelLeft }).catch(() => {});
    };
    send(shellWidth.get());
    const unsubscribe = shellWidth.on('change', send);
    return () => unsubscribe();
  }, [shellWidth]);

  // Undetectable mode → `data-undetectable` on the document root. The resize
  // handles' cursors are gated on it in CSS: content protection hides the
  // WINDOW's pixels from capture, but the pointer is composited by the OS and
  // captured regardless (ScreenCaptureKit showsCursor / WGC IsCursorCaptureEnabled
  // both default on), so a ↔ hovering over apparently empty desktop is a tell.
  // With the mode on, the handles keep the arrow — the one affordance that
  // lives outside the protection boundary is the one that must go dark.
  useEffect(() => {
    const apply = (on: boolean) => {
      document.documentElement.dataset.undetectable = on ? 'true' : 'false';
    };
    void window.electronAPI?.getUndetectable?.().then(apply).catch(() => {});
    const unsubscribe = window.electronAPI?.onUndetectableChanged?.(apply);
    return () => unsubscribe?.();
  }, []);

  // Hover hit-test → everything outside the PANEL is click-through. The window
  // is wider than the collapsed panel (66px transparent margin each side) and
  // can be taller than it too (a pinned height still settling, a restore the
  // OS clamped, the release slack), so the test is the panel's actual rect on
  // BOTH axes — not X-margin arithmetic, which assumed the panel filled the
  // window's height and left a dead strip under a short panel that looked like
  // the desktop and ate clicks. While the pointer is outside the main process
  // flips the window to setIgnoreMouseEvents(true, {forward:true}) so clicks
  // land on the app beneath. forward:true keeps mousemove streaming even while
  // ignored, so crossing back over the panel re-arms interactivity BEFORE a
  // click can happen. The default (main-process side) is interactive — the
  // panel and its drag regions are never gated. PAD inflates the panel rect
  // slightly so pointer jitter at the boundary cannot thrash the flag, and is
  // deliberately SMALLER than the panel gutter so the gutter itself stays
  // click-through — see OVERLAY_HOVER_GATE_PAD.
  useEffect(() => {
    let interactive = true;
    // Handshake reset: this effect only sends on boundary CROSSINGS, so the
    // renderer's local flag and the main process's cached flag must start
    // aligned. After a renderer reload (crash recovery) main may have a
    // latched non-interactive state from the previous renderer — without this
    // unconditional resync, an expanded panel (margin 0 → "inside" always
    // true → no crossing ever) would stay click-through forever.
    window.electronAPI?.setOverlayHoverInteractive?.(true).catch(() => {});
    // See OVERLAY_HOVER_GATE_PAD: must stay below OVERLAY_PANEL_INSET so the
    // panel's transparent gutter passes clicks through to whatever is beneath
    // instead of silently eating them.
    const PAD = OVERLAY_HOVER_GATE_PAD;
    // When this page last saw the mouse move (0 = never). Reported with a
    // probe-driven reopen so a log can tell a resting pointer from a dead feed.
    let lastMoveAt = 0;
    const onMouseMove = (e: MouseEvent) => {
      lastMoveAt = performance.now();
      // A resize drag renders inside a window grown to its envelope, where
      // this margin math is wrong and a false "outside" would flip the window
      // click-through under a captured pointer. The drag forces interactive at
      // grab and owns the window until release.
      if (isResizingRef.current) return;
      // The live rect: it follows the width spring, the release glide (the
      // panel sliding home inside the still-oversized envelope) and a pinned
      // height alike. Reading it forces layout only when layout is already
      // dirty, and mousemove is delivered at most once per frame.
      const inside = pointerOverPanel(
        { x: e.clientX, y: e.clientY },
        contentRef.current?.getBoundingClientRect() ?? null,
        PAD,
      );
      if (inside === interactive) return;
      interactive = inside;
      window.electronAPI?.setOverlayHoverInteractive?.(inside).catch(() => {});
    };
    window.addEventListener('mousemove', onMouseMove);
    // Main resets its side to interactive whenever the overlay is shown. This
    // flag only reports CHANGES, so it has to be reset with it: left at
    // "margin" from before the hide, a pointer still over a margin reports
    // nothing and the margin swallows clicks.
    const unsubscribeReset = window.electronAPI?.onOverlayHoverReset?.(() => {
      interactive = true;
    });
    // Second way in. A mouse MOVE is what reopens the gate, and there is not
    // always one: the panel can come under a resting pointer (it widens, an
    // answer grows it downward, the overlay is repositioned), and the click
    // that follows then falls through to the app behind. On Windows the moves
    // themselves come from a low-level hook the system can drop. Main
    // therefore says where the pointer is while the gate is shut; if that is
    // over the panel and no mouse move has reopened the gate a few frames
    // later, reopen it from here. A probe only ever opens the gate.
    let probeTimer = 0;
    const unsubscribeProbe = window.electronAPI?.onOverlayHoverProbe?.((point) => {
      if (isResizingRef.current) return;
      const inside = pointerOverPanel(point, contentRef.current?.getBoundingClientRect() ?? null, PAD);
      if (!inside) return;
      if (interactive) {
        // This page already believes the gate is open, yet main is asking:
        // say so again (a no-op for main unless the two had drifted apart).
        window.electronAPI?.setOverlayHoverInteractive?.(true).catch(() => {});
        return;
      }
      if (probeTimer) return;
      // The grace keeps the ordinary case quiet: a real mouse move for the
      // same pointer position is delivered with the next frame.
      probeTimer = window.setTimeout(() => {
        probeTimer = 0;
        if (interactive || isResizingRef.current) return;
        interactive = true;
        const idleMs = lastMoveAt ? performance.now() - lastMoveAt : undefined;
        window.electronAPI?.setOverlayHoverInteractive?.(true, 'probe', idleMs).catch(() => {});
      }, OVERLAY_HOVER_PROBE_GRACE_MS);
    });
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      unsubscribeReset?.();
      unsubscribeProbe?.();
      window.clearTimeout(probeTimer);
    };
  }, []);

  // Derive the resize-button icon state from the live shell width. Subscribing
  // to the motion value (rather than tracking each startTransition caller)
  // means the icon is correct for manual toggles AND automatic code-expansion
  // with one source of truth. setState only fires when the boolean actually
  // flips, so this is ≤1 render per transition despite per-frame width updates.
  useEffect(() => {
    const midpoint = (SHELL_WIDTH_COLLAPSED + SHELL_WIDTH_EXPANDED) / 2;
    const sync = (w: number) => setIsShellWide((prev) => (prev === w >= midpoint ? prev : w >= midpoint));
    sync(shellWidth.get());
    const unsubscribe = shellWidth.on('change', sync);
    return () => unsubscribe();
  }, [shellWidth, SHELL_WIDTH_COLLAPSED, SHELL_WIDTH_EXPANDED]);

  // Scan [data-code-msg] elements and check if any intersect the scroll container
  // viewport. Called on every scroll event and after every messages update.
  // Uses a stability gate: the visibility must hold its new state for
  // STABILITY_MS before a transition fires. This filters out the rapid
  // visible↔invisible flicker that occurs when a code block crosses the
  // viewport edge during a fast scroll, batching it into a single committed
  // direction. (The width spring retargets smoothly if a transition does fire
  // mid-flight, so the gate is no longer the only thing standing between fast
  // scroll and stutter — but it still avoids redundant animate() churn.)
  const STABILITY_MS = 120;
  const checkCodeVisibility = useCallback(() => {
    // While the user has manually pinned a width, auto-resize is fully
    // suspended — the scanner must not contradict the manual choice. Cleared on
    // session reset and on the first token of the next stream (see queueToken).
    if (manualWidthOverrideRef.current !== null) return;

    const container = scrollContainerRef.current;

    // Scroll container unmounted (session reset / messages cleared) — force
    // contraction so the shell returns to its collapsed width. Skip while the
    // answer panel is pinned: transient unmounts during STT/layout churn must
    // not collapse the shell and flash the answer block.
    if (!container) {
      if (answerPanelPinnedRef.current) return;
      if (stableVisibilityTimerRef.current) {
        clearTimeout(stableVisibilityTimerRef.current);
        stableVisibilityTimerRef.current = null;
      }
      pendingVisibilityRef.current = null;
      if (codeExpandedRef.current) startTransition(SHELL_WIDTH_COLLAPSED);
      return;
    }

    const codeEls = container.querySelectorAll('[data-code-msg]');
    let visible = false;
    if (codeEls.length > 0) {
      // The real code row now exists, so visibility scanning can take ownership
      // again. This restores scroll-away contraction after the pre-DOM eager
      // expansion gap has passed.
      eagerCodeExpansionHoldRef.current = false;
      const cRect = container.getBoundingClientRect();
      for (const el of codeEls) {
        const r = el.getBoundingClientRect();
        if (r.bottom > cRect.top && r.top < cRect.bottom) {
          visible = true;
          break;
        }
      }
    }

    if (
      shouldHoldEagerCodeExpansion({
        hasCodeElements: codeEls.length > 0,
        hasVisibleCodeElement: visible,
        eagerExpansionHold: eagerCodeExpansionHoldRef.current,
      })
    ) {
      visible = true;
    }

    // Already in the correct state — clear any pending change so a
    // mid-flight tween isn't interrupted by a stale timer firing.
    if (visible === codeExpandedRef.current) {
      pendingVisibilityRef.current = null;
      if (stableVisibilityTimerRef.current) {
        clearTimeout(stableVisibilityTimerRef.current);
        stableVisibilityTimerRef.current = null;
      }
      return;
    }

    // State change detected. If we're already waiting on the SAME pending
    // change, let the timer continue ticking — don't reset it on every
    // scroll frame, or fast scroll would never let the timer fire.
    if (pendingVisibilityRef.current === visible) return;

    pendingVisibilityRef.current = visible;
    if (stableVisibilityTimerRef.current) clearTimeout(stableVisibilityTimerRef.current);
    stableVisibilityTimerRef.current = setTimeout(() => {
      stableVisibilityTimerRef.current = null;
      const target = pendingVisibilityRef.current;
      pendingVisibilityRef.current = null;
      if (target !== null && target !== codeExpandedRef.current && !(target === false && holdOverlaySizeRef.current)) {
        startTransition(target ? SHELL_WIDTH_EXPANDED : SHELL_WIDTH_COLLAPSED);
      }
    }, STABILITY_MS);
  }, [startTransition, SHELL_WIDTH_COLLAPSED, SHELL_WIDTH_EXPANDED]);

  // Re-check after every messages update (catches mid-stream code fences).
  useEffect(() => {
    const raf = requestAnimationFrame(() => checkCodeVisibility());
    return () => cancelAnimationFrame(raf);
  }, [messages, checkCodeVisibility]);

  // Interrupt-aware auto-scroll direction check. Piggybacks on the existing
  // rAF-coalesced scroll listener below (used today for checkCodeVisibility)
  // rather than adding a second `scroll` listener / rAF loop.
  //
  // Order matters, but NOT the way an earlier version of this comment
  // claimed. The arm check (delta < 0) now runs FIRST, unconditionally on
  // direction — a distance-gated re-arm-first ordering silently swallowed
  // any real upward scroll that hadn't yet traveled past the re-arm
  // tolerance, which is every scrollbar-thumb-drag under ~28px and, during
  // active auto-follow (where the view sits within a few px of bottom by
  // design), effectively the first several frames of ANY upward gesture on
  // this path — a real bug, not a hypothetical: it made scrollbar-drag
  // interrupts nearly impossible to trigger, and is one of the few
  // interrupt channels left when OS-level click-through (stealth mode) is
  // active and native `wheel` events never reach this window at all (see
  // WindowHelper.syncOverlayInteractionPolicy — no per-element hover
  // exception exists for the chat scroll container).
  //
  // This does NOT reopen the native-clamp false-positive the old ordering
  // was defending against (a content-height SHRINK — e.g. finalize
  // replacing streamed text, or a code block collapsing — can make the
  // browser clamp scrollTop down on its own, which also reads as delta<0).
  // Two things jointly rule that out:
  //   1. `!isAutoScrollSuppressed()` already gates the arm branch. A shrink
  //      that happens while ALREADY suppressed is a no-op here regardless of
  //      ordering — suppression can't be armed twice.
  //   2. A shrink while NOT yet suppressed always originates from a
  //      `messages` state change (finalize/edit) or a layout change our own
  //      effects observe synchronously in the same commit — the streaming
  //      effect (when not suppressed) and pinScrollBottomIfNeeded (when
  //      wasAtBottomRef is true) both re-pin scrollTop AND resync
  //      lastScrollTopRef in that same synchronous pass, strictly before the
  //      browser's own resulting `scroll` event can fire asynchronously and
  //      reach this handler. By the time this handler runs, lastScrollTopRef
  //      already reflects the corrected position, so the native clamp's own
  //      delta reads as ~0, not negative.
  //   3. Not every shrink comes from a commit we observe: a diagram swapping
  //      its source for the drawing, or an earlier answer re-rendering while
  //      a newer one streams below it, shrinks the content on its own. That
  //      clamp lands scrollTop exactly on the new bottom, which a real
  //      scroll-up never does, so decideScrollInterrupt ignores an upward
  //      move that ends on the bottom (live repro 2026-12-13).
  // The arm/re-arm decision itself is a pure function (decideScrollInterrupt,
  // src/lib/scrollInterruptDecision.mjs, table-tested) — this handler stays
  // responsible only for gathering its inputs from the DOM/refs and applying
  // the resulting side effects. That split exists because this exact
  // branching was wrong three separate times across three separate commits
  // (dead-zone ordering, then a wheel-nudge self-disarm), each caught only by
  // live manual repro — see the pure function's own comments and its test
  // file for the two regressions this now guards against.
  const handleScrollInterrupt = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - (container.scrollTop + container.clientHeight);
    const previousScrollTop = lastScrollTopRef.current;
    const delta = container.scrollTop - previousScrollTop;
    lastScrollTopRef.current = container.scrollTop;
    const transitionInFlight = Date.now() < heightReportSuppressedUntilRef.current;
    const viewportResized = noteViewportResize(container);
    const alreadySuppressed = isAutoScrollSuppressed();

    const decision = decideScrollInterrupt({
      delta,
      distanceFromBottom,
      alreadySuppressed,
      transitionInFlight,
      viewportResized,
    });

    // Held at an answer's start (#854). Our own writes resync
    // lastScrollTopRef before this event arrives, so a rise is the reader.
    if (!alreadySuppressed && isAnswerStartHoldBinding(container)) {
      if (decision === 're-arm') {
        // Down to the newest text by hand: follow the bottom from here on.
        releaseAnswerStartHold();
        resumeAutoScroll();
        return;
      }
      if (detectExternalDownwardScroll({ scrollTop: container.scrollTop, lastScrollTop: previousScrollTop, viewportResized })) {
        detachFromAnswerStart();
        return;
      }
    }

    if (decision === 'arm') {
      // User-initiated upward scroll (our own auto-scroll writes only ever
      // increase/hold scrollTop, see the streaming effect + pinScrollBottomIfNeeded).
      // The pill only appears when there is a live stream being withheld;
      // scrolling up in a finished, static conversation surfaces none until
      // content actually arrives.
      armAutoScrollInterrupt();
      return;
    }

    if (decision === 're-arm') {
      // Lets a user who scrolled up, read, then scrolled back down
      // themselves resume live-following without waiting for the next
      // message.
      resumeAutoScroll();
    }
  }, [armAutoScrollInterrupt, resumeAutoScroll, isAutoScrollSuppressed, noteViewportResize, isAnswerStartHoldBinding, releaseAnswerStartHold, detachFromAnswerStart]);

  // A wheel gesture on the chat, from any element that feeds it — the
  // container's own listener and the edge strip that forwards to it. Raw input,
  // read in the tick it fires, so it cannot lose to a scrollTop write. Upward
  // detaches; a downward tick that lands within reach of the bottom hands
  // control back (a native clamp from a growing panel can look identical to
  // that by geometry alone, so only a real wheel-down may clear it).
  const handleWheelIntent = useCallback(
    (deltaY: number, deltaX = 0) => {
      const container = scrollContainerRef.current;
      if (!container) return;
      if (deltaY < 0) {
        if (
          shouldArmFromWheel({
            deltaX,
            deltaY,
            scrollTop: container.scrollTop,
            scrollHeight: container.scrollHeight,
            clientHeight: container.clientHeight,
          })
        ) {
          armAutoScrollInterrupt();
        }
        return;
      }
      if (deltaY > 0) {
        const distanceFromBottom =
          container.scrollHeight - (container.scrollTop + container.clientHeight);
        // Held at an answer's start (#854): a wheel down is the reader taking
        // over. Near the bottom, follow the bottom; elsewhere, stay put.
        if (!isAutoScrollSuppressed() && isAnswerStartHoldBinding(container)) {
          if (distanceFromBottom <= 28) {
            releaseAnswerStartHold();
            resumeAutoScroll();
          } else {
            detachFromAnswerStart();
          }
          return;
        }
        if (distanceFromBottom <= 28) resumeAutoScroll();
      }
    },
    [armAutoScrollInterrupt, resumeAutoScroll, isAutoScrollSuppressed, isAnswerStartHoldBinding, releaseAnswerStartHold, detachFromAnswerStart],
  );

  // "Jump to latest" pill click handler — the ONE place `behavior: 'smooth'`
  // is used for this scroll container. The per-frame streaming chase (step 4)
  // stays a direct scrollTop write; smooth-scrolling every frame would
  // restart the animation each time and never reach bottom. Under Reduce
  // Motion (macOS) / animations off (Windows) it jumps instead, as Apple asks.
  const handleJumpToLatest = useCallback(() => {
    // Also the way out of a held answer's start (#854): follow the bottom.
    releaseAnswerStartHold();
    resumeAutoScroll();
    const c = scrollContainerRef.current;
    if (c) c.scrollTo({ top: c.scrollHeight, behavior: prefersReducedMotionRef.current ? 'auto' : 'smooth' });
  }, [resumeAutoScroll, releaseAnswerStartHold]);

  // "Show me the newest thing": the user just sent something, or otherwise
  // asked to be at the bottom. Replaces six bare messagesEndRef.scrollIntoView
  // calls that bypassed the interrupt state machine altogether — they left
  // suppression and the pill armed, animated smooth against the direct
  // scrollTop writes, and could scroll ancestors of a click-through overlay.
  // Hands control back synchronously (so the messages effect for the row that
  // was just appended already follows), then settles once layout has caught up.
  const scrollToLatest = useCallback(() => {
    // The newest thing replaces any held answer start (#854). The late settle
    // goes through followTargetFor, so an answer that starts within those
    // 50 ms and is held keeps its start in view.
    releaseAnswerStartHold();
    resumeAutoScroll();
    const settle = () => {
      const c = scrollContainerRef.current;
      if (!c || isAutoScrollSuppressedFor(autoScrollSuppressedForMsgIdRef.current)) return;
      c.scrollTop = followTargetFor(c);
      lastScrollTopRef.current = c.scrollTop;
    };
    settle();
    setTimeout(settle, 50);
  }, [resumeAutoScroll, releaseAnswerStartHold, followTargetFor]);

  // (Re)attach the scroll listener whenever the scroll container mounts.
  // The OUTER shell (the always-mounted `data-shell-root` motion.div) now
  // stays in the DOM across Cmd+B so scrollTop survives, but the scroll
  // container ITSELF is still gated by `showAnswerPanel` (the
  // `{showAnswerPanel && <motion.div ref={scrollContainerRef}>}` block): it
  // unmounts when the chat is empty (no messages, not recording/processing,
  // panel not pinned) and remounts when content appears. So we re-run this
  // effect when that gate flips —
  // without it the listener would bind once to a null/stale node and never
  // re-attach, silently killing scroll-driven code-width auto-resize. We
  // inline the gate boolean here (rather than referencing the `showAnswerPanel`
  // const, which is declared far below this effect) to avoid a temporal-dead-
  // zone reference. `messages` itself is not a dep: the gate already flips on
  // the first message and stays true while content exists, so the container
  // element is stable across message updates within a session.
  //
  // The visibility check does layout reads (querySelectorAll +
  // getBoundingClientRect on every code element). Running it synchronously
  // on every scroll event forces a layout flush mid-scroll-frame, which
  // shows up as text jitter during fast scrolls. rAF-coalescing it ensures
  // at most one check per frame and lets the read happen at the natural
  // post-scroll layout point in the frame lifecycle.
  const scrollContainerMounted =
    messages.length > 0 || isManualRecording || isProcessing || answerPanelPinned;
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    // Reseed from the real DOM on every (re)mount — this effect reruns
    // whenever scrollContainerMounted flips (container unmounts on an empty
    // chat, remounts on the next message), and a stale value left over from
    // a prior mount could otherwise read as a spurious delta on the first
    // handleScrollInterrupt call after remount.
    lastScrollTopRef.current = container.scrollTop;
    // Anchoring follows the follow state (see resumeAutoScroll).
    container.style.overflowAnchor = isAutoScrollSuppressed() ? '' : 'none';
    let rafId: number | null = null;
    const onScroll = () => {
      // Record a clamp now, in the event, before anything paints more text:
      // the content got shorter, the browser pulled scrollTop down to the new
      // bottom, and every later check (the stream follow, the messages
      // effect, the rAF below) compares against lastScrollTopRef. Left stale,
      // the next line of text lifts the bottom back above the clamped spot
      // and that reads as the user scrolling up, so the overlay stopped
      // following the newest answer. Upward moves only, so a scroll back down
      // still reaches the rAF as a positive delta and resumes the follow.
      if (
        !isAutoScrollSuppressed() &&
        isClampToBottom({
          scrollTop: container.scrollTop,
          lastScrollTop: lastScrollTopRef.current,
          scrollHeight: container.scrollHeight,
          clientHeight: container.clientHeight,
        })
      ) {
        lastScrollTopRef.current = container.scrollTop;
      }
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        checkCodeVisibility();
        handleScrollInterrupt();
      });
    };
    // Direct, SYNCHRONOUS wheel listener — the authoritative "user is
    // scrolling up" signal, deliberately not routed through the rAF-coalesced
    // scroll handler above. A token flush during active streaming calls
    // setMessages on ~every frame; the streaming effect's scrollTop write and
    // its lastScrollTopRef update both happen synchronously, in the same pass,
    // ahead of the queued native `scroll` event for the user's wheel tick. By
    // the time handleScrollInterrupt's rAF runs, container.scrollTop has
    // already been snapped back to bottom AND lastScrollTopRef already
    // reflects that same bottom value — delta reads as 0 and the interrupt is
    // invisible. Reading deltaY straight off the wheel event sidesteps that
    // race entirely: it's raw input, read and acted on in the same tick the
    // gesture fires, before anything else this frame gets a chance to
    // overwrite scrollTop. No distance/threshold gating here on purpose — any
    // upward wheel motion counts. handleScrollInterrupt's own delta<0 check
    // remains a secondary signal for input that doesn't fire wheel events
    // (e.g. dragging the scrollbar thumb directly).
    const onWheel = (e: WheelEvent) => handleWheelIntent(e.deltaY, e.deltaX);
    container.addEventListener('scroll', onScroll, { passive: true });
    container.addEventListener('wheel', onWheel, { passive: true });
    // Same clamp record as onScroll, but at layout time: a row getting
    // shorter fires this in the very frame the browser clamped, while the
    // scroll event only arrives in the next one. Diagram answers render
    // through React commits that can add content in a task between the two,
    // and by then the clamped spot already looks like a scroll-up (the
    // messages effect stopped following without this). Rows are the
    // container's direct children; new ones are observed as they mount.
    const rowObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (
        !isAutoScrollSuppressed() &&
        isClampToBottom({
          scrollTop: container.scrollTop,
          lastScrollTop: lastScrollTopRef.current,
          scrollHeight: container.scrollHeight,
          clientHeight: container.clientHeight,
        })
      ) {
        lastScrollTopRef.current = container.scrollTop;
      }
    });
    const rowWatcher = rowObserver && typeof MutationObserver !== 'undefined'
      ? new MutationObserver((records) => {
          for (const record of records) {
            record.addedNodes.forEach((node) => { if (node instanceof Element) rowObserver.observe(node); });
            record.removedNodes.forEach((node) => { if (node instanceof Element) rowObserver.unobserve(node); });
          }
        })
      : null;
    if (rowObserver) {
      for (const row of Array.from(container.children)) rowObserver.observe(row);
      rowWatcher?.observe(container, { childList: true });
    }
    return () => {
      rowWatcher?.disconnect();
      rowObserver?.disconnect();
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('wheel', onWheel);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [
    scrollContainerMounted,
    checkCodeVisibility,
    handleScrollInterrupt,
    handleWheelIntent,
    isAutoScrollSuppressed,
  ]);

  // Cancel all in-flight async work on unmount.
  useEffect(() => {
    return () => {
      animationControlsRef.current?.stop();
      animationControlsRef.current = null;
      heightReportSuppressedUntilRef.current = 0;
      if (rafDimUpdateRef.current) {
        cancelAnimationFrame(rafDimUpdateRef.current);
        rafDimUpdateRef.current = null;
      }
      streamingHeightCommittedRef.current = -1;
      streamingHeightStreamIdRef.current = null;
      if (stableVisibilityTimerRef.current) {
        clearTimeout(stableVisibilityTimerRef.current);
        stableVisibilityTimerRef.current = null;
      }
      pendingVisibilityRef.current = null;
      eagerCodeExpansionHoldRef.current = false;
      // PERF: cancel any pending token-flush RAF so we don't try to
      // setState on an unmounted component.
      if (tokenBufRef.current.raf !== null) {
        cancelAnimationFrame(tokenBufRef.current.raf);
        tokenBufRef.current.raf = null;
        tokenBufRef.current.text = '';
      }
      // Also reset imperative streaming refs on unmount so stale DOM
      // node refs don't fire after the component is gone.
      streamingNodeRef.current = null;
      streamingTextRef.current = '';
      streamingMsgIdRef.current = null;
      streamingIntentRef.current = null;
      streamingRenderModeRef.current = 'imperative';
      // Pre-existing gap closed while adding the reveal ticker: this unmount
      // cleanup canceled streamingCodeRafRef but never streamingRafRef, so a
      // pending markdown-render RAF (and now the reveal ticker that reuses
      // this same handle) could still fire once after unmount, harmlessly
      // no-op-ing on a detached node — but there's no reason to leave a
      // dangling rAF around.
      if (streamingRafRef.current !== null) {
        cancelAnimationFrame(streamingRafRef.current);
        streamingRafRef.current = null;
      }
      revealTickerMsgIdRef.current = null;
      revealPacerRef.current = createPacerState();
      revealLastTsRef.current = null;
      pendingFinalizeRef.current = null;
      if (pendingFinalizeTimeoutRef.current !== null) {
        clearTimeout(pendingFinalizeTimeoutRef.current);
        pendingFinalizeTimeoutRef.current = null;
      }
      if (streamingCodeRafRef.current !== null) {
        cancelAnimationFrame(streamingCodeRafRef.current);
        streamingCodeRafRef.current = null;
      }
      if (rollingPartialDebounceRef.current !== null) {
        clearTimeout(rollingPartialDebounceRef.current);
        rollingPartialDebounceRef.current = null;
      }
      pendingRollingPartialRef.current = null;
    };
  }, []);
  // ────────────────────────────────────────────────────────────────────────

  // (No conversation-context state: every sender derives it fresh with
  // buildConversationContextFromMessages(messages). A state copy refreshed by
  // an effect on [messages] was never read, and while a deferred row update
  // was pending it re-rendered on every commit: "Maximum update depth
  // exceeded" and a lost answer row (2026-12-12).)

  // Listen for settings window visibility changes
  useEffect(() => {
    if (!window.electronAPI?.onSettingsVisibilityChange) return;
    const unsubscribe = window.electronAPI.onSettingsVisibilityChange((isVisible) => {
      setIsSettingsOpen(isVisible);
    });
    return () => unsubscribe();
  }, []);

  // Sync Window Visibility with Expanded State
  useEffect(() => {
    // First run is the mount-time isExpanded=true. main.startMeeting() has
    // already shown the overlay via switchToOverlay(); calling showWindow()
    // here would re-enter switchToOverlay() (a second setBounds + focus()),
    // producing the startup focus flash. Skip it exactly once.
    if (!isExpandedEffectInitializedRef.current) {
      isExpandedEffectInitializedRef.current = true;
      return;
    }

    if (isExpanded) {
      const withoutFocus = !takeFocusOnShowRef.current;
      takeFocusOnShowRef.current = false;
      window.electronAPI.showWindow(withoutFocus);
      // Force a re-measure after re-expand. While hidden, reportShellSize is
      // suppressed (see its !isExpandedRef guard) AND the ResizeObserver does
      // not fire on opacity/scale/y transforms (they don't change offsetHeight)
      // — so if the answer streamed more rows during the hide, the OS window
      // would otherwise reveal at its stale, too-short pre-hide height and clip
      // the bottom chrome (model selector / input / send). isExpandedRef is
      // already true here (the L1706 mirror effect runs before this one), so
      // both calls take effect. rAF lets the show + any layout settle first.
      requestAnimationFrame(() => {
        measureVerticalCap();
        reportShellSize();
      });
    } else {
      // Snapshot scroll intent at the moment of hide so the re-expand effect
      // can decide whether to auto-jump to bottom. We capture BOTH whether
      // the user was pinned to the bottom and the current content height; the
      // re-expand only jumps when they were at bottom AND content grew while
      // hidden. Reading here (before the OS window hides) gives correct
      // layout values; the scroll container's DOM node persists across the
      // hide so these stay meaningful.
      const c = scrollContainerRef.current;
      if (c) {
        // A user who detached from the bottom is not "at the bottom" for this
        // purpose even if they happen to be within a few px of it.
        wasAtBottomBeforeHideRef.current =
          c.scrollHeight - (c.scrollTop + c.clientHeight) <= 8 && !isAutoScrollSuppressed();
        scrollHeightBeforeHideRef.current = c.scrollHeight;
      } else {
        wasAtBottomBeforeHideRef.current = false;
        scrollHeightBeforeHideRef.current = 0;
      }
      // Delay is no longer required for an exit animation (the shell is
      // always-mounted and only opacity-fades — the OS window hides mid-fade
      // and that's fine). 400ms is kept as a small grace period so any
      // user-initiated focus shifts in the same tick settle before the OS
      // window goes offscreen, avoiding a one-frame click-through glitch
      // on fast Cmd+B taps. The timer MUST be cancelled if we re-expand (or
      // unmount) within the grace period — a stale timer firing after a fast
      // collapse→re-expand hides BOTH windows out from under the user.
      const hideTimer = setTimeout(() => window.electronAPI.hideWindow(), 400);
      return () => clearTimeout(hideTimer);
    }
  }, [isExpanded, isAutoScrollSuppressed]);

  // On Cmd+B re-expand: jump the chat to the bottom ONLY when the user was
  // already pinned to the bottom before hiding AND new content streamed in
  // while hidden (scrollHeight grew vs the pre-hide snapshot). If the user
  // had deliberately scrolled up, we leave scrollTop exactly where they left
  // it — that is the scroll-persistence this whole change delivers. Using a
  // bare "not at bottom" test here would WRONGLY yank a scrolled-up user to
  // the bottom on every Cmd+B. The first run (mount time, no prior hide) is
  // skipped via this effect's OWN init ref, not the [isExpanded] effect's,
  // which runs first and would leave that guard always-true.
  useEffect(() => {
    if (!isExpanded) return;
    if (!autoScrollAfterReexpandInitRef.current) {
      autoScrollAfterReexpandInitRef.current = true;
      return;
    }
    if (!wasAtBottomBeforeHideRef.current) return;
    const c = scrollContainerRef.current;
    if (!c) return;
    const grewWhileHidden = c.scrollHeight > scrollHeightBeforeHideRef.current + 1;
    if (!grewWhileHidden) return;
    const rafId = requestAnimationFrame(() => {
      // Re-read the node and re-check intent a frame later: the container can
      // have remounted while hidden, and the user can have detached since.
      const live = scrollContainerRef.current;
      if (!live || isAutoScrollSuppressed()) return;
      live.scrollTop = followTargetFor(live);
      lastScrollTopRef.current = live.scrollTop;
    });
    return () => cancelAnimationFrame(rafId);
  }, [isExpanded, isAutoScrollSuppressed, followTargetFor]);

  // Keyboard shortcut to toggle expanded state (via Main Process)
  useEffect(() => {
    if (!window.electronAPI?.onToggleExpand) return;
    const unsubscribe = window.electronAPI.onToggleExpand(toggleExpanded);
    return () => unsubscribe();
  }, [toggleExpanded]);

  // Ensure overlay is expanded when requested by main process (e.g. after switching to overlay mode).
  useEffect(() => {
    if (!window.electronAPI?.onEnsureExpanded) return;
    const unsubscribe = window.electronAPI.onEnsureExpanded(() => setIsExpanded(true));
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    // Main sends this only with the server's reason ('hours_used' |
    // 'window_closed'); a reasonless one is not a pack and is ignored.
    const offEnded = window.electronAPI?.onPackEnded?.(({ reason }) => { if (reason) setPackEndedReason(reason); });
    const offAutoAnswerAccess = window.electronAPI?.onAutoAnswerAccessRequired?.(() => setAutoAnswerAccessNotice(true));
    const offReset = window.electronAPI?.onSessionReset?.(() => { setPackEndedReason(null); setAutoAnswerAccessNotice(false); });
    // Hours added mid-meeting (a top-up adds them to the same key) bring Pro
    // back; the notice goes with it rather than staying until the next meeting.
    const offLicence = window.electronAPI?.onLicenseStatusChanged?.(({ isPremium }) => { if (isPremium) { setPackEndedReason(null); setAutoAnswerAccessNotice(false); setProStandDown(null); } });
    // The clock saw the hours come back (also when a lifetime licence kept Pro
    // on, so no licence change arrives).
    const offRenewed = window.electronAPI?.onPackRenewed?.(() => setPackEndedReason(null));
    const offStandDown = window.electronAPI?.onProStandDownNotice?.((notice) => setProStandDown(notice));
    const offKeyRefused = window.electronAPI?.onOwnKeyRefused?.((info) => setOwnKeyRefused(info));
    return () => { offEnded?.(); offAutoAnswerAccess?.(); offReset?.(); offLicence?.(); offRenewed?.(); offStandDown?.(); offKeyRefused?.(); };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = window.electronAPI?.onMirrorNotice?.((kind) => {
      setMirrorNotice(kind);
      if (timer) clearTimeout(timer);
      // It describes a moment that has passed: gone after 20 s, like the
      // page-capture notice.
      timer = setTimeout(() => setMirrorNotice(null), 20_000);
    });
    return () => { off?.(); if (timer) clearTimeout(timer); };
  }, []);

  // Session Reset Listener - Clears UI when a NEW meeting starts
  // Set below, where the parked streams live (see parkActiveStream).
  const clearParkedStreamsRef = useRef<() => void>(() => {});
  // Set below with the parked streams (endAllBoundChats).
  const endAllBoundChatsRef = useRef<() => void>(() => {});
  // Every listener of this page is there once its first effects have run: the main process may speak.
  useEffect(() => { window.electronAPI?.notifyOverlayListens?.(); }, []);
  useEffect(() => {
    if (!window.electronAPI?.onSessionReset) return;
    const unsubscribe = window.electronAPI.onSessionReset((payload) => {
      console.log('[NativelyInterface] Resetting session state...');
      // Every answer of the last meeting ends, as on Stop (a stable callback
      // declared below, reached as in the mode-change listener above). A Direct
      // Assist answer left running blocked every other answer of the next
      // meeting, and any left in the slot swallowed its first live answer
      // (2026-12-24).
      cancelActiveChatStream();
      directAssistHistoryRef.current = [];
      // A hold left over from the last meeting must not carry into this one.
      releaseAnswerStartHold();
      resumeAutoScroll();
      setMessages([]);
      // A parked answer of the last meeting must not catch the new meeting's
      // first answer of its intent (its row is gone with the messages).
      clearParkedStreamsRef.current();
      eagerCodeExpansionHoldRef.current = false;
      answerPanelPinnedRef.current = false;
      setAnswerPanelPinned(false);

      // ─── COLLAPSE THE CODE-WIDTH EXPANSION SYNCHRONOUSLY ───────────────────
      // The overlay window/renderer is reused across meetings (never
      // destroyed), so the PREVIOUS meeting's expanded coding/answer view —
      // its wide shell width and the deferred visibility machinery — survives
      // into the next meeting. Clearing `messages` above is not enough: the
      // shell only contracts later via checkCodeVisibility (rAF → 120ms
      // stability gate → 0.7s spring), so on restart the user briefly sees the
      // old meeting at its expanded width before it "refreshes" a second or
      // two later. Snap everything back to the collapsed baseline NOW so the
      // first paint of the new meeting is already clean.
      //
      // We touch the code-width state (shellWidth / codeExpandedRef), NOT
      // isExpanded — isExpanded is the vertical content-shown flag whose
      // mounted default (true) is already correct for a fresh meeting, and
      // setIsExpanded(false) would trigger hideWindow() (see the [isExpanded]
      // effect), wrongly hiding a just-started meeting.
      if (animationControlsRef.current) {
        animationControlsRef.current.stop();
        animationControlsRef.current = null;
      }
      codeExpandedRef.current = false;
      // Clear any manual width pin so the new meeting's auto-resize takes over.
      // Forgetting this would silently disable code-expansion for the entire
      // next meeting if the user had manually collapsed in the previous one.
      manualWidthOverrideRef.current = null;
      // The manual SIZE is per meeting too: a height or width the user dragged
      // in the previous meeting must not carry over. Back to the default state
      // — 154 tall at rest, 732 wide — so the new meeting looks like a fresh
      // launch. Clearing the width state re-reports the default window width
      // through the sizing effect; the height follows the cleared messages via
      // the ResizeObserver.
      customOverlayHeightRef.current = null;
      heightPinIsCeilingRef.current = false;
      heightPinStreamIdRef.current = null;
      setHeightPinned(false);
      setCustomWindowWidth(null);
      setAppliedWindowWidth(null);
      if (stableVisibilityTimerRef.current) {
        clearTimeout(stableVisibilityTimerRef.current);
        stableVisibilityTimerRef.current = null;
      }
      pendingVisibilityRef.current = null;
      // Release any height-report suppression from an in-flight tween.
      heightReportSuppressedUntilRef.current = 0;
      // Imperative .set() (not animate) — no transient frame. The OS window
      // stays fixed at OVERLAY_WINDOW_WIDTH, so snapping the shell width back
      // to collapsed is a renderer-only width reset (content reflows once for
      // the fresh meeting) with no native resize and no sideways motion. The
      // toggle aux window follows via the shellWidth 'change' anchor stream.
      // The DEFAULT collapsed width, not this render's SHELL_WIDTH_COLLAPSED,
      // which would still reflect a width pinned in the previous meeting —
      // widened for the quick-action row, so a new meeting in a long language
      // does not open wrapped.
      shellWidth.set(defaultCollapsedForRowRef.current);
      setInputValue('');
      setAttachedContext([]);
      // Like the screenshots: a page captured in the last meeting went with
      // the first answer of this one (2026-12-24).
      consumeDirectPageContext();
      setManualTranscript('');
      setVoiceInput('');
      // The refs are the dictation source of truth (the final-transcript
      // merge reads voiceInputRef, not React state); a meeting ended mid-
      // recording must not prepend its words to the next meeting's question.
      manualTranscriptRef.current = '';
      voiceInputRef.current = '';
      isRecordingRef.current = false;
      answerStopInFlightRef.current = false;
      setIsManualRecording(false);
      setIsProcessing(false);
      if (rollingPartialDebounceRef.current !== null) {
        clearTimeout(rollingPartialDebounceRef.current);
        rollingPartialDebounceRef.current = null;
      }
      pendingRollingPartialRef.current = null;
      rollingCommittedRef.current = '';
      setRollingTranscript('');
      setIsInterviewerSpeaking(false);
      interviewerSpeakingRef.current = false;
      // Reset STT status to 'awaiting-audio' on session reset. The previous
      // session's 'connected' state must not carry over into a new meeting
      // before we've verified live audio is flowing on the new pipeline.
      setSttUserStatus('awaiting-audio');
      setSttInterviewerStatus('awaiting-audio');
      setSttUserError('');
      setSttInterviewerError('');
      // Closed banners and once-per-meeting notices are per meeting (2026-11-09),
      // and so is the "retried without the browser border" note: it described
      // a screenshot of the meeting that just ended.
      setSttBehind(false);
      setSttBannerDismissed([]);
      setRefusalRetryNotice(null);
      // Optionally reset connection status if needed, but connection persists

      // A resumed meeting (2026-11-03): its earlier answers come back, so the
      // chat carries on where it stopped; typed turns are Direct history too.
      const earlier = resumedChatMessages(payload?.resumedChat);
      if (earlier.length > 0) {
        setMessages(earlier as Message[]);
        directAssistHistoryRef.current = resumedDirectHistory(payload?.resumedChat);
      }

      // Track new conversation/session if applicable?
      // Actually 'app_opened' is global, 'assistant_started' is overlay.
      // Maybe 'conversation_started' event?
      analytics.trackConversationStarted();
    });
    return () => unsubscribe();
  }, []);

  // Taken off the tray by the user: its file goes too. Code hint and Brainstorm
  // read the screenshot queue when nothing is attached, and sent it anyway.
  const discardShots = (paths: string[]) => {
    for (const path of paths) void window.electronAPI?.deleteScreenshot?.(path)?.catch(() => {});
  };

  const handleScreenshotAttach = (data: { path: string; preview: string; formulaCapture?: string; quiet?: boolean }) => {
    // A phone capture or photo is quiet: it joins the tray (which the phone
    // shows) without the overlay popping up on the desktop.
    const { quiet, ...item } = data;
    if (revealsOverlay({ quiet })) setIsExpanded(true);
    setAttachedContext((prev) => addAttachment(prev, item));
  };

  // STT Status listener — must survive isExpanded changes.
  // If registered inside the [isExpanded] effect, events are dropped during cleanup.
  useEffect(() => {
    return window.electronAPI.onSttStatusChanged((data) => {
      // Not a state change (main sends the channel's state as it was): only
      // the "falling behind" notice, so nothing else about the channel moves.
      if (data.behind) {
        setSttBehind(true);
        return;
      }
      if (data.channel === 'user') {
        setSttUserStatus(data.state);
        setSttUserProvider(data.provider);
        setSttUserFallback(data.fallback?.notice ?? '');
        if (data.error) setSttUserError(data.error);
        if (data.state === 'connected' || data.state === 'awaiting-audio') setSttUserError('');
      } else if (data.channel === 'interviewer') {
        setSttInterviewerStatus(data.state);
        setSttInterviewerProvider(data.provider);
        setSttInterviewerFallback(data.fallback?.notice ?? '');
        if (data.error) setSttInterviewerError(data.error);
        if (data.state === 'connected' || data.state === 'awaiting-audio') setSttInterviewerError('');
      }
    });
  }, []);

  // ── PERF: streaming-token rAF coalescing ─────────────────────────────────
  // Token streams (LLM answers) used to call setMessages PER TOKEN. Groq
  // emits ~200–400 tok/s, so a 400-token answer triggered 400 React renders
  // — each one cloning the messages array and re-rendering every prior row.
  //
  // ── Imperative Streaming (Option 2: RAF-throttled markdown) ──────────────
  //
  // Architecture overview:
  //   • queueToken() writes each token directly to DOM via ref.textContent
  //     — zero React renders per token. A pending RAF schedules a markdown
  //     render (via marked + DOMPurify) at up to 60fps so the user sees
  //     formatted output throughout the stream.
  //   • Only the FIRST token of a new stream calls setMessages() to mount
  //     the bubble. The bubble's ref-callback wires streamingNodeRef.
  //   • flushToken() resets the imperative refs so the final-answer
  //     setMessages() takes ownership of the rendered row via React.
  //   • tokenBufRef is kept for the legacy sentinel/negotiation-coaching path
  //     and for the cleanup effect above.
  //
  // Tradeoff: marked parses the FULL accumulated text each RAF tick (not
  // incremental). In practice this is <1ms for typical LLM responses and
  // invisible at 60fps. If a response grows beyond ~20 KB we can throttle
  // the RAF to every other frame.
  //
  // ── Deterministic reveal (rate-capped, provider-independent display) ────
  // The above coalescing prevents excess REACT RENDERS, but does nothing
  // about the shape of the DOM writes themselves: the old queueToken wrote
  // the FULL arrived text to the DOM node synchronously on every token, and
  // scheduleMarkdownRender re-parsed the full arrived text every RAF tick —
  // so the UI directly mirrored whatever chunking the provider happened to
  // use (Groq/Gemini/MiniMax/DeepSeek/... all chunk differently and bursty),
  // reading as jittery and provider-dependent: "dumping tokens".
  //
  // Fix: `revealPacerRef` (src/lib/textRevealPacing.mjs's `PacerState`)
  // tracks how much of `streamingTextRef.current` has been shown so far,
  // separate from how much has ARRIVED — the provider keeps generating at
  // full speed in the background; only the DISPLAY rate is governed.
  // `revealTick` (below) is a self-rescheduling rAF loop — reusing
  // `streamingRafRef` as its handle, see rationale at its declaration — that
  // advances the pacer via `tickPacer` every frame:
  //   displayRate = min(providerRate, MAX_REVEAL_TOKENS_PER_SECOND)
  // A brief initial smoothing buffer (INITIAL_BUFFER_MS /
  // INITIAL_BUFFER_CHAR_THRESHOLD) absorbs the common "two characters then a
  // dead pause" startup stutter before the rate cap takes over; a burst
  // faster than the cap is buffered and drained smoothly (never instantly);
  // a provider slower than the cap is shown essentially immediately (the cap
  // never becomes the bottleneck for a genuine trickle); reveal boundaries
  // snap to whole words/markdown runs (never "interv" then "iew" a frame
  // later); and brief holds land after sentence/clause punctuation for a
  // natural reading rhythm. Every one of these behaviors is provider-
  // independent by construction — the user cannot infer which LLM answered
  // from the streaming cadence. renderStreamingMarkdown runs on the REVEALED slice, not
  // the arrived text.
  //
  // `prefers-reduced-motion` bypasses pacing entirely (tickPacer's
  // `reducedMotion` branch jumps straight to the arrived length on the very
  // next tick) — same "snap, don't animate" convention as the width-
  // transition code above (prefersReducedMotionRef).
  //
  // Stream-end / supersede correctness: this reveal layer does NOT need its
  // own teardown wiring at every flush/finalize/cancel/error call site.
  // `revealTick` reuses `streamingRafRef` as its own RAF handle, and every
  // one of those call sites already cancels `streamingRafRef` (hardening
  // from the original per-token-render-storm fix) before resetting
  // `streamingMsgIdRef`/`streamingTextRef` — so the reveal ticker is
  // guaranteed to stop at exactly the same boundaries the rest of this
  // pipeline already treats as "stream torn down", with no new gap for a
  // stale reveal queue to leak into a new stream's bubble. The FINAL commit
  // at every one of those sites (commitStreamingFlush /
  // finalizeImperativeStreamMessages / finalizeStreamingByIntentMessages)
  // always uses `streamingTextRef.current` (the full arrived text), never
  // the pacer's revealedLen — so any queued-but-not-yet-revealed text is
  // always shown in full, instantly, the moment a stream ends (this matters
  // MORE now than under the old model: a done event can arrive with
  // thousands of chars still unrevealed at a 400 char/s display cap). The
  // reveal only paces what's shown WHILE a stream is actively open.
  // ─────────────────────────────────────────────────────────────────────────

  // Legacy buffer kept for sentinel/negotiation-coaching reset path.
  const tokenBufRef = useRef<{ intent: string; text: string; raf: number | null }>({
    intent: '',
    text: '',
    raf: null,
  });

  // Imperative streaming refs
  const streamingNodeRef   = useRef<HTMLDivElement | null>(null);
  const streamingTextRef   = useRef<string>('');
  const streamingMsgIdRef  = useRef<string | null>(null);
  const streamingIntentRef = useRef<string | null>(null);

  // The action bar tweens a card's slot open or closed (DynamicActionBar).
  // Per-frame setBounds on this transparent, blurred window is the flicker the
  // height channel exists to avoid, so the bar asks here first. Granted: grow
  // the window ONCE up front, hold the ResizeObserver's per-frame reports, and
  // settle ONCE when the bar says the tween is done (the returned function) —
  // not on a timer: a janky frame can stretch a 250ms tween past any fixed
  // deadline, and a settle mid-tween shrank the window under a still-growing
  // slot (live 2026-09-27, one frame cut 18px). A timer only backs it up.
  // While an answer streams, its growth must keep flowing through
  // driveStreamingHeight, so the ResizeObserver is NOT held: the grant is a
  // shrink-only hold (streamShrinkHoldsRef) that settles the same way.
  // Refused (null) while another transition holds the channel; the bar then
  // folds a leaving slot in one step. Growth is led EVEN THEN,
  // grow-only: a window too tall for a moment shows transparent space, one too
  // short cuts the footer off (live: a card that arrived as an answer was
  // about to stream left the window 42px short for its whole life).
  const chromeMotionUntilRef = useRef(0);
  const chromeMotionOpenRef = useRef(0);
  // `resize`: an OPEN block's contents changed height (ChromeFold's card
  // resize). That must never tween against the panel's width spring: a banner
  // re-wraps every frame of it, and a height on its own curve lags the width
  // (the 09-13 tear). So it is refused while the width moves or another
  // transition holds the channel, and the block steps with the width.
  const requestChromeHeightMotion = useCallback((growPx: number, durationMs: number, options?: { resize?: boolean }): (() => void) | null => {
    const content = contentRef.current;
    const log = (msg: string) => { if (process.env.NODE_ENV === 'development') console.log(`[chrome-motion] ${msg} grow=${growPx} ms=${durationMs}`); };
    if (!content || !isExpandedRef.current || isResizingRef.current) { log('refused hidden-or-resizing'); return null; }
    const leadGrowth = () => {
      if (growPx > 0) void resizeOverlayWindow(Math.max(window.innerHeight, content.offsetHeight + growPx));
    };
    const now = Date.now();
    if (
      options?.resize &&
      (animationControlsRef.current !== null ||
        (now < heightReportSuppressedUntilRef.current && heightReportSuppressedUntilRef.current !== chromeMotionUntilRef.current))
    ) {
      leadGrowth();
      log('refused resize: width or another transition moving');
      return null;
    }
    if (streamingMsgIdRef.current !== null) {
      leadGrowth();
      streamShrinkHoldsRef.current += 1;
      const holdUntil = Math.max(streamShrinkHoldUntilRef.current, now + durationMs + CHROME_MOTION_FALLBACK_MS);
      streamShrinkHoldUntilRef.current = holdUntil;
      log('streaming: shrink-only hold (growth led)');
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        streamShrinkHoldsRef.current = Math.max(0, streamShrinkHoldsRef.current - 1);
        if (streamShrinkHoldsRef.current > 0) return;
        streamShrinkHoldUntilRef.current = 0;
        // One exact report for where the fold ended, through whichever
        // channel owns the height now.
        const el = contentRef.current;
        if (streamingMsgIdRef.current !== null) {
          if (el && isExpandedRef.current) driveStreamingHeightRef.current(el.offsetHeight);
        } else {
          reportShellSize();
        }
      };
      window.setTimeout(release, holdUntil - now);
      return release;
    }
    const heldUntil = heightReportSuppressedUntilRef.current;
    if (now < heldUntil && heldUntil !== chromeMotionUntilRef.current) { leadGrowth(); log('refused held (growth led)'); return null; }
    const until = Math.max(heldUntil, now + durationMs + CHROME_MOTION_FALLBACK_MS);
    heightReportSuppressedUntilRef.current = until;
    chromeMotionUntilRef.current = until;
    chromeMotionOpenRef.current += 1;
    leadGrowth();
    log(`granted content=${content.offsetHeight} win=${window.innerHeight}`);
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      chromeMotionOpenRef.current = Math.max(0, chromeMotionOpenRef.current - 1);
      // One card leaves as the next one shows: release once, when the last does.
      if (chromeMotionOpenRef.current > 0) return;
      if (heightReportSuppressedUntilRef.current === chromeMotionUntilRef.current) heightReportSuppressedUntilRef.current = 0;
      chromeMotionUntilRef.current = 0;
      reportShellSize();
    };
    window.setTimeout(settle, until - now);
    return settle;
  }, [reportShellSize, resizeOverlayWindow]);
  // Reveal-ticker's rAF handle (see "Smooth reveal" block above). Originally
  // this was scheduleMarkdownRender's single-shot coalescing handle; it now
  // belongs to the self-rescheduling revealTick loop instead. Deliberately
  // NOT renamed: every existing stream-teardown call site below already
  // does `if (streamingRafRef.current !== null) { cancelAnimationFrame(...);
  // streamingRafRef.current = null; }` at exactly the boundaries where a
  // stream ends or is superseded — reusing the same ref means the reveal
  // ticker inherits that hardening for free, with zero edits to those sites.
  const streamingRafRef    = useRef<number | null>(null);
  const streamingRenderModeRef = useRef<'imperative' | 'react-code'>('imperative');
  // Diagram artifacts in the live stream. The tracker scans the ARRIVED text
  // incrementally (once per frame, never per token) so the reveal can be
  // fast-forwarded through a Mermaid block — see fastForwardDiagramReveal.
  // Reset per stream, in lockstep with the pacer (ensureRevealTicker).
  const diagramRevealTrackerRef = useRef(createFencedBlockTracker());
  const diagramBlocksCompleteRef = useRef(0);
  // When the current request was accepted (submit / action press), carried
  // onto the answer row's timing entry once that row has an id.
  const diagramRequestAtRef = useRef<number | null>(null);
  // The last valid diagram shown before the row that is streaming now: kept on
  // screen, dimmed, while an UPDATE of the same design is still being written.
  const previousDiagramRef = useRef<{ beforeMsgId: string; source: string } | null>(null);
  // Answers the user stopped: no automatic repair (a paid call) after a Stop.
  const diagramRepairBlockedRef = useRef<Set<string>>(new Set());
  // RETIRED: used to be scheduleStreamingCodeRender's own rAF handle (a
  // second, UNPACED render loop that wrote streamingTextRef.current — the
  // full raw arrived text, not the reveal-paced prefix — straight into
  // React state on every frame while streamingRenderModeRef === 'react-code'.
  // That's why code answers kept "dumping" even after the prose path grew a
  // deterministic pacer: the react-code branch never called into it.
  // revealTick (below) is now mode-aware and paints BOTH prose (imperative
  // DOM) and code (setMessages with the paced prefix) through the SAME
  // ticker/handle (streamingRafRef), so this ref no longer schedules
  // anything. Left in place (rather than threading its removal through the
  // ~13 teardown sites below that still defensively cancel it) because every
  // one of those sites is a harmless no-op on an always-null ref — but
  // nothing should ever assign to it again.
  const streamingCodeRafRef = useRef<number | null>(null);
  // Deterministic-reveal pacer state (src/lib/textRevealPacing.mjs) for
  // streamingTextRef.current — how much of it has been REVEALED to the user
  // so far, plus the rate-limiter's carried fractional budget, initial-
  // smoothing-buffer bookkeeping, and any active punctuation hold. Replaced
  // wholesale (not mutated field-by-field) whenever revealTickerMsgIdRef
  // adopts a new msgId — see ensureRevealTicker. Read/written only by
  // revealTick/ensureRevealTicker/paintRevealedNow.
  const revealPacerRef = useRef(createPacerState());
  // High-res rAF timestamp of the previous revealTick call, for computing
  // this frame's deltaMs. Reset to null whenever ensureRevealTicker adopts a
  // new msgId — WITHOUT this reset, the first tick of a brand-new stream
  // could compute its deltaMs against a stale timestamp from a much-earlier
  // (already self-terminated) stream, handing the rate limiter a huge
  // one-time budget spike. null falls back to a nominal one-frame delta.
  const revealLastTsRef = useRef<number | null>(null);
  // Which msgId the reveal ticker is currently pacing. Compared against
  // streamingMsgIdRef.current every tick as a belt-and-suspenders guard (the
  // primary defense is streamingRafRef cancellation at every teardown site,
  // per the comment above); also used by ensureRevealTicker to detect "this
  // is a new stream" and reset the pacer state.
  const revealTickerMsgIdRef = useRef<string | null>(null);
  // Active chat stream id (audit finding #3). The main process emits chat tokens
  // on one channel from both the desktop and phone-mirror paths; this lets us drop
  // tokens/done from a superseded stream. null = no id adopted yet (back-compat).
  const chatStreamIdRef = useRef<number | null>(null);
  // F-303: the surface that owns the currently-adopted chat stream ('desktop'
  // or 'phone'). Supersession is scoped to a surface because both paths
  // allocate stream ids from ONE shared counter in the main process.
  const chatStreamSourceRef = useRef<string | null>(null);
  // Direct Assist owns a separate request-correlated stream and a deliberately
  // isolated history. Only a successful terminal `done` appends turns here;
  // transcript cards, RAG, WTA, partial output and cancelled turns never enter it.
  const activeDirectAssistRef = useRef<ActiveDirectAssistRequest | null>(null);
  const directAssistHistoryRef = useRef<DirectAssistHistoryTurn[]>([]);
  // Active LIVE-ANSWER generation id (audit finding #3, full). The live what-to-
  // answer path streams on `intelligence-token-batch` (kind='suggested_answer')
  // keyed only on intent, so two back-to-back live answers share the same intent
  // and a superseded answer's already-queued batch could merge into the new
  // answer's bubble. Each item now carries a generationId; resolveLiveAnswerBatch
  // (same "newest wins" policy as chatStreamGuard) drops items from an older
  // generation. null = no id adopted yet (id-less items are always accepted →
  // backward compatible with the code-hint / brainstorm streams that omit it).
  const liveAnswerGenIdRef = useRef<number | null>(null);
  // Direct Assist supersedes every legacy WTA generation visible to this
  // renderer. The numeric MAX tombstone rejects tagged generations through the
  // existing newest-wins guard; this companion flag also rejects older/id-less
  // finals after the Direct reveal has sealed and activeDirectAssistRef clears.
  // A deliberate new legacy WTA/code-hint/brainstorm request revives the lane,
  // and so does a generation never received before: an Auto Answer, which no
  // press announces. Without that every Auto Answer after the first Direct
  // question stayed hidden (2026-12-24).
  const legacyIntelligenceTombstonedRef = useRef(false);
  // Newest live-answer generation received, shown or not (ids only grow).
  const newestLiveGenIdRef = useRef(-1);
  // Every live answer up to this generation is over: a press took its place,
  // or Stop ended it. Its last words and its discard are not the next one's:
  // the discard took the new answer's row away (2026-12-25). Infinity while
  // Stop waits for main to say how far it reached.
  const endedLiveAnswersRef = useRef(-1);
  // The last live answer that finished, and its card: where the result of its code check goes.
  const finishedLiveAnswerRef = useRef<{ generationId: number; rowId: string } | null>(null);
  const [codeChecks, setCodeChecks] = useState<CodeCheck<Message>[]>([]);
  useEffect(() => {
    if (codeChecks.length === 0) return;
    const { due, waiting } = splitCodeChecks(messages, codeChecks);
    if (due.length > 0) setMessages((prev) => withCodeChecks(prev, due));
    if (waiting.length < codeChecks.length) setCodeChecks(waiting);
  }, [messages, codeChecks]);
  /**
   * Whether Direct Assist retired the live answer this event belongs to. One
   * first received while a Direct answer is being written is retired as well:
   * shown afterwards, it would start in the middle of a sentence.
   */
  const isRetiredLiveAnswer = useCallback((generationId: unknown): boolean => {
    if (typeof generationId === 'number' && generationId > newestLiveGenIdRef.current) {
      newestLiveGenIdRef.current = generationId;
      if (activeDirectAssistRef.current) {
        // (A Code hint pressed during the Direct answer had taken it off.)
        legacyIntelligenceTombstonedRef.current = true;
      } else if (legacyIntelligenceTombstonedRef.current) {
        legacyIntelligenceTombstonedRef.current = false;
        liveAnswerGenIdRef.current = null;
      }
    }
    if (typeof generationId === 'number' && generationId <= endedLiveAnswersRef.current) return true;
    return legacyIntelligenceTombstonedRef.current;
  }, []);
  // Code hint and Brainstorm write without a run's id: one that another answer
  // takes the place of is known by its press.
  const retireNamedAnswers = useCallback((kinds: string[] = ['code_hint', 'brainstorm']) => {
    for (const actionKey of kinds) {
      if (isNamedPress(actionKey) && overlayActionInFlightRef.current.has(actionKey)) mutedPressesRef.current.add(actionKey);
    }
  }, []);
  // What to Answer, Code hint or Brainstorm was pressed. The engine writes one
  // answer at a time, so the live one is over as soon as it starts on this press;
  // until then it goes on in its own card (parkOlderLiveAnswer below).
  const parkOlderLiveAnswerRef = useRef<(actionKey?: string) => void>(() => {});
  const startLiveAnswerPress = useCallback((actionKey: string) => {
    legacyIntelligenceTombstonedRef.current = false;
    endedLiveAnswersRef.current = Math.max(endedLiveAnswersRef.current, newestLiveGenIdRef.current);
    parkOlderLiveAnswerRef.current(actionKey);
    liveAnswerGenIdRef.current = null;
  }, []);
  // Whether an answer of this kind is shown: one whose press is still running
  // always, unless it was stopped or replaced; one no press here is waiting
  // for (asked from the phone) not while a Direct answer is being written.
  const showsAnswerOf = useCallback((
    kind: string,
    otherwise: boolean = !activeDirectAssistRef.current && endedLiveAnswersRef.current !== Infinity,
  ): boolean => showsPressAnswer(kind, {
    inFlight: overlayActionInFlightRef.current, muted: mutedPressesRef.current, otherwise,
  }), []);
  // The same for Code hint and Brainstorm, which a Direct question retires.
  const showsNamedLiveAnswer = useCallback((kind: string): boolean => (
    showsAnswerOf(kind, legacyIntelligenceTombstonedRef.current ? false : undefined)
  ), [showsAnswerOf]);
  // A finished Direct answer owns the overlay until its text is all on screen.
  // Another answer taking the slot shows the rest at once, and that ends it
  // too: left set, every later answer of the engine stayed hidden (2026-12-25).
  const releaseFinishedDirectAssist = useCallback((msgId: string | null) => {
    const direct = activeDirectAssistRef.current;
    if (direct?.completed && direct.placeholderId === msgId) activeDirectAssistRef.current = null;
  }, []);
  // Deferred-finalize bookkeeping. THE ONE mechanism for "commit this row's
  // final isStreaming:false only once the reveal ticker has actually caught
  // up to the full text" — used by BOTH:
  //   • typeOutCompleteAnswer (below): an answer that arrived as ONE complete
  //     IPC payload with no preceding token stream at all (e.g.
  //     onIntelligenceManualResult for the manual-chat path — no per-token
  //     channel, only a "started" placeholder + one final event). Feeds the
  //     WHOLE text into streamingTextRef in one shot, as if it had all
  //     "arrived" in one IPC tick, so it types itself out instead of popping
  //     in whole.
  //   • finalizeWhenRevealCaughtUp (below) / onGeminiStreamDone: a REAL
  //     token-by-token stream whose provider has genuinely finished. Per
  //     STREAM_RENDER_CONFIG.flushImmediatelyOnComplete
  //     (default false), the ANIMATION does not snap to complete just
  //     because the network did — it keeps draining at the same
  //     deterministic rate all the way to the last character, so the
  //     cadence is identical from the first character to the final period
  //     regardless of when the provider actually stopped sending tokens.
  // Either way: revealTick's catch-up branch (`pacer.revealedLen >=
  // fullText.length`) is the single place that actually performs the commit.
  // This ref carries the pending {msgId, intent, text} across frames until
  // then.
  const pendingFinalizeRef = useRef<{ msgId: string; intent: string; text: string } | null>(null);
  // Safety net: if the reveal ticker's rAF never fires again for some reason
  // (node never mounts, an unrelated teardown cancels streamingRafRef between
  // schedule and fire), a pending finalize would otherwise leave the row
  // stuck showing typing-dots/partial text forever — the exact "stuck
  // thinking bubble" failure mode this file already seals against
  // elsewhere. This timer force-commits the full text if the ticker hasn't
  // finished on its own within comfortably more than the expected reveal
  // duration. Cleared the instant the normal catch-up path in revealTick
  // fires, and on unmount/supersede (see flushToken and queueToken's
  // shouldFlushPreviousStream branch, which both clear this too — a stale
  // pending finalize left behind by an abandoned stream must never later
  // re-commit text onto a row the user has already moved past).
  const pendingFinalizeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Paint whatever has been REVEALED so far (not the full arrived text) into
  // the streaming DOM node. Synchronous — called from revealTick (inside its
  // rAF) and once from registerStreamingNode (on mount, outside any rAF, to
  // avoid a blank frame between mount and the next tick).
  // Per-frame reveal-timestamp history feeding the word materialization
  // animation (src/lib/textRevealAnimation.mjs). Reset alongside the pacer
  // on every new msgId — see ensureRevealTicker.
  const revealHistoryRef = useRef(createRevealHistory());
  // When the gist chip first appeared in THIS stream, so its one-shot
  // materialization can be resumed via negative delay across the innerHTML
  // rebuild that happens every frame (same technique as the words). Null
  // until a gist line actually streams in; reset per stream.
  const gistFirstSeenRef = useRef<number | null>(null);
  // Reduced-motion only: whether the one-shot block cross-fade has been armed
  // for this stream. Armed on the first paint that has content, so the class
  // is added exactly once and the animation is not restarted every frame.
  const blockFadeArmedRef = useRef(false);

  /**
   * Wrap the trailing, still-animating words of the just-painted markdown in
   * spans carrying a negative animation-delay, so each word fades+unblurs in
   * as it appears. See textRevealAnimation.mjs for why the timeline is owned
   * by CSS rather than computed per frame here.
   *
   * Runs on the rendered DOM rather than the markdown source because that is
   * the only place the words actually exist: `**bold**` is four source
   * characters longer than the word it renders to. That makes the source
   * index derived below an APPROXIMATION (rendered-tail offset counted back
   * from revealedLen) — off by however many markdown markers fall inside the
   * ~260ms window. A few characters of skew shifts a word's delay by a
   * handful of milliseconds, which is imperceptible; nothing downstream
   * depends on the index being exact.
   *
   * The skew is larger in one specific case: `total` counts only the text
   * this walker ACCEPTS (the gist chip and any pre block are rejected),
   * while revealedLen counts every source character including those. While a
   * trailing [[GIST]] line is streaming, the derived source index therefore
   * runs behind by roughly the chip's length. Both failure modes are inert:
   * an index past the newest sample returns null, and an index that skews
   * too far back yields an age >= the fade duration. Either way the word is
   * simply left as plain text — never mispainted, never held invisible.
   */
  const animateRevealedTail = useCallback((node: HTMLDivElement, revealedLen: number, nowMs: number) => {
    const history = revealHistoryRef.current;
    const tailStart = animatedTailStart(history, nowMs, revealedLen, WORD_FADE_DURATION_MS);
    const tailChars = revealedLen - tailStart;
    if (tailChars <= 0) return;

    // Collect candidate text nodes in document order. The gist chip is
    // EXCLUDED: paintRevealedNow appends it after the body HTML, so a naive
    // walk from the end would spend the whole animation window on the chip's
    // summary text instead of the prose tail. PRE is excluded too — code
    // should not shimmer.
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
      acceptNode(textNode) {
        const parent = (textNode as Text).parentElement;
        if (parent?.closest('.overlay-gist-chip, pre')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const textNodes: Text[] = [];
    let total = 0;
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const t = n as Text;
      textNodes.push(t);
      total += t.data.length;
    }
    if (total === 0) return;

    // Rendered-text offset at which the animated tail begins.
    const renderedTailStart = Math.max(0, total - tailChars);

    // Build the replacements first, then apply — mutating mid-walk would
    // invalidate the offsets computed against the original node list.
    const edits: Array<{ target: Text; fragment: DocumentFragment }> = [];
    let wordBudget = MAX_ANIMATED_WORDS;
    let cursor = total;

    // Walk backwards so the word budget is spent on the NEWEST words: during
    // a burst drain the tail can be wider than the budget, and the words that
    // matter are the ones that just landed.
    for (let i = textNodes.length - 1; i >= 0 && wordBudget > 0; i--) {
      const textNode = textNodes[i];
      const nodeStart = cursor - textNode.data.length;
      cursor = nodeStart;
      if (nodeStart + textNode.data.length <= renderedTailStart) break; // fully settled

      const runs = splitIntoWordRuns(textNode.data);
      const fragment = document.createDocumentFragment();
      // Decide every run's fate before building the fragment: the budget is
      // spent newest-first (backwards), but the fragment must be assembled in
      // document order.
      let runOffset = 0;
      const decisions = runs.map((run) => {
        const start = nodeStart + runOffset;
        runOffset += run.text.length;
        return { run, start, delayMs: null as number | null };
      });
      let animatedHere = 0;
      for (let d = decisions.length - 1; d >= 0 && wordBudget > 0; d--) {
        const dec = decisions[d];
        if (!dec.run.isWord) continue;
        if (dec.start < renderedTailStart) continue; // settled — leave as plain text
        const sourceIndex = revealedLen - (total - dec.start);
        if (sourceIndex < 0) continue; // skew ran past the start of the answer
        const revealedAt = revealTimeForIndex(history, sourceIndex);
        if (revealedAt === null) continue; // predates retained history: settled
        const age = nowMs - revealedAt;
        if (age >= WORD_FADE_DURATION_MS || age < 0) continue;
        dec.delayMs = -age;
        wordBudget--;
        animatedHere++;
      }
      if (animatedHere === 0) continue;

      for (const dec of decisions) {
        if (dec.delayMs === null) {
          fragment.appendChild(document.createTextNode(dec.run.text));
        } else {
          const span = document.createElement('span');
          span.className = REVEAL_WORD_CLASS;
          span.style.animationDelay = `${dec.delayMs}ms`;
          span.textContent = dec.run.text;
          fragment.appendChild(span);
        }
      }
      edits.push({ target: textNode, fragment });
    }

    for (const edit of edits) edit.target.replaceWith(edit.fragment);
  }, []);

  const paintRevealedNow = useCallback((nowMs?: number) => {
    const node = streamingNodeRef.current;
    if (!node) return;
    const revealed = streamingTextRef.current.slice(0, revealPacerRef.current.revealedLen);
    if (!revealed) {
      // Do NOT clear innerHTML here. This branch also runs synchronously
      // from registerStreamingNode's mount-time call (and from
      // ensureRevealTicker on a fresh msgId) — i.e. on the very first paint
      // of the streaming node, before any token has arrived. At that moment
      // the node's only children are the React-rendered thinking-label
      // indicator (see the `!msg.text` branch in renderMessageText); wiping
      // to '' here destroyed it before the browser ever got a frame to
      // paint it, so the "Thinking..." label never visibly appeared. There is no
      // stale content to clear: this div is freshly mounted per message
      // (key="streaming" forces a full unmount on the PREVIOUS row when it
      // finalizes), so leaving existing children alone is always correct.
      return;
    }
    // renderStreamingMarkdown is sync and fast (<1ms for typical LLM chunks).
    // DOMPurify strips any script/event-handler injection.
    // Teleprompter gist: a trailing [[GIST]] line (or a partial marker still
    // streaming in) is split off the spoken body and painted as a bottom
    // summary chip instead of literal text.
    const { body: revealedBody, gist: revealedGist } = splitGistLineStreaming(revealed);
    const rawHtml = collapseBlockGaps(renderStreamingMarkdown(revealedBody));
    const gistHtml = revealedGist
      ? `<div class="overlay-gist-chip">${revealedGist
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>`
      : '';
    node.innerHTML = DOMPurify.sanitize(rawHtml + gistHtml);
    const now = nowMs ?? performance.now();

    // Materialize the trailing words (opacity+blur). Skipped under reduced
    // motion: tickPacer's reducedMotion branch reveals the entire arrived
    // text in ONE tick, so every word would carry the same timestamp and the
    // whole block would flash in as a single unit — louder than no animation
    // at all, and exactly what the preference asks us not to do. What
    // replaces it is the single block cross-fade armed below.
    if (!prefersReducedMotionRef.current) {
      animateRevealedTail(node, revealPacerRef.current.revealedLen, now);
    } else if (!blockFadeArmedRef.current) {
      blockFadeArmedRef.current = true;
      node.classList.add('natively-reveal-block-fade');
    }

    // The gist chip is rebuilt by the innerHTML write above like everything
    // else, so a plain CSS animation on it would restart every frame and it
    // would sit permanently at its first keyframe. Resume it by the same
    // negative-delay rule the words use. The inline delay doubles as the
    // selector hook (.overlay-gist-chip[style*="animation-delay"]) so a
    // finalized, non-streaming chip never animates.
    if (revealedGist) {
      if (gistFirstSeenRef.current === null) gistFirstSeenRef.current = now;
      const age = now - gistFirstSeenRef.current;
      if (age < GIST_CHIP_FADE_MS) {
        const chip = node.querySelector<HTMLElement>('.overlay-gist-chip');
        if (chip) chip.style.animationDelay = `${-Math.max(0, age)}ms`;
      }
    }
  }, [animateRevealedTail]);

  // Mode-aware paint sink's "code" branch: same cursor-over-accumulated-text
  // shape as commitRagText (see ragRevealTick below — the existing, hardened
  // precedent for pacing text that paints via React state instead of a DOM
  // ref) — commits the pacer's REVEALED PREFIX, not the full arrived text.
  // This is the fix for the "code answers still dump" complaint: before this,
  // react-code mode bypassed the pacer entirely (scheduleStreamingCodeRender
  // wrote the raw, un-paced streamingTextRef.current on every rAF), so a
  // burst of tokens landing in one tick showed up all at once regardless of
  // how well-paced the prose path was. Called from revealTick, so it's
  // already coalesced to at most once per frame.
  // Diagram repairs accepted in this window: broken source → the source that
  // draws. The stream keeps committing text from refs that still hold what the
  // model wrote (the paced prefix, then the sealed text), so a repair written
  // only into React state was overwritten by the very next reveal tick and the
  // card fell back to "syntax error" with its one repair already spent.
  // Applied wherever streamed text is committed; the refs stay untouched so the
  // pacer's offsets keep meaning what they meant.
  const diagramRepairsRef = useRef<Map<string, string>>(new Map());
  const withDiagramRepairs = useCallback((text: string): string => {
    const repairs = diagramRepairsRef.current;
    if (repairs.size === 0 || typeof text !== 'string' || !mentionsVisualTag(text)) return text;
    let out = text;
    for (const [original, repaired] of repairs) out = replaceMermaidSource(out, original, repaired);
    return out;
  }, []);

  const commitRevealedCodeText = useCallback((msgId: string, rawRevealedText: string) => {
    const revealedText = withDiagramRepairs(rawRevealedText);
    setMessages((prev) => {
      const idx = prev.findLastIndex((m) => m.id === msgId);
      if (idx === -1) return prev;
      const row = prev[idx];
      if (row.text === revealedText && row.isStreaming) return prev; // no-op, skip a redundant re-render
      const updated = [...prev];
      updated[idx] = { ...row, text: revealedText, isStreaming: true };
      return updated;
    });
  }, [withDiagramRepairs]);

  // revealTick: self-rescheduling rAF loop that paces the reveal via the
  // deterministic tickPacer state machine (src/lib/textRevealPacing.mjs —
  // rate-capped at MAX_REVEAL_TOKENS_PER_SECOND, word/markdown-boundary
  // aware, with an initial smoothing buffer and punctuation holds). Reuses
  // streamingRafRef as its handle so every existing stream-teardown site
  // already stops it. Takes the real rAF high-res timestamp so the pacer's
  // rate math is driven by actual elapsed time, not a fixed per-frame
  // assumption — robust to dropped/late frames. Reads the CURRENT
  // revealTickerMsgIdRef/streamingMsgIdRef rather than closing over a msgId
  // captured at schedule time, so it can't act on stale state if something
  // reassigns those refs between one frame's schedule and fire.
  // The stream's final visual handoff, in one place: drop the imperative
  // refs and commit the finished row through React. Extracted so the
  // fade-hold path below and the immediate path seal identically — two
  // copies of this teardown would be a latent source of drift.
  const sealPendingStream = useCallback((pending: { msgId: string; intent: string; text: string }) => {
    diagramTimings.mark(pending.msgId, 'answer_complete', performance.now());
    pendingFinalizeRef.current = null;
    if (pendingFinalizeTimeoutRef.current !== null) {
      clearTimeout(pendingFinalizeTimeoutRef.current);
      pendingFinalizeTimeoutRef.current = null;
    }
    streamingNodeRef.current = null;
    streamingTextRef.current = '';
    streamingMsgIdRef.current = null;
    streamingIntentRef.current = null;
    streamingRenderModeRef.current = 'imperative';
    if (streamingCodeRafRef.current !== null) {
      cancelAnimationFrame(streamingCodeRafRef.current);
      streamingCodeRafRef.current = null;
    }
    const direct = activeDirectAssistRef.current;
    if (direct?.completed && direct.placeholderId === pending.msgId) {
      activeDirectAssistRef.current = null;
    }
    setMessages((prev) => commitStreamingFlush(prev, pending.msgId, withDiagramRepairs(pending.text)));
  }, []);

  const revealTick = useCallback((ts: number) => {
    streamingRafRef.current = null; // this frame's slot consumed
    const msgId = revealTickerMsgIdRef.current;
    // Belt-and-suspenders: every stream-end/supersede path already cancels
    // streamingRafRef before nulling/reassigning streamingMsgIdRef, so this
    // mismatch should be rare in practice — but if some path is ever added
    // that resets streamingMsgIdRef without going through that cancellation,
    // this stops the ticker instead of pacing a dead stream's reveal.
    if (msgId === null || streamingMsgIdRef.current !== msgId) {
      revealTickerMsgIdRef.current = null;
      return;
    }
    const deltaMs = revealLastTsRef.current === null ? 1000 / 60 : Math.max(0, ts - revealLastTsRef.current);
    revealLastTsRef.current = ts;

    const fullText = streamingTextRef.current;
    const pacer = revealPacerRef.current;
    const prevLen = pacer.revealedLen;
    tickPacer(pacer, fullText, ts, deltaMs, { reducedMotion: prefersReducedMotionRef.current });
    // ARTIFACT FAST-FORWARD (the one explicit exception to paced reveal).
    // A Mermaid block is not prose: once the reveal reaches it, the reveal
    // jumps to the end of what has ARRIVED of that block, so a finished
    // diagram is never held back behind a slow reveal of its own source.
    // Order is kept — text before the block was already revealed, and text
    // after it resumes at the normal pace. The decision itself is the pure,
    // tested fastForwardDiagramReveal; this only applies it. Ordinary code
    // blocks are untouched and keep their per-line reveal.
    if (streamingRenderModeRef.current === 'react-code' && mentionsVisualTag(fullText) && diagramsEnabledNow()) {
      const parse = diagramRevealTrackerRef.current.update(fullText);
      const completeNow = completedDiagramCount(parse.blocks);
      if (completeNow > diagramBlocksCompleteRef.current) {
        diagramBlocksCompleteRef.current = completeNow;
        // Receipt of a complete block — distinct from when it becomes visible.
        diagramTimings.mark(msgId, 'block_complete', ts);
      }
      const forwarded = fastForwardDiagramReveal(parse.blocks, pacer.revealedLen, fullText.length);
      if (forwarded > pacer.revealedLen) {
        pacer.revealedLen = forwarded;
        pacer.charBudget = 0;
      }
    }
    if (pacer.revealedLen > 0) diagramTimings.mark(msgId, 'first_text_visible', ts);
    if (pacer.revealedLen !== prevLen) {
      // Record WHEN these characters became visible, before painting — the
      // paint reads this history back to derive each new word's fade offset.
      pushRevealSample(revealHistoryRef.current, ts, pacer.revealedLen, WORD_FADE_DURATION_MS);
      // Mode-aware paint sink: prose paints straight into the imperative DOM
      // node; code commits the same paced-prefix shape through React state
      // (there is no DOM ref for the react-code branch — it renders via
      // ReactMarkdown/HighlightedCode, which only React can own). Both modes
      // share this ONE ticker/pacer instance, so revealedLen carries over
      // continuously across a mid-stream flip from prose to code — the
      // moment a ``` fence is detected, the code-mode commit picks up
      // exactly where the prose reveal left off instead of jumping backward
      // to 0 or forward to the full arrived text.
      if (streamingRenderModeRef.current === 'react-code') {
        commitRevealedCodeText(msgId, fullText.slice(0, pacer.revealedLen));
      } else {
        paintRevealedNow(ts);
        // These tokens never touch React state, so nothing else scrolls for
        // them — chase the bottom in the same frame they are painted.
        followStreamBottom();
      }
    }
    // Caught up to everything that has arrived: stop rescheduling instead of
    // spinning at 60fps indefinitely. Not every path that ends a stream goes
    // through flushToken/finalize's RAF cancellation (e.g. onSuggestionError
    // just appends an error row and leaves streamingMsgIdRef as-is) — this
    // would otherwise become a permanent per-frame timer in an always-on
    // overlay window. ensureRevealTicker (called on every queueToken)
    // restarts this the moment a new token actually arrives, so stopping
    // here costs nothing when the stream is still genuinely active. (While
    // buffering or mid punctuation-hold, revealedLen has not yet reached
    // fullText.length, so this falls through to the reschedule below exactly
    // as intended — no special-casing needed for those states.)
    if (pacer.revealedLen >= fullText.length) {
      // The silence until the next token is not time to show text in: counted, it
      // paid for hundreds of characters, and they came up in one frame.
      revealLastTsRef.current = null;
      // Synthetic-replay completion (see typeOutCompleteAnswer / the
      // pendingFinalizeRef block above): this stream was a
      // complete-block answer we're replaying as if it were typed, so
      // there is no separate "done" event coming — catching up here IS
      // done. Commit the finalize now, the same shape flushToken uses at
      // every other stream-end site, so the row seals to isStreaming:false
      // at the exact instant the last character is revealed (no lingering
      // cursor, per the design brief).
      const pending = pendingFinalizeRef.current;
      if (pending && pending.msgId === msgId) {
        // Let the closing words finish materializing before handing the row
        // to React. The seal swaps this imperative node for React-rendered
        // plain text, which would cut any still-running word fade dead —
        // and the final word is the one the reader is most likely looking
        // straight at. The hold is at most WORD_FADE_DURATION_MS and only
        // ever delays the visual seal: the text on screen is already
        // complete and unchanged throughout, and no cursor or thinking dot
        // is showing at this point (both are gated on empty text), so
        // nothing lingers — which is what the "seal at the exact instant
        // the last character is revealed" rule was protecting against.
        const holdMs = prefersReducedMotionRef.current
          ? 0
          : remainingFadeMs(revealHistoryRef.current, ts, pacer.revealedLen, WORD_FADE_DURATION_MS);
        if (holdMs > 0) {
          // Re-arm the shared timeout as the seal trigger. pendingFinalizeRef
          // deliberately STAYS set: every stream teardown/supersede path
          // already clears both it and this timeout together, so a new
          // answer arriving mid-hold discards this seal exactly as it would
          // have discarded the safety-net one.
          if (pendingFinalizeTimeoutRef.current !== null) {
            clearTimeout(pendingFinalizeTimeoutRef.current);
          }
          pendingFinalizeTimeoutRef.current = setTimeout(() => {
            pendingFinalizeTimeoutRef.current = null;
            const stillPending = pendingFinalizeRef.current;
            // Re-check rather than closing over `pending`: the same guard the
            // safety-net timeouts use. If a new stream claimed the refs
            // during the hold, this seal is stale and must not fire.
            if (!stillPending || stillPending.msgId !== msgId) return;
            sealPendingStream(stillPending);
          }, holdMs);
          return;
        }
        sealPendingStream(pending);
      }
      return;
    }
    streamingRafRef.current = requestAnimationFrame(revealTick);
  }, [paintRevealedNow, commitRevealedCodeText, sealPendingStream, followStreamBottom]);

  // Ensure the reveal ticker is running for `msgId`. A new msgId resets the
  // pacer to a fresh state (see createPacerState — starts the initial
  // smoothing buffer over again for this new answer) and repaints (clearing
  // any stale HTML left by a previous stream). An already-running-or-dormant
  // ticker for the same msgId just gets its RAF re-armed if revealTick had
  // self-terminated after catching up. Safe to call on every token —
  // idempotent no-op in the common (already scheduled, same stream) case.
  const ensureRevealTicker = useCallback((msgId: string) => {
    if (revealTickerMsgIdRef.current !== msgId) {
      revealTickerMsgIdRef.current = msgId;
      const pacer = createPacerState();
      // Reduced motion (WCAG 2.3.3): show whatever has already arrived
      // immediately, synchronously, rather than waiting one frame for the
      // first revealTick to apply the reducedMotion branch — avoids a
      // one-frame blank flash between mount and that first tick.
      if (prefersReducedMotionRef.current) {
        pacer.revealedLen = streamingTextRef.current.length;
        pacer.buffering = false;
      }
      revealPacerRef.current = pacer;
      revealLastTsRef.current = null;
      // MUST be reset in lockstep with the pacer: the history is indexed by
      // character offset, and offsets restart at 0 for a new answer. Carrying
      // the previous answer's samples over would hand this stream's opening
      // words either a stale (already-expired) timestamp or, worse, a future
      // one — holding real text invisible.
      resetRevealHistory(revealHistoryRef.current);
      // Diagram scan state is per stream too: block offsets restart at 0.
      diagramRevealTrackerRef.current.reset();
      diagramBlocksCompleteRef.current = 0;
      // Timing marks for this answer row (content-free; see diagramTimings).
      {
        const nowMs = performance.now();
        const acceptedAt = diagramRequestAtRef.current;
        // A request mark older than two minutes belongs to some earlier press.
        if (acceptedAt !== null && nowMs - acceptedAt < 120_000) diagramTimings.mark(msgId, 'request_accepted', acceptedAt);
        diagramRequestAtRef.current = null;
        diagramTimings.mark(msgId, 'first_token', nowMs);
      }
      // Same lockstep reason as the history: these are per-stream one-shots.
      // A carried-over gist timestamp would leave the next answer's chip
      // permanently past its animation (or, if the clock ran backwards,
      // stuck invisible), and a carried-over armed flag would skip the
      // reduced-motion cross-fade for every answer after the first.
      gistFirstSeenRef.current = null;
      blockFadeArmedRef.current = false;
      paintRevealedNow();
    }
    if (streamingRafRef.current === null) {
      streamingRafRef.current = requestAnimationFrame(revealTick);
    }
  }, [revealTick, paintRevealedNow]);

  // Safety-net duration for a pending deferred finalize (see
  // pendingFinalizeTimeoutRef declaration): comfortably more than the
  // WORST-CASE time the reveal ticker can legitimately take to finish typing
  // `charCount` characters, so the net never fires while the ticker is still
  // genuinely draining. Must account for BOTH the initial smoothing buffer
  // AND punctuation holds — a long answer accrues many of them (a 2000-char
  // answer can easily cross a few dozen sentence/clause boundaries, each
  // adding SENTENCE_END_PAUSE_MS/CLAUSE_PAUSE_MS on top of the raw rate-cap
  // math), so a flat fixed slack sized for the raw rate alone would
  // eventually under-shoot for long enough answers and yank the row to
  // "done" mid-type — the same failure this mechanism exists to prevent, in
  // a new shape. The 1.3x factor absorbs that; the flat +3000ms floor covers
  // rAF scheduling jitter and short answers where the multiplicative slack
  // alone would be too tight.
  const computeSafetyNetMs = useCallback((charCount: number) => {
    return INITIAL_BUFFER_MS + estimateRevealDurationMs(charCount) * 1.3 + 3000;
  }, []);

  // typeOutCompleteAnswer: replay an already-complete answer through the SAME
  // reveal ticker a real token stream uses, so it visibly "types itself out"
  // instead of snapping into place. For an answer that arrives as one whole
  // IPC payload (see pendingFinalizeRef above for why that happens),
  // this is the only way to get the same typing effect a real stream gets —
  // there's no per-token channel to hook into, so we manufacture the "it all
  // arrived in one burst" shape the pacing model already handles.
  const typeOutCompleteAnswer = useCallback((intent: string, text: string) => {
    if (!text) return;
    // Reuse an already-open same-intent placeholder if one exists (e.g. the
    // manual-chat "started" placeholder, mounted before this complete answer
    // arrived and still showing typing-dots) instead of mounting a second
    // row for the same turn.
    const reuseMsgId = streamingIntentRef.current === intent ? streamingMsgIdRef.current : null;
    const msgId = reuseMsgId ?? genMessageId();
    streamingMsgIdRef.current = msgId;
    streamingIntentRef.current = intent;
    // A whole-payload answer that carries a diagram types out through the
    // React path, so its diagram mounts as a card when the reveal reaches it
    // instead of showing as raw Mermaid until the row seals.
    streamingRenderModeRef.current = diagramsEnabledNow() && hasOpeningMermaidFence(text) ? 'react-code' : 'imperative';
    streamingTextRef.current = text; // the whole answer "arrives" as one token
    pendingFinalizeRef.current = { msgId, intent, text };
    if (pendingFinalizeTimeoutRef.current !== null) {
      clearTimeout(pendingFinalizeTimeoutRef.current);
    }
    // Safety net (see pendingFinalizeTimeoutRef declaration): force
    // the same commit revealTick's catch-up branch would have done, in case
    // that branch never runs for this msgId (node never mounted, or an
    // unrelated teardown canceled the RAF between schedule and fire).
    const safetyNetMs = computeSafetyNetMs(text.length);
    pendingFinalizeTimeoutRef.current = setTimeout(() => {
      pendingFinalizeTimeoutRef.current = null;
      const pending = pendingFinalizeRef.current;
      if (!pending || pending.msgId !== msgId) return;
      pendingFinalizeRef.current = null;
      if (streamingRafRef.current !== null) {
        cancelAnimationFrame(streamingRafRef.current);
        streamingRafRef.current = null;
      }
      streamingNodeRef.current = null;
      streamingTextRef.current = '';
      streamingMsgIdRef.current = null;
      streamingIntentRef.current = null;
      streamingRenderModeRef.current = 'imperative';
      const direct = activeDirectAssistRef.current;
      if (direct?.completed && direct.placeholderId === pending.msgId) {
        activeDirectAssistRef.current = null;
      }
      setMessages((prev) => commitStreamingFlush(prev, pending.msgId, withDiagramRepairs(pending.text)));
    }, safetyNetMs);
    if (!reuseMsgId) {
      setMessages((prev) => prepareIntelligenceStreamPlaceholderMessages(prev, intent, msgId, parkedRowIds(parkedStreamsRef.current)));
    }
    ensureRevealTicker(msgId);
  }, [ensureRevealTicker, computeSafetyNetMs]);

  // finalizeWhenRevealCaughtUp: the equivalent of typeOutCompleteAnswer for a
  // stream that IS already actively token-streaming (msgId/streamingTextRef
  // already live, ticker already running) and whose provider has genuinely
  // finished. Per STREAM_RENDER_CONFIG.flushImmediatelyOnComplete (default
  // false): does NOT commit isStreaming:false right away — updates
  // streamingTextRef to the authoritative `finalText` (which the ticker now
  // drains toward, in case it differs in length from what was mid-stream)
  // and registers the same deferred-commit bookkeeping typeOutCompleteAnswer
  // uses, so revealTick's existing catch-up branch performs the actual
  // commit once the reveal has caught all the way up. Unlike
  // typeOutCompleteAnswer, this does NOT touch streamingMsgIdRef/
  // streamingIntentRef/streamingRenderModeRef or mount a placeholder — the
  // stream is already live, only its "we're actually done" moment is being
  // deferred to match the reveal's pace.
  //
  // Callers MUST already have confirmed finalText does not diverge from what
  // was streamed (or that divergence doesn't matter) — see the "finalText
  // present and different from the streamed text → commit instantly instead"
  // rule at each call site: continuing to paint over already-read text if
  // the backend rewrote the answer would be a visible, confusing rewrite,
  // not smooth reveal.
  const finalizeWhenRevealCaughtUp = useCallback((msgId: string, intent: string, finalText: string) => {
    streamingTextRef.current = finalText;
    pendingFinalizeRef.current = { msgId, intent, text: finalText };
    if (pendingFinalizeTimeoutRef.current !== null) {
      clearTimeout(pendingFinalizeTimeoutRef.current);
    }
    const safetyNetMs = computeSafetyNetMs(finalText.length);
    pendingFinalizeTimeoutRef.current = setTimeout(() => {
      pendingFinalizeTimeoutRef.current = null;
      const pending = pendingFinalizeRef.current;
      if (!pending || pending.msgId !== msgId) return;
      pendingFinalizeRef.current = null;
      if (streamingRafRef.current !== null) {
        cancelAnimationFrame(streamingRafRef.current);
        streamingRafRef.current = null;
      }
      streamingNodeRef.current = null;
      streamingTextRef.current = '';
      streamingMsgIdRef.current = null;
      streamingIntentRef.current = null;
      streamingRenderModeRef.current = 'imperative';
      const direct = activeDirectAssistRef.current;
      if (direct?.completed && direct.placeholderId === pending.msgId) {
        activeDirectAssistRef.current = null;
      }
      setMessages((prev) => commitStreamingFlush(prev, pending.msgId, withDiagramRepairs(pending.text)));
    }, safetyNetMs);
    ensureRevealTicker(msgId);
  }, [ensureRevealTicker, computeSafetyNetMs]);

  // ── Parked streams: two answers in flight at once (2026-12-11) ──────────
  // The slot above paints ONE stream. A second answer can start while the
  // first is still arriving (a spoken question sent with Stop, then What to
  // Answer pressed two seconds later). Before this, each token of the stream
  // not painting took the slot back, sealing the other row and opening a new
  // one: the two answers alternated rows, one fragment per line, and a diagram
  // was scattered over many rows ("The diagram was cut off before it
  // finished"). The stream that loses the slot is now parked: its row keeps
  // receiving its own tokens, painted through React, until its own done, error
  // or discard. Pure helpers and tests: src/lib/streamingTokenQueue.mjs,
  // src/lib/__tests__/ConcurrentAnswerStreams2026_12_11.test.mjs.
  // streamId: a parked answer's main-side id once known (a chat stream id, or
  // a live answer's generation id), so a newer answer is not merged into it.
  // idle: the guarantee that a parked stream ends. Main sends no done for a
  // stream it cancelled or found stale, so one that hears nothing for
  // PARKED_STREAM_IDLE_MS is sealed as it stands. A card still waiting for its
  // first word gets longer: a slow model lost its "Thinking" after 30 s, and
  // its answer landed below the newer card (2026-12-25).
  type ParkedStreamEntry = {
    msgId: string;
    text: string;
    raf: number | null;
    idle: ReturnType<typeof setTimeout> | null;
    streamId?: number | null;
  };
  const PARKED_STREAM_IDLE_MS = 30_000;
  const PARKED_FIRST_WORD_MS = 180_000;
  const parkedStreamsRef = useRef(new Map<string, ParkedStreamEntry>());
  // The last chat answer sealed by the idle timer (main had not sent its done
  // yet, e.g. a long validate-then-repair). Its late done/error still belongs
  // to that row: without this record it fell through to the slot path and
  // finalized the OTHER answer painting there with this one's text.
  // `text`: what the row held when sealed, so late words continue it (review 2026-12-13).
  const idleSealedChatRef = useRef<{ msgId: string; streamId: number | null; text: string } | null>(null);
  // Overlay questions answered at once (2026-12-13, src/lib/parallelChatAnswers.mjs).
  // A question asked while an earlier one is still being answered no longer
  // stops it: main keeps both streams and names each one's card in
  // gemini-stream-started. The newest paints in the slot; the earlier ones are
  // parked under `chat:<card id>` and get their own words, done and error.
  //   chatRowByStreamRef   stream id -> its card, until the stream ends
  //   desktopChatRowsRef   cards of overlay questions whose stream has not ended
  //   sealedBoundChatTextRef  a card the idle timer closed -> its text, so late words continue it
  //   newestChatRowRef     the newest question's card (its started moves the stale floor)
  // A question asked on the phone gets a card tied to its stream as well
  // (2026-12-25): a typed question no longer cuts it short, and the phone's no
  // longer lose their words to one. Its words come here only while it is tied.
  //   phoneChatRef         the phone question shown last, and its stream
  const chatRowByStreamRef = useRef(new Map<number, string>());
  const desktopChatRowsRef = useRef(new Set<string>());
  const sealedBoundChatTextRef = useRef(new Map<string, string>());
  const newestChatRowRef = useRef<string | null>(null);
  const phoneChatRef = useRef<{ msgId: string; streamId: number } | null>(null);
  // An overlay question's stream is over (done, error, stopped): its card is no longer tied to it.
  const endBoundChatRow = useCallback((msgId: string) => {
    desktopChatRowsRef.current.delete(msgId);
    sealedBoundChatTextRef.current.delete(msgId);
    for (const [id, row] of chatRowByStreamRef.current) if (row === msgId) chatRowByStreamRef.current.delete(id);
  }, []);

  // Stop tracking a parked stream (its frame and idle timer too); the row is
  // left as it is. Returns the entry it removed.
  const forgetParked = useCallback((intent: string) => {
    const parked = parkedStreamsRef.current.get(intent);
    if (!parked) return null;
    if (parked.raf !== null) cancelAnimationFrame(parked.raf);
    if (parked.idle !== null) clearTimeout(parked.idle);
    parkedStreamsRef.current.delete(intent);
    return parked;
  }, []);

  // End a parked stream: its final text (or what arrived), sealed. With
  // `failure`, the row is marked the way the chat error path marks the slot's.
  const sealParkedStream = useCallback((
    intent: string,
    finalText?: string | null,
    failure?: { text: string; failure: DirectAssistAnswerFailure } | null,
  ) => {
    const parked = forgetParked(intent);
    if (!parked) return false;
    const text = withDiagramRepairs(finalText || parked.text);
    setMessages((prev) => {
      if (!failure) return finalizeParkedStreamRow(prev, parked.msgId, text);
      const idx = prev.findLastIndex((m) => m.id === parked.msgId);
      if (idx === -1) return [...prev, { id: genMessageId(), role: 'system', ...failure }];
      const updated = [...prev];
      updated[idx] = text.trim()
        ? { ...prev[idx], text, isStreaming: false, failure: { ...failure.failure, partial: true } }
        : { ...prev[idx], isStreaming: false, ...failure };
      return updated;
    });
    return true;
  }, [forgetParked, withDiagramRepairs]);

  // (Re)start a parked stream's idle timer.
  const touchParked = useCallback((intent: string, parked: ParkedStreamEntry) => {
    if (parked.idle !== null) clearTimeout(parked.idle);
    parked.idle = null;
    // A Direct Assist answer always says when it is over, and is written into
    // its card by id then.
    if (activeDirectAssistRef.current?.placeholderId === parked.msgId) return;
    parked.idle = setTimeout(() => {
      parked.idle = null;
      if (parkedStreamsRef.current.get(intent) !== parked) return;
      // A button's answer: its press is still running, and closes the card when
      // it returns. Sealed before that, the answer came whole in a second one.
      const presses = intent === 'what_to_answer' ? [intent, 'code_hint', 'brainstorm'] : [intent];
      if (presses.some((kind) => showsAnswerOf(kind, false)) || overlayActionInFlightRef.current.has(pressOfOlderLiveKey(intent))) { touchParked(intent, parked); return; }
      if (intent === 'chat') idleSealedChatRef.current = { msgId: parked.msgId, streamId: parked.streamId ?? null, text: parked.text };
      // An overlay question's card: its stream may still answer (main sends no
      // done until it has); late words reopen the card with this text.
      if (isBoundChatKey(intent)) sealedBoundChatTextRef.current.set(parked.msgId, parked.text);
      sealParkedStream(intent);
    }, parked.text ? PARKED_STREAM_IDLE_MS : PARKED_FIRST_WORD_MS);
  }, [sealParkedStream, showsAnswerOf]);

  // Release the slot from the stream holding it, WITHOUT sealing its row, when
  // a stream of another intent is about to take it. Returns whether it parked.
  const parkActiveStream = useCallback((incomingIntent: string, opts?: { sameIntent?: boolean; as?: string }) => {
    // A new chat question supersedes any idle-sealed chat stream in main (its
    // done is then suppressed), so that record is no longer needed.
    if (incomingIntent === 'chat') idleSealedChatRef.current = null;
    const msgId = streamingMsgIdRef.current;
    const intent = streamingIntentRef.current;
    // An overlay question's answer (its card is tied to its own stream): parked
    // under its card, also when the incoming answer is another chat question.
    const boundChat = intent === 'chat' && msgId != null && desktopChatRowsRef.current.has(msgId);
    if (!shouldParkDisplacedStream({
      activeMsgId: msgId,
      activeIntent: intent,
      incomingIntent,
      // Its provider already finished and a deferred finalize is draining it:
      // nothing more will arrive, so the normal flush commits it.
      activeStreamDone: pendingFinalizeRef.current?.msgId === msgId,
      parkSameIntent: opts?.as !== undefined || (opts?.sameIntent === true && boundChat),
    })) return false;
    const parkedId = msgId as string;
    const parkedIntent = opts?.as ?? (boundChat ? boundChatKey(parkedId) : (intent as string));
    const text = streamingTextRef.current;
    // An older parked answer of the same intent is over: closed as it stands.
    sealParkedStream(parkedIntent);
    // Its stream id is known only once a token arrived (the guards adopt it
    // then); before that the slot's adopted id still belongs to an older one.
    const streamId = !text ? null
      : parkedIntent === 'chat' ? chatStreamIdRef.current
      : parkedIntent === 'what_to_answer' || parkedIntent === olderLiveKey(null) ? liveAnswerGenIdRef.current
      : null;
    const entry: ParkedStreamEntry = { msgId: parkedId, text, raf: null, idle: null, streamId };
    parkedStreamsRef.current.set(parkedIntent, entry);
    touchParked(parkedIntent, entry);
    // The imperative node is not blanked: React replaces it (the row leaves
    // the key="streaming" branch) in the same commit that paints the text.
    streamingNodeRef.current = null;
    streamingTextRef.current = '';
    streamingMsgIdRef.current = null;
    streamingIntentRef.current = null;
    streamingRenderModeRef.current = 'imperative';
    if (streamingRafRef.current !== null) {
      cancelAnimationFrame(streamingRafRef.current);
      streamingRafRef.current = null;
    }
    if (streamingCodeRafRef.current !== null) {
      cancelAnimationFrame(streamingCodeRafRef.current);
      streamingCodeRafRef.current = null;
    }
    setMessages((prev) => updateParkedStreamRow(prev, parkedId, withDiagramRepairs(text)));
    return true;
  }, [withDiagramRepairs, sealParkedStream, touchParked]);

  // What to answer, Code hint and Brainstorm read their screenshot or the page first. Until
  // the answer of such a press starts the engine goes on with the older one, and an older one
  // still reading its own is answered when the later press is done first. Either was cut,
  // lost or written under the later press's heading (2026-12-25), so it gets a key of its own.
  parkOlderLiveAnswerRef.current = (actionKey) => {
    const rowId = liveAnswerRowId();
    if (rowId !== null) {
      const key = olderLiveKey((['code_hint', 'brainstorm'] as const).find((kind) => namedAnswerRowRef.current[kind] === rowId) ?? null);
      if (streamingIntentRef.current === 'what_to_answer') {
        parkActiveStream('what_to_answer', { as: key });
      } else {
        const parked = forgetParked('what_to_answer')!;
        sealParkedStream(key);
        parked.raf = null;
        parkedStreamsRef.current.set(key, parked);
        touchParked(key, parked);
        setMessages((prev) => updateParkedStreamRow(prev, parked.msgId, withDiagramRepairs(parked.text)));
      }
    }
    // The words of a Code hint or Brainstorm carry only its name: from now on they are the new one's.
    if (isNamedPress(actionKey)) sealParkedStream(olderLiveKey(actionKey!));
  };
  // The key of the older answer these words, or this end, belong to; null for the current one's.
  const olderLiveKeyOf = useCallback((item: { question?: string; generationId?: number }): string | null => {
    const kind = kindOfNamedLiveAnswer(item);
    const parked = parkedStreamsRef.current.get(olderLiveKey(kind));
    if (!parked) return null;
    if (!kind) {
      if (typeof item.generationId !== 'number') return null;
      parked.streamId ??= item.generationId; // the first word of a What to answer that was waiting
      if (parked.streamId !== item.generationId) return null;
    }
    return olderLiveKey(kind);
  }, []);
  // The engine writes a later answer now: those cut short keep what they have, and
  // their last words and their failure are not shown. One still without a word may come yet.
  const sealOlderLiveAnswers = useCallback(() => {
    for (const [key, parked] of [...parkedStreamsRef.current]) {
      if (!isOlderLiveKey(key) || !parked.text) continue;
      sealParkedStream(key);
      retireNamedAnswers([pressOfOlderLiveKey(key)]);
    }
  }, [sealParkedStream, retireNamedAnswers]);
  // A Code hint or Brainstorm still reading its screenshot, while an older or an automatic answer is written.
  const isNamedPressWaiting = useCallback((): boolean => (
    [...parkedStreamsRef.current].some(([key, parked]) => isOlderLiveKey(key) && !parked.text && isNamedPress(pressOfOlderLiveKey(key)))
  ), []);
  const parkedKeyOfRow = useCallback((rowId: string): string | null => (
    [...parkedStreamsRef.current].find(([, parked]) => parked.msgId === rowId)?.[0] ?? null
  ), []);

  // A new overlay question (typed or spoken) is starting: the answer still
  // arriving for the one before it keeps going in its own card. Past
  // MAX_PARALLEL_CHAT_ANSWERS main stops the oldest and names it in the new
  // question's gemini-stream-started (closeStoppedChatCards).
  const parkChatForNewQuestion = useCallback(() => {
    parkActiveStream('chat', { sameIntent: true });
  }, [parkActiveStream]);

  // The earlier answers main stopped for a new question: closed as they stand
  // (a card with no words yet is removed), and untied from their streams.
  const closeStoppedChatCards = useCallback((stoppedStreamIds: unknown) => {
    for (const msgId of cardsOfStoppedStreams(stoppedStreamIds, chatRowByStreamRef.current)) {
      const key = boundChatKey(msgId);
      if (parkedStreamsRef.current.has(key)) sealParkedStream(key);
      endBoundChatRow(msgId);
    }
  }, [sealParkedStream, endBoundChatRow]);

  // Every answer this window waits for was stopped (cancelChatStream): the
  // overlay questions' cards are closed as they stand and untied.
  const endAllBoundChats = useCallback(() => {
    for (const key of [...parkedStreamsRef.current.keys()]) if (isBoundChatKey(key)) sealParkedStream(key);
    chatRowByStreamRef.current.clear();
    desktopChatRowsRef.current.clear();
    sealedBoundChatTextRef.current.clear();
    newestChatRowRef.current = null;
  }, [sealParkedStream]);
  endAllBoundChatsRef.current = endAllBoundChats;

  // A token of a parked stream: appended to its own text, painted once a frame.
  const appendParkedToken = useCallback((intent: string, token: string) => {
    const parked = parkedStreamsRef.current.get(intent);
    if (!parked) return;
    parked.text += token;
    touchParked(intent, parked);
    if (parked.raf !== null) return;
    parked.raf = requestAnimationFrame(() => {
      parked.raf = null;
      if (parkedStreamsRef.current.get(intent) !== parked) return;
      const text = withDiagramRepairs(parked.text);
      setMessages((prev) => updateParkedStreamRow(prev, parked.msgId, text));
    });
  }, [withDiagramRepairs, touchParked]);

  // A parked stream that was discarded (What to Answer declined) loses its row.
  const dropParkedStream = useCallback((intent: string) => {
    const parked = forgetParked(intent);
    if (!parked) return false;
    setMessages((prev) => prev.filter((m) => m.id !== parked.msgId));
    return true;
  }, [forgetParked]);

  // Stop tracking one parked stream whose row the caller rewrites itself.
  const clearParkedStream = useCallback((intent: string) => {
    forgetParked(intent);
  }, [forgetParked]);

  // A parked answer's row (its own, not the slot's), or null.
  const parkedRowIdFor = useCallback((intent: string) => parkedStreamsRef.current.get(intent)?.msgId ?? null, []);

  // The live (What to Answer) answer's row: the slot's while it paints there,
  // its own while parked, else null.
  const liveAnswerRowId = useCallback(() => (
    streamingIntentRef.current === 'what_to_answer'
      ? streamingMsgIdRef.current
      : parkedStreamsRef.current.get('what_to_answer')?.msgId ?? null
  ), []);

  const sealAllParkedStreams = useCallback(() => {
    for (const intent of [...parkedStreamsRef.current.keys()]) sealParkedStream(intent);
  }, [sealParkedStream]);

  // Forget parked streams without touching rows (the session reset clears the
  // rows itself; unmount has none). Reached through a ref from the session
  // reset handler, which is declared above this block.
  const clearParkedStreams = useCallback(() => {
    for (const intent of [...parkedStreamsRef.current.keys()]) forgetParked(intent);
  }, [forgetParked]);
  clearParkedStreamsRef.current = clearParkedStreams;
  useEffect(() => clearParkedStreams, [clearParkedStreams]);

  // queueToken: imperative DOM write per token + RAF markdown render.
  // Only the FIRST token of a stream calls setMessages (to mount the bubble).
  // Subsequent tokens bypass React entirely — zero re-renders mid-stream.
  const queueToken = useCallback((intent: string, token: string) => {
    // A token of a parked stream goes to its own row and never takes the slot
    // from the stream painting there (see parkActiveStream).
    if (isParkedStreamToken(parkedStreamsRef.current, streamingIntentRef.current, intent)) {
      appendParkedToken(intent, token);
      return;
    }
    // A token of a stream other than the one the height pin was taken in: the
    // pin stops being a ceiling so this answer can grow the overlay (the auto
    // budget, unchanged) — it stays a floor. The viewport's max-height flips
    // to the auto cap before the token lays out, so the growth is one motion.
    if (
      heightPinIsCeilingRef.current &&
      !holdOverlaySizeRef.current &&
      streamingMsgIdRef.current !== heightPinStreamIdRef.current
    ) {
      heightPinIsCeilingRef.current = false;
      measureVerticalCapRef.current?.();
    }
    // If a new stream intent arrives while one is active: a stream still
    // arriving is parked in its own row; one whose provider already finished
    // is flushed into React state so the rows don't bleed into each other.
    if (
      shouldFlushPreviousStream(
        streamingIntentRef.current,
        intent,
        streamingMsgIdRef.current,
      )
      && !parkActiveStream(intent)
    ) {
      const prevText = streamingTextRef.current;
      const prevId   = streamingMsgIdRef.current;
      // Wipe imperative innerHTML before nulling the node ref so the previous
      // stream's rendered Markdown output doesn't stack under the new intent's
      // finalized React render (same root cause as the flushToken cleanup).
      if (streamingNodeRef.current) streamingNodeRef.current.innerHTML = '';
      releaseFinishedDirectAssist(prevId);
      streamingNodeRef.current  = null;
      streamingTextRef.current  = '';
      streamingMsgIdRef.current = null;
      streamingIntentRef.current = null;
      streamingRenderModeRef.current = 'imperative';
      if (streamingRafRef.current !== null) {
        cancelAnimationFrame(streamingRafRef.current);
        streamingRafRef.current = null;
      }
      if (streamingCodeRafRef.current !== null) {
        cancelAnimationFrame(streamingCodeRafRef.current);
        streamingCodeRafRef.current = null;
      }
      // A deferred finalize for the ABANDONED stream must not survive it —
      // prevText above already captured its authoritative text (updated by
      // finalizeWhenRevealCaughtUp if one was in flight), which the
      // setMessages below commits instantly; the stale timeout must not
      // later re-fire onto this now-finalized row. Same reasoning as
      // flushToken's identical cleanup.
      pendingFinalizeRef.current = null;
      if (pendingFinalizeTimeoutRef.current !== null) {
        clearTimeout(pendingFinalizeTimeoutRef.current);
        pendingFinalizeTimeoutRef.current = null;
      }
      reactStartTransition(() => {
        setMessages((prev) => {
          const idx = prev.findLastIndex((m) => m.id === prevId);
          if (idx !== -1) {
            const updated = [...prev];
            // (A diagram repaired during the stream stays repaired: see withDiagramRepairs.)
            updated[idx] = { ...updated[idx], text: withDiagramRepairs(prevText), isStreaming: false };
            return updated;
          }
          return prev;
        });
      });
    }

    // First token of a NEW stream (id not yet reserved) → relinquish any manual
    // width pin so this answer gets fresh auto-resize behaviour. Done before the
    // eager-expand check below so a new coding answer can still grow the shell.
    if (streamingMsgIdRef.current === null && manualWidthOverrideRef.current !== null && !holdOverlaySizeRef.current) {
      manualWidthOverrideRef.current = null;
    }

    // A Mermaid fence switches ANY intent's stream to the React path: the
    // diagram card is a React component, and a diagram can arrive on any route
    // (a refinement, a recap, brainstorm) — not only the two intents the code
    // card's switch is limited to. Content decides, not the action's name.
    const shouldUseReactCodeUi = shouldUseStreamingCodeUi(intent, token, streamingTextRef.current)
      || (streamingRenderModeRef.current !== 'react-code'
        && diagramsEnabledNow()
        && shouldUseStreamingDiagramUi(token, streamingTextRef.current));
    if (shouldEagerExpandForCodeToken(intent, token, streamingTextRef.current)) {
      eagerCodeExpansionHoldRef.current = true;
      // Respect a manual width pin: don't auto-grow if the user chose a width.
      if (manualWidthOverrideRef.current === null && !codeExpandedRef.current) {
        startTransition(SHELL_WIDTH_EXPANDED);
      }
    }
    if (shouldUseReactCodeUi) {
      // A diagram fence just opened: start loading Mermaid now, so it is ready
      // by the time the block's closing fence arrives. (A no-op once loaded.)
      if (streamingRenderModeRef.current !== 'react-code' && diagramsEnabledNow() && hasOpeningMermaidFence(streamingTextRef.current + token)) {
        warmDiagramRenderer();
      }
      const flippedMidStream = streamingRenderModeRef.current !== 'react-code' && streamingMsgIdRef.current !== null;
      streamingRenderModeRef.current = 'react-code';
      if (streamingRafRef.current !== null) {
        cancelAnimationFrame(streamingRafRef.current);
        streamingRafRef.current = null;
      }
      // The imperative node held everything revealed so far, and React state
      // held nothing (it is not written during imperative streaming). Wiping
      // the node therefore left the row on its empty state — the "Thinking…"
      // label, over text that had been on screen — until the next reveal
      // advance, which can be a sentence hold away. What was revealed is
      // handed to React in the same breath.
      const revealedAtFlip = flippedMidStream && streamingMsgIdRef.current !== null
        ? streamingTextRef.current.slice(0, revealPacerRef.current.revealedLen)
        : '';
      // …and the node is wiped only when nothing is handed over. With text to
      // hand over, the wipe is synchronous and React's commit is not: under
      // load a frame was painted in between, with the row empty (seen once in
      // ten runs of the overlay check). React removes this node whole when the
      // row re-renders under its other key, so it keeps what it shows until then.
      if (streamingNodeRef.current && !revealedAtFlip) {
        streamingNodeRef.current.innerHTML = '';
      }
      if (revealedAtFlip && streamingMsgIdRef.current !== null) commitRevealedCodeText(streamingMsgIdRef.current, revealedAtFlip);
    }

    streamingTextRef.current += token;
    streamingIntentRef.current = intent;

    if (streamingMsgIdRef.current !== null) {
      // Mid-stream: the token has been appended to streamingTextRef.current
      // above; do NOT write it to the DOM/React state here. Writing the full
      // arrived text synchronously on every token is exactly the "dumping
      // tokens" bug — if several tokens land in one event-loop tick (normal
      // under load), the whole burst would appear at once. The reveal ticker
      // (ensureRevealTicker/revealTick above) paces what's actually painted,
      // independent of arrival cadence — for BOTH render modes now:
      // streamingRenderModeRef === 'react-code' paints via
      // commitRevealedCodeText (setMessages with the paced prefix) instead
      // of the imperative DOM node, but it's the same ticker/pacer instance,
      // so switching modes mid-stream never resets or skips revealedLen.
      ensureRevealTicker(streamingMsgIdRef.current);
      return;
    }

    // First token: synchronously reserve the streaming id BEFORE the transition
    // and set the ref immediately. Rationale: setMessages here is wrapped in
    // reactStartTransition (deferred), but a `suggested_answer` finalize that
    // arrives on the next IPC tick runs a non-transition setState that React
    // prioritises over the pending transition. Without a synchronously-set
    // ref, finalize would not see the streaming row's id, fall through to its
    // findLastIndex fallback, and either clobber a prior answer or append a
    // duplicate row (the duplicate-answer bug). With the ref pre-reserved,
    // finalize either updates the row in place (already mounted) or — via the
    // idempotent append-by-id path in finalizeStreamingByIntentMessages —
    // creates the row with this id so the late mount finds and merges instead
    // of duplicating.
    // An answer the reader did not ask for (Auto Answer) arrives while they
    // are held at the start of one they did (#854): keep the view where it is
    // and raise the pill, as for a reader who scrolled up (#723), instead of
    // letting the stale hold fall back to the bottom.
    const heldContainer = scrollContainerRef.current;
    if (heldContainer && !isAutoScrollSuppressedFor(autoScrollSuppressedForMsgIdRef.current) && isAnswerStartHoldBinding(heldContainer)) {
      armAutoScrollInterrupt();
      setJumpToLatestVisible(true);
    }
    const reservedId = genMessageId();
    streamingMsgIdRef.current = reservedId;
    streamingIntentRef.current = intent;
    if (ANSWER_PANEL_INTENTS.has(intent)) {
      pinAnswerPanelRef.current();
    }
    // A parked answer of the same intent (a Code hint reading its screenshot) still waits for its words:
    // closed here, its card went empty and stayed so until the whole answer was there (2026-12-25).
    const stillWaited = parkedRowIds(parkedStreamsRef.current);
    reactStartTransition(() => {
      setMessages((prev) => {
        // ALWAYS use the synchronously-reserved id. Do NOT search for an
        // existing open same-intent row to "reuse" — that creates a race
        // with finalize: if finalize fires between the synchronous ref
        // assignment and this reducer running, it captures `reservedId`;
        // if this reducer then realigned the ref to an orphan row's id,
        // finalize's idempotent append-with-`reservedId` would create a
        // separate empty row while the orphan absorbed the token text →
        // two visible rows. Anchoring this commit to `reservedId`
        // eliminates that race entirely.
        //
        // To prevent stale isStreaming=true same-intent rows from a prior
        // stream leaking into the UI (rendered forever as a typing-dots
        // bubble), seal them here. `prepareIntelligenceStreamPlaceholder`
        // already seals on its path; this is for queueToken-only flows
        // that don't pre-create a placeholder.
        const sealed = prev.some(
          (m) =>
            m.role === 'system' &&
            m.isStreaming &&
            m.intent === intent &&
            m.id !== reservedId &&
            !stillWaited.has(m.id),
        )
          ? prev.map((m) =>
              m.role === 'system' &&
              m.isStreaming &&
              m.intent === intent &&
              m.id !== reservedId &&
              !stillWaited.has(m.id)
                ? { ...m, isStreaming: false }
                : m,
            )
          : prev;
        return applyFirstStreamingToken(sealed, {
          id: reservedId,
          token,
          intent,
        });
      });
    });
    // New stream: start the reveal ticker fresh (the pacer resets inside
    // ensureRevealTicker since reservedId != the previous msgId).
    ensureRevealTicker(reservedId);
  }, [ensureRevealTicker, startTransition, SHELL_WIDTH_EXPANDED, appendParkedToken, parkActiveStream, isAnswerStartHoldBinding, armAutoScrollInterrupt, setJumpToLatestVisible, releaseFinishedDirectAssist]);

  // registerStreamingNode: ref-callback wired to the streaming bubble's div.
  // Called by React when the node mounts/unmounts.
  const registerStreamingNode = useCallback((msgId: string, el: HTMLDivElement | null) => {
    if (msgId !== streamingMsgIdRef.current) return;
    streamingNodeRef.current = el;
    if (el) {
      // Paint whatever has already been revealed (the ticker may have
      // started — and advanced the pacer — before React finished
      // mounting this node) so there's no blank frame between mount and
      // the next tick. Do NOT dump streamingTextRef.current here: that
      // would reintroduce the "full burst appears instantly" bug for
      // late-mounting nodes.
      paintRevealedNow();
      // Guarantee a ticker is running for this stream even if queueToken's
      // ensureRevealTicker call somehow raced ahead of this mount.
      if (streamingMsgIdRef.current) ensureRevealTicker(streamingMsgIdRef.current);
    }
  }, [paintRevealedNow, ensureRevealTicker]);

  const flushToken = useCallback(() => {
    // Cancel any pending markdown RAF — the final-answer setMessages is
    // about to take ownership of the row with fully rendered content.
    if (streamingRafRef.current !== null) {
      cancelAnimationFrame(streamingRafRef.current);
      streamingRafRef.current = null;
    }
    // Defensive: flushToken is the shared "wipe all imperative streaming
    // state" utility, called from every abandon/cancel/supersede site (a
    // new turn starting, an error, a coaching-card swap, ...). If a deferred
    // finalize (see pendingFinalizeRef) was still draining for whatever
    // stream is being wiped here, it must not be left to fire later — its
    // safety-net timeout would otherwise re-commit stale text onto a row the
    // user has already moved past. (streamingTextRef.current already holds
    // the authoritative text at this point if a deferred finalize was in
    // flight for THIS msgId — see finalizeWhenRevealCaughtUp — so the normal
    // commit below is unaffected; this just prevents an orphaned timeout.)
    pendingFinalizeRef.current = null;
    if (pendingFinalizeTimeoutRef.current !== null) {
      clearTimeout(pendingFinalizeTimeoutRef.current);
      pendingFinalizeTimeoutRef.current = null;
    }
    const text = streamingTextRef.current;
    const msgId = streamingMsgIdRef.current;
    const node = streamingNodeRef.current;
    // An overlay question's card closed while its stream may still answer
    // (2026-12-13): late words reopen it and continue from this text.
    if (msgId && desktopChatRowsRef.current.has(msgId)) sealedBoundChatTextRef.current.set(msgId, text);
    if (!msgId) {
      // Clear any imperative content so a transitional re-render doesn't
      // leave stale markdown stacked beneath the next render. The key="streaming"
      // on the streaming div should already cause an unmount, but this is an
      // explicit belt-and-suspenders cleanup for paths that bypass the swap.
      if (node) node.innerHTML = '';
      streamingNodeRef.current = null;
      streamingTextRef.current = '';
      streamingIntentRef.current = null;
      streamingRenderModeRef.current = 'imperative';
      eagerCodeExpansionHoldRef.current = false;
      if (streamingCodeRafRef.current !== null) {
        cancelAnimationFrame(streamingCodeRafRef.current);
        streamingCodeRafRef.current = null;
      }
      return;
    }
    // Placeholder with no tokens yet — keep refs wired so queueToken does not spawn rows.
    if (!text) {
      return;
    }
    releaseFinishedDirectAssist(msgId);
    // Reset imperative refs BEFORE setMessages so the streaming short-circuit
    // in renderMessageText is no longer active when React re-renders the row.
    // Do NOT blank node.innerHTML here: the user is already looking at this
    // streamed DOM. React will unmount key="streaming" during the same commit;
    // clearing it before that commit creates the visible finalization flicker.
    streamingNodeRef.current = null;
    streamingTextRef.current = '';
    streamingMsgIdRef.current = null;
    streamingIntentRef.current = null;
    streamingRenderModeRef.current = 'imperative';
    if (streamingCodeRafRef.current !== null) {
      cancelAnimationFrame(streamingCodeRafRef.current);
      streamingCodeRafRef.current = null;
    }
    // Keep eagerCodeExpansionHoldRef until the finalized React row mounts; the
    // visibility scanner clears it as soon as it sees a real [data-code-msg].
    // NOT wrapped in startTransition — ordering must hold.
    setMessages((prev) => commitStreamingFlush(prev, msgId, withDiagramRepairs(text)));
  }, [releaseFinishedDirectAssist]);

  // The row in the slot has no words and will get none: it goes. (flushToken
  // leaves such a row open, and nothing else would ever end it.)
  const dropEmptySlotRow = useCallback(() => {
    const danglingId = streamingMsgIdRef.current;
    if (danglingId === null || streamingTextRef.current !== '') return;
    streamingMsgIdRef.current = null;
    streamingIntentRef.current = null;
    streamingRenderModeRef.current = 'imperative';
    if (streamingNodeRef.current) streamingNodeRef.current.innerHTML = '';
    streamingNodeRef.current = null;
    setMessages((prev) => prev.filter((m) => !(m.id === danglingId && m.isStreaming && !m.text)));
  }, []);

  const tryBeginOverlayAction = useCallback((actionKey: string): boolean => {
    if (overlayActionInFlightRef.current.has(actionKey)) return false;
    const nowMs = Date.now();
    const last = lastOverlayActionRef.current;
    if (
      shouldDedupeOverlayAction({
        actionKey,
        lastActionKey: last?.key ?? null,
        lastAtMs: last?.atMs ?? null,
        nowMs,
      })
    ) {
      return false;
    }
    overlayActionInFlightRef.current.add(actionKey);
    mutedPressesRef.current.delete(actionKey);
    lastOverlayActionRef.current = { key: actionKey, atMs: nowMs };
    return true;
  }, []);

  // The wait of a press is over: whether it still asks the engine. Not when a button pressed after it is being answered.
  const takesItsTurn = useCallback((actionKey: string): boolean => {
    waitingPressesRef.current.delete(actionKey);
    return !givesWayToLaterPress(actionKey, {
      inFlight: overlayActionInFlightRef.current, waiting: waitingPressesRef.current, muted: mutedPressesRef.current,
    });
  }, []);

  const endOverlayAction = useCallback((actionKey: string) => {
    overlayActionInFlightRef.current.delete(actionKey);
    mutedPressesRef.current.delete(actionKey);
    waitingPressesRef.current.delete(actionKey);
    // Clear the dedupe stamp once the action has fully completed. The stamp only
    // exists to collapse a near-simultaneous double-fire of the SAME trigger; the
    // in-flight Set already blocks true concurrency. Leaving it set meant a
    // COMPLETED action kept dedupe-blocking the user's next intentional press for
    // up to 5s — making the hotkey feel dead (part of the "What to answer does
    // nothing" P0). A press after completion is fresh intent and must go through.
    if (lastOverlayActionRef.current?.key === actionKey) {
      lastOverlayActionRef.current = null;
    }
    // The "still working" line belongs to the action it was waiting on.
    setMessages((prev) => (prev.some((m) => m.hint === actionKey) ? prev.filter((m) => m.hint !== actionKey) : prev));
  }, []);

  // A press that was blocked because the same action is still running. It is
  // never silent (a blocked press must not look like a dead hotkey), but it is
  // one quiet line however many times the key is pressed, and it leaves with
  // the action (endOverlayAction).
  const postChatHint = useCallback((actionKey: keyof typeof CHAT_HINTS) => {
    setMessages((prev) => (prev.some((m) => m.hint === actionKey)
      ? prev
      : [...prev, { id: genMessageId(), role: 'system', text: CHAT_HINTS[actionKey], hint: actionKey }]));
  }, []);

  const consumeDirectPageContext = useCallback(() => {
    const rawDom = (window as any).lastCapturedDOM;
    const dom = typeof rawDom === 'string' && rawDom.trim().length > 0
      ? rawDom.substring(0, DOM_CONTEXT_MAX_CHARS)
      : undefined;
    const meta = dom ? capturedMetaRef.current : null;

    // Page context is single-use in Direct Assist. Clear all renderer copies at
    // the same time so a later turn cannot silently inherit a previous page.
    if (typeof (window as any).lastCapturedDOM === 'string') {
      (window as any).lastCapturedDOM = '';
    }
    capturedEnvelopeRef.current = null;
    capturedMetaRef.current = null;
    if (dom) setPageContext(null);

    return dom
      ? {
          dom,
          ...(meta?.url ? { url: meta.url } : {}),
          ...(meta?.title ? { title: meta.title } : {}),
        }
      : undefined;
  }, []);

  const settleDirectAssistIncomplete = useCallback((
    active: ActiveDirectAssistRequest,
    terminalLabel: string,
    // Set when a provider (or the app) FAILED, as opposed to a cancel. The
    // row draws the notice from it; `terminalLabel` is then the one plain
    // sentence kept as the text of an answer that never started.
    failure?: DirectAssistAnswerFailure,
  ) => {
    if (streamingMsgIdRef.current === active.placeholderId) {
      if (streamingRafRef.current !== null) {
        cancelAnimationFrame(streamingRafRef.current);
        streamingRafRef.current = null;
      }
      if (streamingCodeRafRef.current !== null) {
        cancelAnimationFrame(streamingCodeRafRef.current);
        streamingCodeRafRef.current = null;
      }
      pendingFinalizeRef.current = null;
      if (pendingFinalizeTimeoutRef.current !== null) {
        clearTimeout(pendingFinalizeTimeoutRef.current);
        pendingFinalizeTimeoutRef.current = null;
      }
      streamingNodeRef.current = null;
      streamingTextRef.current = '';
      streamingMsgIdRef.current = null;
      streamingIntentRef.current = null;
      streamingRenderModeRef.current = 'imperative';
    }
    if (parkedRowIdFor('chat') === active.placeholderId) clearParkedStream('chat');

    setMessages((prev) => {
      const idx = prev.findLastIndex((message) => message.id === active.placeholderId);
      if (idx === -1) return prev;
      if (!active.answerText && terminalLabel === 'Request cancelled.') {
        return prev.filter((_, messageIndex) => messageIndex !== idx);
      }
      // The text stays clean either way: the answer so far, or the plain
      // sentence. A failure's notice says the rest ("Answer cut off", why);
      // a cancel's or a replacement's note does (it used to be written into
      // the text as "_Incomplete — Request cancelled._").
      const text = active.answerText || terminalLabel;
      const note: ChatNote = {
        kind: terminalLabel === 'Request cancelled.' ? 'stopped' : 'superseded',
        ...(active.answerText ? {} : { alone: true }),
      };
      const updated = [...prev];
      updated[idx] = {
        ...updated[idx],
        text,
        isStreaming: false,
        isCode: text.includes('```') || text.includes('#include'),
        ...(failure ? { failure: { ...failure, partial: Boolean(active.answerText) } } : { note }),
      };
      return updated;
    });
    setIsProcessing(false);
  }, [parkedRowIdFor, clearParkedStream]);

  // Every way a direct-ask answer can fail goes through here with DATA; the
  // wording is directAssistFailureText's and directAssistNoticeView's.
  const settleDirectAssistFailure = useCallback((
    active: ActiveDirectAssistRequest,
    failure: DirectAssistAnswerFailure,
  ) => {
    reportAnswerFailed(failure);
    settleDirectAssistIncomplete(active, directAssistFailureText(failure, t), failure);
  }, [settleDirectAssistIncomplete, t]);

  useEffect(() => {
    if (!window.electronAPI?.onDirectAssistEvent) return;
    const unsubscribe = window.electronAPI.onDirectAssistEvent((event: DirectAssistRendererEvent) => {
      const active = activeDirectAssistRef.current;
      if (!active || event.requestId !== active.requestId) return;
      if (active.completed) return;

      if (event.type === 'start') {
        // Remember the provider the user actually selected. provider_switch
        // and done fire later and must word their notice against THIS
        // original choice, not whatever rung happens to be open at the time.
        active.originalProvider = event.provider;

        // Stamp which fields Direct Assist dropped to fit the context window
        // onto the question card, so a thin-looking answer isn't a silent
        // mystery. userMessageId is only set for surfaces that create a
        // distinct question card (all current callers do).
        if ((event.trimmedFields?.length || event.shortenedFields?.length) && active.userMessageId) {
          const userMessageId = active.userMessageId;
          const trimmed = [...(event.trimmedFields ?? [])];
          const shortened = [...(event.shortenedFields ?? [])];
          setMessages((prev) => prev.map((message) =>
            message.id === userMessageId
              ? { ...message, trimmedFields: trimmed, shortenedFields: shortened }
              : message,
          ));
        }
        return;
      }

      if (event.type === 'delta') {
        if (event.sequence <= active.lastSequence) return;
        active.lastSequence = event.sequence;
        if (!event.text) return;
        active.answerText += event.text;
        queueToken('chat', event.text);
        return;
      }

      if (event.type === 'provider_switch') {
        // NOT terminal, and its sequence is a snapshot of the delta counter,
        // never a slot of its own — it must never advance active.lastSequence
        // (a switch always carries 0, which would otherwise be read as a
        // stale/older terminal event by the guard below and settle the
        // request as cancelled). The notice lands on the answer card, not
        // the question card.
        //
        // provider_switch fires when a rung is OPENED, before it has
        // produced a single token — and on an A -> B -> C walk, main queues
        // switches and drains them back to back just before the first
        // delta, so the renderer can see switch(A->B) then switch(B->C) with
        // B never having answered anything. So this only RECORDS the hop —
        // who failed, why, and who is tried next — and names no outcome:
        // the notice is worded as an attempt at every intermediate step and
        // even if the ladder later fails entirely. 'done' (below) is the
        // only place that says who answered.
        active.hasSwitched = true;
        active.switchedTo = event.to.provider;
        const placeholderId = active.placeholderId;
        const hop: DirectAssistFallbackHop = {
          provider: modelSelectorGroupLabel(event.from.provider),
          next: modelSelectorGroupLabel(event.to.provider),
          code: event.reason,
          status: event.status,
          detail: event.detail,
          waitedMs: event.waitedMs,
          unreachable: event.unreachable,
        };
        setMessages((prev) => prev.map((message) =>
          message.id === placeholderId
            ? { ...message, fallbackNotice: { hops: [...(message.fallbackNotice?.hops ?? []), hop] } }
            : message,
        ));
        return;
      }

      // LATENT TRAP: everything past this point treats an unrecognized
      // event.type as terminal — it falls through 'done' / 'error' into the
      // bare settleDirectAssistIncomplete(active, 'Request cancelled.') at
      // the bottom of this callback. That is correct for today's actual
      // terminal types, but it is NOT "unknown ⇒ ignore": a future
      // non-terminal event added without its own branch ABOVE this guard
      // (next to 'start'/'delta'/'provider_switch') will read as a stale-or-
      // fresh terminal event and settle the request as cancelled, exactly
      // like provider_switch would have without its branch above.
      //
      // Terminal events carry the last emitted delta sequence, not the next
      // sequence. Accept equality so start -> delta(1) -> done(1) seals; only a
      // genuinely older terminal event is stale.
      if (event.sequence < active.lastSequence) return;
      active.lastSequence = event.sequence;

      if (event.type === 'done') {
        const answer = event.fullText ?? active.answerText;
        if (!answer) {
          activeDirectAssistRef.current = null;
          // Not the provider's doing: main turns a stream that returned
          // nothing into an error, so a `done` with no text means the text
          // was lost on the way here.
          settleDirectAssistFailure(active, {
            code: 'INTERNAL_ERROR',
            message: '',
          });
          return;
        }

        // Content actually arrived: if any provider_switch fired for this
        // request, this is where — and only where — the attempt-worded
        // notice upgrades to an outcome. The hops already name the ORIGINAL
        // selection first; this adds the provider that actually answered
        // (event.provider, from done, not whichever rung a queued switch
        // last opened). If the ladder never switched, there is no notice to
        // add it to and fallbackNotice stays absent.
        if (active.hasSwitched) {
          const finalPlaceholderId = active.placeholderId;
          setMessages((prev) => prev.map((message) =>
            message.id === finalPlaceholderId && message.fallbackNotice
              ? { ...message, fallbackNotice: { ...message.fallbackNotice, answeredBy: modelSelectorGroupLabel(event.provider) } }
              : message,
          ));
        }

        // The ONLY Direct history write. Both rows are appended atomically after
        // a successful terminal event, then bounded by completed turns.
        const completedTurns: DirectAssistHistoryTurn[] = [
          ...directAssistHistoryRef.current,
          {
            role: 'user',
            content: active.currentRequest,
            ...(active.imagePaths.length ? { imagePaths: active.imagePaths } : {}),
          },
          { role: 'assistant', content: answer },
        ];
        directAssistHistoryRef.current = completedTurns.slice(-24);
        setIsProcessing(false);

        if (streamingMsgIdRef.current === active.placeholderId) {
          // Keep Direct ownership until the reveal actually seals. Clearing it
          // at the provider's done event would let a late legacy token enter the
          // still-streaming row during the paced final reveal.
          active.completed = true;
          finalizeWhenRevealCaughtUp(active.placeholderId, 'chat', answer);
        } else {
          activeDirectAssistRef.current = null;
          // Written beside another answer: its parked words must not come back
          // over the finished text.
          if (parkedRowIdFor('chat') === active.placeholderId) clearParkedStream('chat');
          setMessages((prev) => prev.map((message) =>
            message.id === active.placeholderId
              ? {
                  ...message,
                  text: answer,
                  isStreaming: false,
                  isCode: answer.includes('```') || answer.includes('#include'),
                }
              : message,
          ));
        }
        return;
      }

      if (event.type === 'error') {
        activeDirectAssistRef.current = null;
        // With nothing answered yet the error is the SELECTED provider's (main
        // reports the first rung's failure), the one 'start' recorded. An
        // answer that had already begun was cut off by whoever was writing
        // it — the provider the ladder last moved to, if it moved.
        const failedProvider = (active.answerText.length > 0 && active.switchedTo) || active.originalProvider;
        settleDirectAssistFailure(active, {
          provider: failedProvider ? modelSelectorGroupLabel(failedProvider) : undefined,
          code: event.error.code,
          message: event.error.message,
          status: event.error.status,
          unreachable: event.error.unreachable,
          detail: event.error.detail,
          // Nobody answered and more than one provider was tried: each one,
          // with its own reason.
          attempts: event.error.attempts?.map((attempt) => ({
            provider: modelSelectorGroupLabel(attempt.provider),
            code: attempt.reason,
            status: attempt.status,
            unreachable: attempt.unreachable,
            detail: attempt.detail,
            waitedMs: attempt.waitedMs,
          })),
        });
        return;
      }

      activeDirectAssistRef.current = null;
      settleDirectAssistIncomplete(active, 'Request cancelled.');
    });
    return () => unsubscribe?.();
  }, [finalizeWhenRevealCaughtUp, queueToken, settleDirectAssistFailure, settleDirectAssistIncomplete, parkedRowIdFor, clearParkedStream]);

  const beginDirectAssist = useCallback(async ({
    source,
    currentRequest,
    imagePaths,
    pageContext: directPageContext,
    transcript,
    userMessageId,
  }: {
    source: DirectAssistSource;
    currentRequest: string;
    imagePaths?: string[];
    pageContext?: { dom?: string; ocr?: string; url?: string; title?: string };
    transcript?: string;
    userMessageId?: string;
  }) => {
    legacyIntelligenceTombstonedRef.current = true;
    liveAnswerGenIdRef.current = Number.MAX_SAFE_INTEGER;
    retireNamedAnswers();

    const previous = activeDirectAssistRef.current;
    if (previous) {
      activeDirectAssistRef.current = null;
      if (!previous.completed) {
        void window.electronAPI?.cancelDirectAssist?.(previous.requestId, previous.source).catch(() => {});
        settleDirectAssistIncomplete(previous, 'Superseded by a newer request.');
      }
    }

    // Direct and legacy streams share the single answer panel. Retire any legacy
    // owner before reserving the Direct placeholder; requestId correlation then
    // rejects every late Direct event from an older turn.
    window.electronAPI?.cancelChatStream?.();
    endAllBoundChatsRef.current();
    chatStreamIdRef.current = null;
    chatStreamSourceRef.current = null;
    // A Recap, Clarify, refinement or button of the user's own whose press is
    // still running goes on in its card: it was cut short and then came back
    // whole in a second one (2026-12-25). Any other answer, a live one always,
    // stops reaching the overlay while Direct is active and would never hear
    // its end: closed as it stands.
    parkActiveStream('chat');
    for (const kind of [...parkedStreamsRef.current.keys()]) {
      if (kind === 'what_to_answer' || !showsAnswerOf(kind, false)) sealParkedStream(kind);
    }
    flushToken();
    dropEmptySlotRow();
    // Every Direct Assist turn is one the user started (hotkey, Answer now, a
    // send): follow it even if the chat was held for reading (#723).
    resumeAutoScroll();

    const requestId = createDirectAssistRequestId();
    const placeholderId = genMessageId();
    const active: ActiveDirectAssistRequest = {
      requestId,
      source,
      currentRequest,
      imagePaths: imagePaths ? [...imagePaths] : [],
      placeholderId,
      userMessageId,
      lastSequence: -1,
      answerText: '',
    };
    activeDirectAssistRef.current = active;
    streamingMsgIdRef.current = placeholderId;
    // Settings › Overlay › "Keep the answer's start in view" (#854). Off, this
    // also drops a hold left by an earlier answer.
    answerStartHoldIdRef.current = getKeepAnswerStartInView() ? placeholderId : null;
    streamingIntentRef.current = 'chat';
    streamingTextRef.current = '';
    streamingNodeRef.current = null;
    streamingRenderModeRef.current = 'imperative';
    pinAnswerPanelRef.current();
    setIsProcessing(true);
    setMessages((prev) => [
      ...prev,
      {
        id: placeholderId,
        role: 'system',
        text: '',
        intent: 'chat',
        isStreaming: true,
      },
    ]);

    try {
      const response = await window.electronAPI.startDirectAssist({
        requestId,
        source,
        // Preserve the current instruction byte-for-byte, including a /skill or
        // $skill prefix. Main resolves `skillId`; it does not need renderer-side
        // prompt rewriting or instruction injection.
        currentRequest,
        skillId: directAssistSkillId(currentRequest),
        history: directHistoryToSend(directAssistHistoryRef.current),
        ...(directPageContext ? { pageContext: directPageContext } : {}),
        ...(imagePaths && imagePaths.length > 0 ? { imagePaths } : {}),
        ...(transcript ? { transcript } : {}),
      });
      if (activeDirectAssistRef.current?.requestId !== requestId) return;
      if (!response.accepted || response.requestId !== requestId) {
        activeDirectAssistRef.current = null;
        // Refused before any provider was asked, so there is no provider to
        // name: main's own sentence is the explanation.
        settleDirectAssistFailure(active, {
          code: response.error?.code || 'DIRECT_ASSIST_REJECTED',
          message: response.error?.message || '',
        });
      }
    } catch (error) {
      if (activeDirectAssistRef.current?.requestId !== requestId) return;
      activeDirectAssistRef.current = null;
      // The call itself threw: the request never reached main's handler.
      settleDirectAssistFailure(active, {
        code: 'INTERNAL_ERROR',
        message: '',
      });
    }
  }, [flushToken, dropEmptySlotRow, parkActiveStream, sealParkedStream, showsAnswerOf, retireNamedAnswers, settleDirectAssistFailure, settleDirectAssistIncomplete, resumeAutoScroll]);

  const cancelActiveChatStream = useCallback(() => {
    // Stop also stops diagram repairs: any in flight is cancelled, and the
    // answer being stopped never starts an automatic one afterwards.
    cancelAllDiagramRepairs();
    if (streamingMsgIdRef.current) diagramRepairBlockedRef.current.add(streamingMsgIdRef.current);
    if (diagramRepairBlockedRef.current.size > 64) diagramRepairBlockedRef.current.clear();
    const direct = activeDirectAssistRef.current;
    if (direct) {
      activeDirectAssistRef.current = null;
      if (!direct.completed) {
        void window.electronAPI?.cancelDirectAssist?.(direct.requestId, direct.source).catch(() => {});
        settleDirectAssistIncomplete(direct, 'Request cancelled.');
      }
    }
    window.electronAPI?.cancelChatStream?.();
    endAllBoundChatsRef.current();
    chatStreamIdRef.current = null;
    chatStreamSourceRef.current = null;
    // Words of the stopped answers that were already on their way opened a card
    // of their own. The next question's stream says so before its first word.
    awaitingChatStreamStartRef.current = true;
    requestStartTimeRef.current = null;
    setIsProcessing(false);
    // Stop ends every answer on screen, a parked one too: main suppresses the
    // done of a cancelled stream, so nothing else would ever seal its row.
    sealAllParkedStreams();
    flushToken();
    // Defect G (2026-08-01): flushToken() finalizes a placeholder that already
    // streamed text (partial answer stays visible as committed history), but a
    // TOKENLESS placeholder takes flushToken's early-return and keeps its refs
    // wired. The main process now suppresses done/error for a cancelled or
    // mode-stale stream (registry invalidation + pre-emit identity check), so
    // nothing would ever finalize that row — it would spin forever. Drop it
    // here. Committed rows are untouched: it only takes the exact in-flight
    // row (by id) that is still streaming with no text.
    dropEmptySlotRow();
    tokenBufRef.current.intent = '';
    tokenBufRef.current.text = '';
    if (tokenBufRef.current.raf !== null) {
      cancelAnimationFrame(tokenBufRef.current.raf);
      tokenBufRef.current.raf = null;
    }
  }, [flushToken, dropEmptySlotRow, settleDirectAssistIncomplete, sealAllParkedStreams]);

  // The Stop key while an answer is being written: every answer ends as it
  // stands, one of a button or of Auto Answer too. The chat, the session, the
  // attachments and what is being typed stay. The engine was never told, so
  // the whole answer came back in a second card (2026-12-25).
  const stopSeqRef = useRef(0);
  const stopAnswers = useCallback(() => {
    for (const actionKey of overlayActionInFlightRef.current) mutedPressesRef.current.add(actionKey);
    cancelActiveChatStream();
    // Nothing is left that shows as being written: the next press resets.
    setMessages(closeOpenRowsMessages);
    const stop = ++stopSeqRef.current;
    const received = newestLiveGenIdRef.current;
    endedLiveAnswersRef.current = Infinity;
    const stopped = (through: number) => {
      if (stop === stopSeqRef.current) endedLiveAnswersRef.current = Math.max(received, through);
    };
    const call = window.electronAPI?.stopLiveAnswer?.();
    if (!call) stopped(received);
    else call.then((reply) => stopped(reply?.stoppedThrough ?? received), () => stopped(received));
  }, [cancelActiveChatStream]);

  const resetChatState = useCallback(() => {
    cancelActiveChatStream();
    diagramRepairBlockedRef.current.clear();
    previousDiagramRef.current = null;
    releaseAnswerStartHold();
    resumeAutoScroll();
    setMessages([]);
    answerPanelPinnedRef.current = false;
    setAnswerPanelPinned(false);
    lastManualSubmitRef.current = null;
    manualSubmitInFlightRef.current = false;
    directAssistHistoryRef.current = [];
  }, [cancelActiveChatStream, resumeAutoScroll, releaseAnswerStartHold]);

  const finalizeStreamingByIntent = useCallback(
    (intent: string, text: string) => {
      // Cross-flow guard. The global `streamingMsgIdRef` can have been
      // reassigned by a DIFFERENT stream between when this finalize's
      // event was emitted (engine side) and when it arrives here (renderer
      // side). Without a check, a late `what_to_answer` finalize would
      // capture whatever id currently lives in the ref — and if a manual
      // chat submit had just installed its own placeholder, the byId
      // path in `finalizeStreamingByIntentMessages` would silently
      // overwrite the chat placeholder with the stale WTA payload (user
      // perceives "my chat message got eaten").
      //
      // Two layers:
      //   1. `shouldAcceptIntelligenceIpc` rejects a what_to_answer without
      //      words while a chat answer is open: nothing to add. One with words
      //      gets a card of its own below; the chat row is parked, not written.
      //   2. For any other intent mismatch (e.g. follow-up landing over a
      //      clarify placeholder), pass `null` for streamingMsgId so the
      //      finalize falls through to the by-intent search in
      //      `finalizeStreamingByIntentMessages`, which only updates
      //      isStreaming=true rows of the SAME intent. Cross-intent rows
      //      are left untouched.
      // A parked stream of this intent (another answer took the slot while it
      // was arriving) ends in its own row; the painting stream is not touched.
      if (streamingIntentRef.current !== intent && sealParkedStream(intent, text)) return;
      const activeStreamIntent = streamingIntentRef.current;
      const hasActiveOpenStream = streamingMsgIdRef.current != null;
      if (
        !shouldAcceptIntelligenceIpc({
          eventIntent: intent,
          activeStreamIntent,
          hasActiveOpenStream,
          hasText: Boolean(text),
        })
      ) {
        return;
      }
      const streamingMsgId =
        activeStreamIntent === intent ? streamingMsgIdRef.current : null;
      const bufferedText = streamingMsgId ? streamingTextRef.current : '';

      if (streamingMsgId && bufferedText) {
        const authoritativeText = text || bufferedText;
        // If the backend's authoritative finalText actually REWROTE the
        // answer (validate→repair, coding-answer cleanup, etc.) it is not
        // simply a longer/shorter version of the same prefix the user has
        // been watching stream in — continuing to paint toward it would
        // visibly rewrite text already read, not smoothly finish it. Commit
        // instantly in that case (and whenever the config is set to always
        // flush immediately on complete); otherwise defer to the reveal
        // ticker's own pace, per STREAM_RENDER_CONFIG.flushImmediatelyOnComplete
        // (default false) — the animation keeps draining at the same
        // deterministic rate all the way to the last character rather than
        // jumping to complete just because the provider did.
        const finalTextDiverges = Boolean(text) && text !== bufferedText;
        if (STREAM_RENDER_CONFIG.flushImmediatelyOnComplete || finalTextDiverges) {
          if (streamingRafRef.current !== null) {
            cancelAnimationFrame(streamingRafRef.current);
            streamingRafRef.current = null;
          }
          streamingNodeRef.current = null;
          streamingTextRef.current = '';
          streamingMsgIdRef.current = null;
          streamingIntentRef.current = null;
          streamingRenderModeRef.current = 'imperative';
          if (streamingCodeRafRef.current !== null) {
            cancelAnimationFrame(streamingCodeRafRef.current);
            streamingCodeRafRef.current = null;
          }
          pendingFinalizeRef.current = null;
          if (pendingFinalizeTimeoutRef.current !== null) {
            clearTimeout(pendingFinalizeTimeoutRef.current);
            pendingFinalizeTimeoutRef.current = null;
          }
          setMessages((prev) =>
            finalizeImperativeStreamMessages(prev, {
              msgId: streamingMsgId,
              intent,
              // The authoritative final text is the model's text as it was
              // written: a block that was repaired while it streamed is broken
              // again in it. Committed as is, the card fell back to "syntax
              // error" with its one automatic repair already spent.
              bufferedText: withDiagramRepairs(bufferedText),
              finalText: withDiagramRepairs(text),
            }),
          );
          return;
        }
        finalizeWhenRevealCaughtUp(streamingMsgId, intent, authoritativeText);
        return;
      }

      // A whole-payload answer is about to type out in the slot: a stream of
      // another intent still arriving there keeps its row instead of being
      // sealed mid-answer (its next token would otherwise open a new row).
      parkActiveStream(intent);
      flushToken();
      // No buffered token text for this intent — this answer arrived as one
      // complete IPC payload with no preceding token stream at all (e.g. the
      // manual-chat "started" placeholder → onIntelligenceManualResult path,
      // which has no per-token channel). Per the "always shown as typing"
      // requirement, replay it through the reveal ticker instead of writing
      // the full text into React state in one isStreaming:false commit — the
      // "pops in whole" bug. Empty text has nothing to replay; fall back to
      // the direct commit (matches the pre-existing behavior for that edge
      // case, and finalizeStreamingByIntentMessages's byId race-handling
      // comment above still applies to it).
      if (text) {
        typeOutCompleteAnswer(intent, text);
        return;
      }
      setMessages((prev) =>
        finalizeStreamingByIntentMessages(
          prev,
          intent,
          text,
          () => genMessageId(),
          streamingMsgId,
        ),
      );
    },
    [flushToken, typeOutCompleteAnswer, finalizeWhenRevealCaughtUp, sealParkedStream, parkActiveStream],
  );

  const pinAnswerPanel = useCallback(() => {
    answerPanelPinnedRef.current = true;
    setAnswerPanelPinned(true);
  }, []);
  pinAnswerPanelRef.current = pinAnswerPanel;

  const prepareIntelligenceStreamPlaceholder = useCallback(
    (intent: string) => {
      // An older answer of this same intent still parked is over: this press
      // replaces it. An answer of another intent still arriving in the slot
      // is parked rather than sealed after its first words.
      sealParkedStream(intent);
      parkActiveStream(intent);
      flushToken();
      tokenBufRef.current.intent = '';
      tokenBufRef.current.text = '';
      if (tokenBufRef.current.raf !== null) {
        cancelAnimationFrame(tokenBufRef.current.raf);
        tokenBufRef.current.raf = null;
      }
      // Only answers the user started open a placeholder (quick actions, the
      // What to Answer hotkey, main's manual start). Auto Answer streams in
      // through queueToken without one and keeps a held chat held (#723).
      resumeAutoScroll();
      const placeholderId = genMessageId();
      streamingMsgIdRef.current = placeholderId;
      // Settings › Overlay › "Keep the answer's start in view" (#854).
      answerStartHoldIdRef.current = getKeepAnswerStartInView() ? placeholderId : null;
      streamingIntentRef.current = intent;
      streamingTextRef.current = '';
      streamingNodeRef.current = null;
      streamingRenderModeRef.current = 'imperative';
      if (streamingRafRef.current !== null) {
        cancelAnimationFrame(streamingRafRef.current);
        streamingRafRef.current = null;
      }
      if (streamingCodeRafRef.current !== null) {
        cancelAnimationFrame(streamingCodeRafRef.current);
        streamingCodeRafRef.current = null;
      }
      pinAnswerPanel();
      setMessages((prev) =>
        // A parked answer's row stays open: it is still receiving its words.
        prepareIntelligenceStreamPlaceholderMessages(prev, intent, placeholderId, parkedRowIds(parkedStreamsRef.current)),
      );
      return placeholderId;
    },
    [flushToken, pinAnswerPanel, resumeAutoScroll, sealParkedStream, parkActiveStream],
  );

  // A quick action that failed before a single word arrived leaves its
  // "Thinking..." placeholder open, and the failure used to be posted under
  // it: a row that says it is thinking above a row that says why it is not.
  // The placeholder goes, the same way a discarded What to Answer row does.
  // Only the action's own placeholder, and only while it is still empty: an
  // answer that had begun is never thrown away here.
  const discardEmptyPlaceholder = useCallback((intent: string, rowId?: string) => {
    if (rowId !== undefined) {
      // Another press of the same kind has the open row by now (Define while a
      // Recap was being written): only this press's own row goes (2026-12-25).
      const openRowId = streamingIntentRef.current === intent ? streamingMsgIdRef.current : parkedRowIdFor(intent);
      if (openRowId !== rowId) {
        setMessages((prev) => dropEmptyRowMessages(prev, rowId));
        return;
      }
      // The press is over, so no more words come: the row is closed with those
      // it has. Left open it stayed "being written" for up to half a minute.
      if (streamingMsgIdRef.current === rowId && streamingTextRef.current !== '') {
        flushToken();
        return;
      }
    }
    // The action failed while parked (another answer held the slot): words it
    // had stay and its row is closed; a row with none is taken away.
    if (streamingIntentRef.current !== intent && parkedRowIdFor(intent) !== null) {
      if (parkedStreamsRef.current.get(intent)!.text) sealParkedStream(intent);
      else dropParkedStream(intent);
      return;
    }
    if (streamingIntentRef.current !== intent) {
      // Another action took the stream over before this one's first word. Its
      // placeholder closed this one's row as it was, with nothing in it.
      setMessages((prev) => dropSealedEmptyByIntentMessages(prev, intent));
      return;
    }
    if (streamingTextRef.current !== '') return;
    if (streamingNodeRef.current) streamingNodeRef.current.innerHTML = '';
    streamingNodeRef.current = null;
    streamingMsgIdRef.current = null;
    streamingIntentRef.current = null;
    streamingRenderModeRef.current = 'imperative';
    if (streamingRafRef.current !== null) {
      cancelAnimationFrame(streamingRafRef.current);
      streamingRafRef.current = null;
    }
    if (streamingCodeRafRef.current !== null) {
      cancelAnimationFrame(streamingCodeRafRef.current);
      streamingCodeRafRef.current = null;
    }
    setMessages((prev) => discardStreamingByIntentMessages(prev, intent));
  }, [flushToken, parkedRowIdFor, sealParkedStream, dropParkedStream]);

  // What to Answer and Brainstorm open rows of one intent, and Code Hint and
  // Auto Answer write under it too. So when one of those two presses comes to
  // nothing, the row IT opened is let go, by id and only while it is empty.
  // By intent, or without looking, that took the slot from whatever was being
  // written by then: that answer lost its words and went on in a second row
  // (2026-12-24). Returns whether the row has no words.
  const releaseEmptyAnswerRow = useCallback((rowId: string): boolean => {
    const parkedKey = parkedKeyOfRow(rowId);
    if (parkedKey) {
      if (parkedStreamsRef.current.get(parkedKey)!.text) return false;
      clearParkedStream(parkedKey);
      return true;
    }
    if (streamingMsgIdRef.current !== rowId) return true;
    if (streamingTextRef.current !== '') return false;
    if (streamingNodeRef.current) streamingNodeRef.current.innerHTML = '';
    streamingNodeRef.current = null;
    streamingMsgIdRef.current = null;
    streamingIntentRef.current = null;
    streamingRenderModeRef.current = 'imperative';
    eagerCodeExpansionHoldRef.current = false;
    if (streamingRafRef.current !== null) {
      cancelAnimationFrame(streamingRafRef.current);
      streamingRafRef.current = null;
    }
    if (streamingCodeRafRef.current !== null) {
      cancelAnimationFrame(streamingCodeRafRef.current);
      streamingCodeRafRef.current = null;
    }
    return true;
  }, [parkedRowIdFor, clearParkedStream]);

  // discardEmptyPlaceholder for those two: "Thinking" goes with the press.
  // The answer that press waited for ended, failed or was replaced: no more
  // words come, so its row is closed with those it has, or goes.
  const closeAnswerRow = useCallback((rowId: string) => {
    if (releaseEmptyAnswerRow(rowId)) setMessages((prev) => dropEmptyRowMessages(prev, rowId));
    else {
      const parkedKey = parkedKeyOfRow(rowId);
      if (!parkedKey || !sealParkedStream(parkedKey)) flushToken();
    }
  }, [releaseEmptyAnswerRow, parkedKeyOfRow, sealParkedStream, flushToken]);
  // The press's call returned, and every word of an answer is here by then: a
  // row still empty is one whose answer failed (its failure stands below), and
  // it stayed on "Thinking" for good (2026-12-25).
  const dropUnansweredRow = useCallback((rowId: string) => {
    if (releaseEmptyAnswerRow(rowId)) setMessages((prev) => dropEmptyRowMessages(prev, rowId));
  }, [releaseEmptyAnswerRow]);
  // Code hint's and Brainstorm's rows, for a failure the engine reports (onIntelligenceError).
  const namedAnswerRowRef = useRef({ code_hint: '', brainstorm: '' });
  // Words or the end of a phone question that has no card here: stopped,
  // replaced, or asked while a Direct answer was written. They opened a card
  // of their own that began in the middle of a sentence (2026-12-25).
  const isUntiedPhoneEvent = useCallback((event: unknown): boolean => {
    const { source, streamId } = (event ?? {}) as { source?: string; streamId?: number };
    return source === 'phone' && typeof streamId === 'number' && !chatRowByStreamRef.current.has(streamId);
  }, []);
  // A question's answer failed: its own card says so, wherever it is by now.
  const failChatRow = useCallback((rowId: string, failed: { text: string; failure: DirectAssistAnswerFailure }) => {
    if (sealParkedStream(boundChatKey(rowId), null, failed)) return;
    if (streamingMsgIdRef.current === rowId) {
      flushToken();
      releaseEmptyAnswerRow(rowId);
    }
    setMessages((prev) => {
      const row = prev.find((m) => m.id === rowId);
      if (row?.text?.trim()) return prev.map((m) => (m.id === rowId ? { ...m, isStreaming: false, failure: { ...failed.failure, partial: true } } : m));
      return finalizeOrRestoreParkedRow(prev, rowId, '', 'chat', failed);
    });
  }, [sealParkedStream, flushToken, releaseEmptyAnswerRow]);
  // An overlay or phone question's card with no words yet, its stream still running.
  const isWaitingChatRow = useCallback((rowId: string): boolean => {
    if (!desktopChatRowsRef.current.has(rowId)) return false;
    if (streamingMsgIdRef.current === rowId) return streamingTextRef.current === '';
    return parkedStreamsRef.current.get(boundChatKey(rowId))?.text === '';
  }, []);

  const displayMessages = useMemo(
    () => collapseConsecutiveDuplicateSystemMessages(messages),
    [messages],
  );
  // ──────────────────────────────────────────────────────────────────────────

  const applyRollingPartialPreview = useCallback((partialText: string) => {
    pendingRollingPartialRef.current = partialText;
    if (rollingPartialDebounceRef.current !== null) {
      clearTimeout(rollingPartialDebounceRef.current);
    }
    rollingPartialDebounceRef.current = setTimeout(() => {
      rollingPartialDebounceRef.current = null;
      const text = pendingRollingPartialRef.current;
      pendingRollingPartialRef.current = null;
      if (text == null) return;
      setRollingTranscript(rollingTranscriptWithPartial(rollingCommittedRef.current, text));
    }, 80);
  }, []);

  const flushRollingPartialPreview = useCallback(() => {
    if (rollingPartialDebounceRef.current !== null) {
      clearTimeout(rollingPartialDebounceRef.current);
      rollingPartialDebounceRef.current = null;
    }
    const text = pendingRollingPartialRef.current;
    pendingRollingPartialRef.current = null;
    if (text != null) {
      setRollingTranscript(rollingTranscriptWithPartial(rollingCommittedRef.current, text));
    }
  }, []);

  // Connect to Native Audio Backend — deps must NOT include isExpanded (see clarify effect).
  useEffect(() => {
    const cleanups: (() => void)[] = [];

    // Connection Status
    window.electronAPI
      .getNativeAudioStatus()
      .then((status) => {
        setIsConnected(status.connected);
      })
      .catch(() => setIsConnected(false));

    cleanups.push(
      window.electronAPI.onNativeAudioConnected(() => {
        setIsConnected(true);
      }),
    );
    cleanups.push(
      window.electronAPI.onNativeAudioDisconnected(() => {
        setIsConnected(false);
      }),
    );

    // Real-time Transcripts
    cleanups.push(
      window.electronAPI.onNativeAudioTranscript((transcript) => {
        // When Answer button is active, capture USER transcripts for voice input
        // Use ref to avoid stale closure issue
        if (isRecordingRef.current && transcript.speaker === 'user') {
          if (transcript.final) {
            // Accumulate final transcripts, collapsing STT overlap/re-transcription
            // races (RC5, docs/context-rebuild/03_LIVE_REPRO_FINDINGS.md item 4)
            // instead of blindly concatenating.
            //
            // The ref is the source of truth and is written SYNCHRONOUSLY, with
            // the state set from the same value. It used to be written inside
            // the setVoiceInput updater, which React runs lazily on the next
            // render — so a Stop press woken by notifyFinal() below snapshotted
            // the ref before React had applied the merge and still saw ''
            // (live-reproduced 2026-09-11 with an injected final: the waiter
            // resolved 'final' with voice "").
            const updated = mergeTranscriptChunks(voiceInputRef.current, transcript.text);
            voiceInputRef.current = updated;
            setVoiceInput(updated);
            setManualTranscript(''); // Clear partial preview
            manualTranscriptRef.current = '';
            // A Stop press may be waiting for exactly this chunk.
            answerTailWaiterRef.current!.notifyFinal();
          } else {
            // Show live partial transcript
            setManualTranscript(transcript.text);
            manualTranscriptRef.current = transcript.text;
          }
          return; // Don't add to messages while recording
        }

        // Ignore user mic transcripts when not recording
        // Only interviewer (system audio) transcripts should appear in chat
        if (transcript.speaker === 'user') {
          return; // Skip user mic input - only relevant when Answer button is active
        }

        // Only show interviewer (system audio) transcripts in rolling bar
        if (transcript.speaker !== 'interviewer') {
          return; // Safety check for any other speaker types
        }

        // Route to rolling transcript bar — partials debounced; finals commit immediately.
        if (!transcript.final) {
          if (!interviewerSpeakingRef.current) {
            interviewerSpeakingRef.current = true;
            setIsInterviewerSpeaking(true);
          }
          applyRollingPartialPreview(transcript.text);
          return;
        }

        // Off here and only here: a timer that switched it off once more, 3 s
        // later, did so in the middle of the next sentence, and nothing put it
        // back on until that one ended (2026-12-24).
        flushRollingPartialPreview();
        interviewerSpeakingRef.current = false;
        setIsInterviewerSpeaking(false);
        rollingCommittedRef.current = mergeRollingTranscriptFinal(rollingCommittedRef.current, transcript.text);
        setRollingTranscript(rollingCommittedRef.current);
      }),
    );

    // AI Suggestions from native audio (legacy)
    cleanups.push(
      window.electronAPI.onSuggestionProcessingStart(() => {
        if (activeDirectAssistRef.current) return;
        // A processing-start event is the only trustworthy boundary for a new
        // native legacy suggestion; revive after Direct's old generation was
        // tombstoned, never merely because the Direct reveal finished.
        legacyIntelligenceTombstonedRef.current = false;
        liveAnswerGenIdRef.current = null;
        setIsProcessing(true);
        setIsExpanded(true);
      }),
    );

    cleanups.push(
      window.electronAPI.onSuggestionGenerated((data) => {
        if (activeDirectAssistRef.current) return;
        if (legacyIntelligenceTombstonedRef.current) return;
        setIsProcessing(false);
        pinAnswerPanel();
        setMessages((prev) => [
          ...prev,
          {
            id: genMessageId(),
            role: 'system',
            text: data.suggestion,
          },
        ]);
      }),
    );

    cleanups.push(
      window.electronAPI.onSuggestionError((err) => {
        if (activeDirectAssistRef.current) return;
        if (legacyIntelligenceTombstonedRef.current) return;
        setIsProcessing(false);
        setMessages((prev) => [
          ...prev,
          {
            id: genMessageId(),
            role: 'system',
            ...failedLine(err.error),
          },
        ]);
      }),
    );

    // A live answer can start while the one before it, already whole, is still being
    // typed out: the second of two questions in a row. Only a press opens a row of its
    // own; an Auto Answer's words went on in the finished answer's row, and its final
    // text then replaced that answer (2026-12-25). A parked answer is of one generation
    // too: a newer one ends it. Same rule as a parked chat answer's stream id.
    const makeRoomForLiveAnswer = (generationBefore: number | null, generationId: unknown) => {
      // Words of a run in the row of a Code hint or Brainstorm, whose own words carry
      // its name: that press still waits for its screenshot, or was replaced.
      const liveRow = typeof generationId === 'number' ? liveAnswerRowId() : null;
      if (liveRow && Object.values(namedAnswerRowRef.current).includes(liveRow)) parkOlderLiveAnswerRef.current();
      sealOlderLiveAnswers();
      if (typeof generationId !== 'number') return;
      const parked = parkedStreamsRef.current.get('what_to_answer');
      if (parked && parked.streamId == null) parked.streamId = generationId;
      else if (parked && parked.streamId !== generationId) sealParkedStream('what_to_answer');
      if (generationId !== generationBefore && streamingIntentRef.current === 'what_to_answer' && streamingTextRef.current) flushToken();
    };
    // A Code hint or Brainstorm that waited for its screenshot is being answered: the engine
    // has replaced the run that wrote a card of its own meanwhile. That card keeps the words it
    // showed, like one written before the press. One late word of it cut the hint off for good,
    // and its discard took the card away (2026-12-25).
    const closeReplacedLiveRun = () => {
      endedLiveAnswersRef.current = Math.max(endedLiveAnswersRef.current, newestLiveGenIdRef.current);
      if (streamingIntentRef.current === 'what_to_answer' && streamingTextRef.current && liveAnswerGenIdRef.current != null) flushToken();
    };
    const namedPressStarts = (olderKey: string, generationId: unknown) => {
      if (generationId == null && !parkedStreamsRef.current.get(olderKey)?.text) closeReplacedLiveRun();
    };
    // Words of an answer that a later press parked, and its end, go into its own card. False for any other.
    const writeOlderLiveAnswer = (item: { token: string; question?: string; generationId?: number }): boolean => {
      const olderKey = olderLiveKeyOf(item);
      if (!olderKey) return false;
      isRetiredLiveAnswer(item.generationId);
      namedPressStarts(olderKey, item.generationId);
      queueToken(olderKey, item.token);
      return true;
    };
    const endOlderLiveAnswer = (data: { answer: string; question?: string; generationId?: number; stopReason?: string }): boolean => {
      const olderKey = olderLiveKeyOf(data);
      if (!olderKey) return false;
      const { answer, generationId, stopReason } = data;
      isRetiredLiveAnswer(generationId);
      namedPressStarts(olderKey, generationId);
      const rowId = parkedStreamsRef.current.get(olderKey)!.msgId;
      const ownStop = liveAnswerStopFailure(stopReason);
      if (ownStop) setMessages((prev) => prev.map((m) => (m.id === rowId ? { ...m, failure: ownStop } : m)));
      sealParkedStream(olderKey, answer);
      takeBackWhatToSayNotice(answer);
      if (generationId != null) finishedLiveAnswerRef.current = { generationId, rowId };
      return true;
    };

    cleanups.push(
      window.electronAPI.onIntelligenceSuggestedAnswerToken((data) => {
        if (activeDirectAssistRef.current) return;
        if (legacyIntelligenceTombstonedRef.current) return;
        pinAnswerPanel();
        // Coaching now arrives via onIntelligenceNegotiationCoaching only —
        // sentinel detection on this stream has been removed.
        queueToken('what_to_answer', data.token);
      }),
    );

    cleanups.push(
      window.electronAPI.onIntelligenceSuggestedAnswer((data) => {
        if (endOlderLiveAnswer(data)) return;
        const named = kindOfNamedLiveAnswer(data);
        if (named) {
          if (!showsNamedLiveAnswer(named)) return;
        } else {
          const retired = isRetiredLiveAnswer((data as { generationId?: number }).generationId);
          if (activeDirectAssistRef.current) return;
          if (retired) return;
        }
        // Phase 4 defense-in-depth (forensic-report §6b): drop a final answer
        // belonging to a generation that's already been superseded by a newer
        // one — same supersession guard the streaming token path applies via
        // resolveLiveAnswerBatch. Id-less final answers (legacy answerLLM,
        // code-hint, brainstorm) are always accepted.
        const generationId = (data as { generationId?: number }).generationId;
        const generationBefore = liveAnswerGenIdRef.current;
        const decision = resolveLiveAnswerBatch(generationBefore, generationId);
        liveAnswerGenIdRef.current = decision.activeId;
        if (!decision.accept) return;
        makeRoomForLiveAnswer(generationBefore, generationId);
        takeBackWhatToSayNotice(data.answer);
        // Staleness bound (2026-07-31): generation supersession is WTA-relative
        // only, so a slow generation stays "current" through manual turns and
        // mode switches — a minutes-old answer then appears with nothing saying
        // which question it answers (the live "late CGPA answer"). Old finals
        // are labelled with their question instead of dropped: the answer may
        // still be wanted, but it must not read as a reply to the latest turn.
        const emittedAt = (data as { emittedAt?: number }).emittedAt;
        const STALE_ANSWER_MS = 30_000;
        const isStale = typeof emittedAt === 'number' && Date.now() - emittedAt > STALE_ANSWER_MS;
        setIsProcessing(false);
        pinAnswerPanel();
        // An answer Natively stopped itself says so under the text (2026-10-04),
        // like a typed one. Attached to the live row before the finalize, which
        // keeps the row's other fields.
        // Since 2026-11-13 also a provider that broke off mid-answer (F-ACC-01).
        const ownStop = liveAnswerStopFailure((data as { stopReason?: string }).stopReason);
        const liveRowId = liveAnswerRowId();
        if (ownStop && liveRowId != null) {
          setMessages((prev) => prev.map((m) => (m.id === liveRowId ? { ...m, failure: ownStop } : m)));
        }
        const answerText = labelLateAnswer(liveRowId, isStale ? data.question : undefined, data.answer);
        finalizeStreamingByIntent('what_to_answer', answerText);
        // Its card, for the result of its code check. An answer that arrived whole got its card just now.
        const rowId = liveRowId ?? liveAnswerRowId();
        finishedLiveAnswerRef.current = rowId != null && generationId != null ? { generationId, rowId } : null;
      }),
    );

    // Orphaned-scaffold fix: a WTA stream that showed a coding scaffold ended
    // with no final answer (superseded / declined / errored). Drop the open
    // scaffold row so the user never sees a permanent "Working on…" card.
    // Clear streaming refs FIRST (same ordering rationale as the null-feedback
    // path) so a late token batch can't append onto a row we're removing.
    cleanups.push(
      window.electronAPI.onIntelligenceSuggestedAnswerDiscard?.((data) => {
        if (activeDirectAssistRef.current) return;
        if (legacyIntelligenceTombstonedRef.current) return;
        // The answer a press replaced, or Stop ended: its row is closed, and
        // the open one belongs to the press.
        const olderKey = typeof data?.generationId === 'number' ? olderLiveKeyOf(data) : null;
        if (olderKey) {
          if (parkedStreamsRef.current.get(olderKey)!.text) sealParkedStream(olderKey);
          return;
        }
        if (typeof data?.generationId === 'number' && data.generationId <= endedLiveAnswersRef.current) return;
        // A late discard from a replaced run must not clear the newer answer's
        // row: the row is found by intent, not by generation (F-CTX-09).
        if (!shouldApplyLiveAnswerDiscard(liveAnswerGenIdRef.current, data?.generationId)) return;
        // A parked What to Answer (another answer took the slot while it was
        // arriving) ends only its own row; the painting answer is untouched.
        // Words it already showed stay, closed as they stand: before parking,
        // the other answer taking over sealed this row, and a discard never
        // removed it (review 2026-12-13). Only an empty one is removed.
        if (streamingIntentRef.current !== 'what_to_answer' && parkedStreamsRef.current.has('what_to_answer')) {
          if (parkedStreamsRef.current.get('what_to_answer')!.text.trim()) sealParkedStream('what_to_answer');
          else dropParkedStream('what_to_answer');
          return;
        }
        // Its words stand in a card of their own, above or below a press that waited: they stay.
        // Another Auto Answer in its place takes them away, as always.
        if (data?.reason === 'superseded' && !data.byAutoAnswer && streamingTextRef.current.trim() && isNamedPressWaiting()) return closeReplacedLiveRun();
        // A restart (#774) is still answering the same press: keep Thinking up
        // until its first words. The press's own finally clears it either way.
        if (!liveAnswerDiscardKeepsThinking(data?.reason)) setIsProcessing(false);
        if (streamingNodeRef.current) streamingNodeRef.current.innerHTML = '';
        streamingNodeRef.current = null;
        streamingTextRef.current = '';
        streamingMsgIdRef.current = null;
        streamingIntentRef.current = null;
        streamingRenderModeRef.current = 'imperative';
        eagerCodeExpansionHoldRef.current = false;
        if (streamingRafRef.current !== null) {
          cancelAnimationFrame(streamingRafRef.current);
          streamingRafRef.current = null;
        }
        if (streamingCodeRafRef.current !== null) {
          cancelAnimationFrame(streamingCodeRafRef.current);
          streamingCodeRafRef.current = null;
        }
        setMessages((prev) => discardStreamingByIntentMessages(prev, 'what_to_answer'));
      }) ?? (() => {}),
    );

    // Verified code execution ("Verify coding answers"): a ✓ badge when the
    // shown code passed its test cases; when it failed and a re-verified fix was
    // produced, the fix REPLACES the wrong answer in its own card (same format),
    // so the compact overlay doesn't grow and the user ends on the correct code.
    // Each result goes to the card it is about (codeCheckResult.mjs): a question
    // of the overlay says its card's id, a live answer its generation.
    const codeCheckRow = (data: { generationId?: number; clientRequestId?: string }) => data.clientRequestId
      ?? (data.generationId != null && data.generationId === finishedLiveAnswerRef.current?.generationId ? finishedLiveAnswerRef.current.rowId : null);
    cleanups.push(
      window.electronAPI.onIntelligenceCodeVerified?.((data) => {
        const rowId = codeCheckRow(data);
        if (rowId == null) return;
        setCodeChecks((prev) => [...prev, { rowId, change: { codeVerified: { passed: data.passed, total: data.total, language: data.language } } }]);
      }) ?? (() => {}),
    );
    cleanups.push(
      window.electronAPI.onIntelligenceCodeCorrection?.((data) => {
        const rowId = codeCheckRow(data);
        if (rowId == null) return;
        setCodeChecks((prev) => [...prev, { rowId, change: {
          text: data.answer,
          isCode: true,
          isCorrection: true,
          correctionNote: data.note,
          codeVerified: data.reVerified ? { passed: 1, total: 1, language: 'verified' } : undefined,
        } }]);
      }) ?? (() => {}),
    );

    // Sprint 9: time-batched token channel — single subscription that
    // unrolls a kind-tagged items array onto the existing queueToken path.
    // The 5 per-token channels (intelligence-suggested-answer-token,
    // intelligence-refined-answer-token, etc.) are no longer being sent
    // by main.ts for these streams — their handlers above are now inert
    // safety nets and only fire if some other code path emits them.
    cleanups.push(
      window.electronAPI.onIntelligenceTokenBatch((data) => {
        const { kind } = data;
        const items = data.items?.filter((it) => {
          if (kind === 'suggested_answer' && writeOlderLiveAnswer(it)) return false;
          const press = kind === 'suggested_answer' ? kindOfNamedLiveAnswer(it) : null;
          if (press) return showsNamedLiveAnswer(press);
          if (kind !== 'suggested_answer') return showsAnswerOf(kind === 'refined_answer' ? it.intent : kind);
          const retired = isRetiredLiveAnswer(it.generationId);
          if (activeDirectAssistRef.current) return false;
          return !retired;
        });
        if (!items || items.length === 0) return;
        if (kind === 'suggested_answer') {
          pinAnswerPanel();
          for (const it of items) {
            // #3 (full): drop tokens belonging to a superseded live answer so a
            // stale batch (already queued in main when a newer answer started)
            // can't merge into the new same-intent ('what_to_answer') bubble.
            // id-less items (code-hint/brainstorm/older builds) are always kept.
            const generationId = (it as any).generationId;
            const generationBefore = liveAnswerGenIdRef.current;
            const decision = resolveLiveAnswerBatch(generationBefore, generationId);
            liveAnswerGenIdRef.current = decision.activeId;
            if (!decision.accept) continue;
            makeRoomForLiveAnswer(generationBefore, generationId);
            queueToken('what_to_answer', (it as any).token);
          }
        } else if (kind === 'refined_answer') {
          for (const it of items) queueToken((it as any).intent, (it as any).token);
        } else if (kind === 'recap') {
          for (const it of items) queueToken('recap', (it as any).token);
        } else if (kind === 'clarify') {
          for (const it of items) queueToken('clarify', (it as any).token);
        } else if (kind === 'follow_up_questions') {
          for (const it of items) queueToken('follow_up_questions', (it as any).token);
        }
      }),
    );

    // Sprint 7: dedicated negotiation-coaching channel.
    // The engine now intercepts the coaching sentinel server-side and
    // emits this event INSTEAD of suggested_answer / suggested_answer_token.
    // Renderer no longer needs JSON.parse-per-token detection (the
    // existing prefix-gated detection paths above are kept as defense-
    // in-depth — they are inert because the engine never sends sentinel
    // tokens through suggested_answer anymore).
    cleanups.push(
      window.electronAPI.onIntelligenceNegotiationCoaching((data) => {
        if (activeDirectAssistRef.current) return;
        // The question it answers (one asked on the phone, mostly) has a row
        // waiting for words that will not come: the card goes there.
        const askedRowId = [phoneChatRef.current?.msgId, newestChatRowRef.current].find((id) => id != null && isWaitingChatRow(id));
        if (askedRowId) {
          if (streamingMsgIdRef.current === askedRowId) releaseEmptyAnswerRow(askedRowId);
          else clearParkedStream(boundChatKey(askedRowId));
          if (streamingMsgIdRef.current === null) setIsProcessing(false);
          setMessages((prev) => prev.map((m) => (m.id === askedRowId
            ? { ...m, isStreaming: false, isNegotiationCoaching: true, negotiationCoachingData: data.payload }
            : m)));
          return;
        }
        // The What to Answer this coaching replaces was parked (another answer
        // holds the slot): its own row becomes the card, and the answer still
        // painting is not flushed.
        // (The same for one still without a word when Code hint or Brainstorm was pressed.)
        const olderRun = olderLiveKey(null);
        const parkedWtaKey = parkedStreamsRef.current.get(olderRun)?.text === '' ? olderRun
          : streamingIntentRef.current !== 'what_to_answer' ? 'what_to_answer' : null;
        const parkedWtaId = parkedWtaKey && parkedRowIdFor(parkedWtaKey);
        if (parkedWtaKey && parkedWtaId) {
          clearParkedStream(parkedWtaKey);
          if (streamingMsgIdRef.current === null) setIsProcessing(false);
          setMessages((prev) => prev.map((m) => (m.id === parkedWtaId
            ? { ...m, text: '', isStreaming: false, isNegotiationCoaching: true, negotiationCoachingData: data.payload }
            : m)));
          return;
        }
        // Flush any pending streamed tokens before swapping the streaming
        // row to a coaching card; otherwise rAF-buffered text would be
        // appended onto the card row's empty text after this setMessages.
        flushToken();
        setIsProcessing(false);
        const coaching = data.payload;
        setMessages((prev) => {
          const lastMsg = prev[prev.length - 1];
          // If a what_to_answer streaming row is in flight, replace it
          // with the coaching card so the user doesn't see two bubbles.
          if (lastMsg && lastMsg.isStreaming && lastMsg.intent === 'what_to_answer') {
            const updated = [...prev];
            updated[prev.length - 1] = {
              ...lastMsg,
              text: '',
              isStreaming: false,
              isNegotiationCoaching: true,
              negotiationCoachingData: coaching,
            };
            return updated;
          }
          return [
            ...prev,
            {
              id: genMessageId(),
              role: 'system',
              text: '',
              intent: 'what_to_answer',
              isNegotiationCoaching: true,
              negotiationCoachingData: coaching,
            },
          ];
        });
      }),
    );

    // STREAMING: Refinement
    cleanups.push(
      window.electronAPI.onIntelligenceRefinedAnswerToken((data) => {
        if (activeDirectAssistRef.current) return;
        // PERF: rAF-coalesce per-token state updates.
        queueToken(data.intent, data.token);
      }),
    );

    cleanups.push(
      window.electronAPI.onIntelligenceRefinedAnswer((data) => {
        if (!showsAnswerOf(data.intent)) return;
        setIsProcessing(false);
        finalizeStreamingByIntent(data.intent, data.answer);
      }),
    );

    // STREAMING: Recap
    cleanups.push(
      window.electronAPI.onIntelligenceRecapToken((data) => {
        if (activeDirectAssistRef.current) return;
        queueToken('recap', data.token);
      }),
    );

    cleanups.push(
      window.electronAPI.onIntelligenceRecap((data) => {
        if (!showsAnswerOf('recap')) return;
        setIsProcessing(false);
        finalizeStreamingByIntent('recap', data.summary);
      }),
    );

    // STREAMING: Follow-Up Questions (Rendered as message? Or specific UI?)
    // Currently interface typically renders follow-up Qs as a message or button update.
    // Let's assume message for now based on existing 'follow_up_questions_update' handling
    // But wait, existing handle just sets state?
    // Let's check how 'follow_up_questions_update' was handled.
    // It was handled separate locally in this component maybe?
    // Ah, I need to see the existing listener for 'onIntelligenceFollowUpQuestionsUpdate'

    // Let's implemented token streaming for it anyway, likely it updates a message bubble
    // OR it might update a specialized "Suggested Questions" area.
    // Assuming it's a message for consistency with "Copilot" approach.

    cleanups.push(
      window.electronAPI.onIntelligenceFollowUpQuestionsToken((data) => {
        if (activeDirectAssistRef.current) return;
        queueToken('follow_up_questions', data.token);
      }),
    );

    cleanups.push(
      window.electronAPI.onIntelligenceFollowUpQuestionsUpdate((data) => {
        if (!showsAnswerOf('follow_up_questions')) return;
        setIsProcessing(false);
        finalizeStreamingByIntent('follow_up_questions', data.questions);
      }),
    );

    cleanups.push(
      window.electronAPI.onIntelligenceClarify((data) => {
        if (!showsAnswerOf('clarify')) return;
        setIsProcessing(false);
        finalizeStreamingByIntent('clarify', data.clarification);
      }),
    );

    cleanups.push(
      window.electronAPI.onIntelligenceManualStarted(() => {
        if (activeDirectAssistRef.current) return;
        setIsExpanded(true);
        setIsProcessing(true);
        prepareIntelligenceStreamPlaceholder('chat');
      }),
    );

    cleanups.push(
      window.electronAPI.onIntelligenceManualResult((data) => {
        if (activeDirectAssistRef.current) return;
        setIsProcessing(false);
        // The answer is the answer: no emoji-and-"Answer:" label in front of it.
        finalizeStreamingByIntent('chat', data.answer);
      }),
    );

    cleanups.push(
      window.electronAPI.onIntelligenceError((data) => {
        // Said for a press the user is waiting for, also beside a Direct
        // answer; not for one that was stopped or replaced (2026-12-25).
        const presses = pressesOfErrorMode(data.mode, overlayActionInFlightRef.current);
        if (!showsForPresses(presses, mutedPressesRef.current, !activeDirectAssistRef.current)) return;
        setIsProcessing(false);
        // The engine's mode is the placeholder's intent for these three.
        if (data.mode === 'clarify' || data.mode === 'recap' || data.mode === 'follow_up_questions') {
          // Failed after its first words: they stay, and the row is closed
          // (no finished answer is coming to close it). flushToken leaves a
          // row with no words alone, and that one is taken away.
          if (streamingIntentRef.current === data.mode) flushToken();
          discardEmptyPlaceholder(data.mode);
        }
        // The same for Brainstorm, whose row is found by id: "Thinking" stayed
        // up above the failure (2026-12-24).
        if (data.mode === 'brainstorm' || data.mode === 'code_hint') closeAnswerRow(namedAnswerRowRef.current[data.mode]);
        // A follow-up's placeholder is named for its refinement ('shorten',
        // 'rephrase', ...), not for the engine's 'follow_up' mode: it is the
        // live stream's intent while that refinement is in flight.
        const refining = streamingIntentRef.current;
        if (data.mode === 'follow_up' && refining && overlayActionInFlightRef.current.has(`follow_up:${refining}`)) {
          flushToken();
          discardEmptyPlaceholder(refining);
        }
        // What to Answer sometimes words its own failure: for a provider
        // failure the engine follows this event with a sentence as the answer.
        // The notice is posted regardless, so a failure is never silent, and
        // marked so that sentence can take it back (onIntelligenceSuggestedAnswer)
        // rather than say the same thing twice.
        setMessages((prev) => [
          ...prev,
          {
            id: genMessageId(),
            role: 'system',
            ...failedLine(data.error),
            ...(data.mode === 'what_to_say' ? { intent: WHAT_TO_SAY_ERROR_INTENT } : {}),
          },
        ]);
      }),
    );
    return () => {
      if (rollingPartialDebounceRef.current !== null) {
        clearTimeout(rollingPartialDebounceRef.current);
        rollingPartialDebounceRef.current = null;
      }
      cleanups.forEach((fn) => fn());
    };
  }, [queueToken, flushToken, applyRollingPartialPreview, flushRollingPartialPreview, pinAnswerPanel, finalizeStreamingByIntent, prepareIntelligenceStreamPlaceholder]);

  // Stable mount-only effect for screenshot listeners.
  // These MUST NOT be inside the [isExpanded] effect — when a screenshot is
  // taken, `switchToOverlay` fires `ensure-expanded` which can flip isExpanded
  // from false→true, triggering the [isExpanded] effect cleanup. If `screenshot-taken`
  // arrives during that teardown gap the event is silently dropped (same issue
  // as clarify streaming listeners below). handleScreenshotAttach only uses stable
  // useState setters so a mount-only closure is safe here.
  useEffect(() => {
    const cleanupTaken = window.electronAPI.onScreenshotTaken(handleScreenshotAttach);
    const cleanupAttached = window.electronAPI.onScreenshotAttached?.(handleScreenshotAttach);
    return () => {
      cleanupTaken?.();
      cleanupAttached?.();
    };
  }, []);

  // Phone Mirror shows this tray too. The tray is only ever changed here, so
  // the whole list is reported on every change (added, removed, cleared, sent),
  // including the empty one on mount, which clears a tray left by a reload.
  useEffect(() => {
    attachedContextRef.current = attachedContext;
    const known = phoneShotPathsRef.current;
    for (const shot of attachedContext) {
      known.delete(shot.preview);
      known.set(shot.preview, shot.path);
    }
    while (known.size > 20) known.delete(known.keys().next().value as string);
    window.electronAPI?.phoneMirrorSetAttachments?.(
      attachedContext.map(({ path, preview }) => ({ path, preview })),
    );
  }, [attachedContext]);

  // Phone Mirror's Speak chip toggles this recording, so the phone shows it
  // too: Stop while recording, Speak again once it ends. Reported on every
  // change, including the false on mount, which clears one left by a reload.
  useEffect(() => {
    window.electronAPI?.phoneMirrorSetRecording?.(isManualRecording);
  }, [isManualRecording]);

  // The phone took one off its tray (it shows this tray), so it leaves here.
  useEffect(() => {
    return window.electronAPI?.onPhoneMirrorDetach?.(({ path }) => {
      setAttachedContext((prev) => prev.filter((shot) => shot.path !== path));
    });
  }, []);

  // ...and, like the question card here, the screenshots a question was sent
  // with. Only the newest cards can be new; main ignores screenshots the tray
  // never held (a card restored after a reload, say).
  useEffect(() => {
    const reported = phoneSentShotCardsRef.current;
    for (const msg of messages.slice(-8)) {
      if (msg.role !== 'user' || !msg.hasScreenshot || reported.has(msg.id)) continue;
      reported.add(msg.id);
      const previews = msg.screenshotPreviews?.length
        ? msg.screenshotPreviews
        : msg.screenshotPreview
          ? [msg.screenshotPreview]
          : [];
      const paths = previews
        .map((preview) => phoneShotPathsRef.current.get(preview))
        .filter((path): path is string => !!path);
      if (paths.length) window.electronAPI?.phoneMirrorImagesSent?.(msg.id, paths);
    }
  }, [messages]);

  // Quick Actions - Updated to use new Intelligence APIs

  // Labels for synthetic "question card" bubbles shown before a hotkey/button
  // answer. Keyed by action identity (the same string passed to
  // tryBeginOverlayAction), NOT by the intent string passed to
  // prepareIntelligenceStreamPlaceholder — those two diverge for brainstorm
  // (placeholder intent 'what_to_answer') and code_hint (no placeholder call
  // at all). Hardcoded English, matching existing precedent in this file (the
  // 3 screenshot-branch strings below are not run through useT()).
  // When the user last touched the overlay (a click or a key), and the touch
  // before that one: the press of What did I miss? is itself a touch, so it
  // reads `previous`.
  const lastOverlayTouchRef = useRef<{ last: number | null; previous: number | null }>({ last: null, previous: null });
  useEffect(() => {
    const note = () => {
      const r = lastOverlayTouchRef.current;
      r.previous = r.last;
      r.last = Date.now();
    };
    window.addEventListener('pointerdown', note, true);
    window.addEventListener('keydown', note, true);
    return () => {
      window.removeEventListener('pointerdown', note, true);
      window.removeEventListener('keydown', note, true);
    };
  }, []);

  const QUICK_ACTION_LABELS: Record<string, string> = {
    what_to_say: 'What should I say?',
    recap: 'Recap',
    follow_up_questions: 'Follow-up questions',
    clarify: 'Clarify',
    code_hint: 'Code hint',
    brainstorm: 'Brainstorm',
    'follow_up:shorten': 'Shorten',
    'follow_up:rephrase': 'Rephrase',
    'live:catch_me_up': 'What did I miss?',
    'live:define': 'Define',
    'live:follow_up_questions': 'Follow-up questions',
    'live:sound_smart': 'Sound smart',
  };

  const handleWhatToSay = async (promptInstruction?: string | React.MouseEvent) => {
    // Timing: the moment this request was accepted (content-free; see diagramTimings).
    diagramRequestAtRef.current = performance.now();
    warmDiagramRendererOnIdle();
    if (!tryBeginOverlayAction('what_to_say')) {
      // The press was blocked because a prior 'what_to_say' is still streaming.
      // Surface a brief hint instead of silently doing nothing, so a blocked
      // press is never indistinguishable from a crash / dead hotkey.
      postChatHint('what_to_say');
      return;
    }
    waitingPressesRef.current.add('what_to_say');
    const dynamicPromptInstruction =
      typeof promptInstruction === 'string' ? promptInstruction : undefined;
    setIsExpanded(true);
    setIsProcessing(true);
    // ⌘H then ⌘Enter in one motion: wait for a screenshot still capturing.
    const lateShots = await pendingShotsRef.current.settle();
    if (mutedPressesRef.current.has('what_to_say')) {
      // Stopped during the wait: nothing is asked, and the screenshot waits in the tray.
      setAttachedContext((prev) => lateShots.reduce((tray, shot) => addAttachment(tray, shot), prev));
      endOverlayAction('what_to_say');
      return;
    }
    // Capture and clear attached image context.
    // Also merge in any screenshot from the capture-and-process shortcut that
    // arrived via pendingCaptureRef before the React state flush (React 18 fix).
    const pending = pendingCaptureRef.current;
    // The question card's id — kept so the "Page attached" line can be stamped
    // onto it below, once we know whether captured page context was consumed.
    const questionCardId = genMessageId();
    let currentAttachments = attachedContext;
    if (pending && !currentAttachments.some((s) => s.path === pending.path)) {
      currentAttachments = addAttachment(currentAttachments, pending);
    }
    for (const shot of lateShots) currentAttachments = addAttachment(currentAttachments, shot);

    if (currentAttachments.length > 0) {
      setAttachedContext([]);
      const promptText = resolveScreenshotPromptText();
      // Show the attached image in chat FIRST: question card must appear before AI response
      setMessages((prev) => [
        ...prev,
        {
          id: questionCardId,
          role: 'user',
          text: promptText,
          hasScreenshot: true,
          screenshotPreview: currentAttachments[0].preview,
          screenshotPreviews: currentAttachments.map((a) => a.preview).filter(Boolean),
        },
      ]);
      // Scroll to bottom when user sends message
      scrollToLatest();
    } else {
      // No screenshot attached — still show a question card so the answer
      // never appears with no preceding "question" bubble.
      setMessages((prev) => [
        ...prev,
        { id: questionCardId, role: 'user', text: QUICK_ACTION_LABELS.what_to_say, isQuickActionLabel: true },
      ]);
    }

    // Create AI response placeholder AFTER user message so thinking dots + response
    // appear BELOW the question card (not above it)
    let answerRowId = '';
    if (!directAssistEnabled) {
      startLiveAnswerPress('what_to_say');
      answerRowId = prepareIntelligenceStreamPlaceholder('what_to_answer');
    }
    analytics.trackCommandExecuted('what_to_say');

    try {
      if (directAssistEnabled) {
        // Direct screenshot requests never trigger automatic page capture. A
        // deliberate, already-captured page is still consumed once and can ride
        // alongside the image because the user explicitly attached both.
        const directPageContext = consumeDirectPageContext();
        if (directPageContext) {
          setMessages((prev) => prev.map((message) =>
            message.id === questionCardId
              ? {
                  ...message,
                  pageContext: {
                    title: directPageContext.title,
                    url: directPageContext.url,
                  },
                }
              : message,
          ));
        }
        // The rolling bar is already capped at 8 KiB. Keep the latest few STT
        // segments so a question split by punctuation/finalization stays intact,
        // while older meeting discussion cannot become the primary request.
        const directTranscriptSnapshot = pendingRollingPartialRef.current
          ? rollingTranscriptWithPartial(rollingCommittedRef.current, pendingRollingPartialRef.current)
          : rollingTranscript;
        const interviewerRequest = directTranscriptSnapshot
          .split('  ·  ')
          .slice(-4)
          .join('  ·  ')
          .trim()
          .slice(-8192);
        const customPrompt = getScreenshotPresetPrompt();
        const hasScreenshots = currentAttachments.length > 0;
        const directWhatToSayPayload = buildDirectWhatToSayPayload({
          interviewerRequest,
          dynamicPromptInstruction,
          hasScreenshots,
          customScreenshotPrompt: customPrompt || undefined,
        });
        await beginDirectAssist({
          source: directWhatToSayPayload.source,
          currentRequest: directWhatToSayPayload.currentRequest,
          imagePaths: currentAttachments.map((attachment) => attachment.path),
          pageContext: directPageContext,
          // When a screenshot is the request surface, retain STT provenance as a
          // separate untrusted field so main can enforce transcript scope instead
          // of disguising meeting audio as typed text.
          transcript: directWhatToSayPayload.transcript,
          userMessageId: questionCardId,
        });
        return;
      }

      // Smart Browser Context v2 — just-in-time auto-attach. If NO manual context
      // is already captured, ask the extension for the best auto context (it only
      // attaches a high-confidence coding page; sensitive/unknown pages are
      // skipped). Manual context ALWAYS wins: we only run this when lastCapturedDOM
      // is empty, and the request resolves quickly with attached:false when there
      // is nothing to attach, so the answer is never blocked. The captured DOM (if
      // any) arrives via onDomContextReceived → window.lastCapturedDOM, which we
      // re-read below — reusing the proven domContext seam.
      // One-motion ⌘Y→Enter: if a manual capture is IN FLIGHT (⌘Y pressed a
      // beat ago, /dom not yet delivered), wait for it — up to the desktop's
      // own capture timeout — instead of racing past it. Delivery or the
      // fallback notice clears the pending flag and ends the wait early.
      const pendingAt = pendingPageCaptureAtRef.current;
      if (pendingAt && Date.now() - pendingAt < 5000) {
        const waitDeadline = Date.now() + 3000;
        while (
          pendingPageCaptureAtRef.current
          && Date.now() < waitDeadline
          && !(typeof (window as any).lastCapturedDOM === 'string' && (window as any).lastCapturedDOM.trim().length > 0)
        ) {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      const hasManualContext =
        typeof (window as any).lastCapturedDOM === 'string' &&
        (window as any).lastCapturedDOM.trim().length > 0;
      // Screenshot wins over AUTOMATIC page capture (2026-08-19): a screenshot
      // is the user deliberately pointing at something; the auto-attach is a
      // guess about the active browser tab. When both would ride the same
      // request they can describe DIFFERENT content (screenshot of app A,
      // active tab B) and always double-bill the same page when they agree —
      // so with screenshots attached, skip the auto request entirely. Manual
      // ⌘/Ctrl+Shift+Y captures are just as deliberate as a screenshot and
      // still attach alongside (hasManualContext path unchanged).
      if (!hasManualContext && currentAttachments.length === 0) {
        try {
          await window.electronAPI.phoneMirrorRequestAutoContext?.();
        } catch {
          /* auto-context is best-effort — never block the answer */
        }
      }
      // Stopped while the page was awaited: nothing is asked (Stop closed the
      // row), and a page that came stays attached for the next question.
      if (mutedPressesRef.current.has('what_to_say')) return;
      if (!takesItsTurn('what_to_say')) {
        dropUnansweredRow(answerRowId); // it never ran: words in its row are an Auto Answer's, still being written
        return;
      }

      // Safe to read synchronously right after the await above: the extension's
      // SW awaits the /dom POST (which fires the `dom-context-received` IPC →
      // sets window.lastCapturedDOM) BEFORE it emits the `done` ack that resolves
      // phoneMirrorRequestAutoContext(). So by here, an auto-captured DOM has
      // already landed — no extra settle delay needed.
      const rawDomContext = (window as any).lastCapturedDOM;
      const domContext =
        typeof rawDomContext === 'string' && rawDomContext.trim().length > 0
          ? rawDomContext.substring(0, DOM_CONTEXT_MAX_CHARS)
          : undefined;

      // The structured envelope (if any) that arrived with this capture. Consumed
      // once, alongside the legacy string, then cleared.
      const domContextEnvelope = domContext ? capturedEnvelopeRef.current ?? undefined : undefined;

      // Title/URL of the consumed capture — read BEFORE the clears below.
      const consumedPageMeta = domContext ? capturedMetaRef.current : null;

      // Clear the captured DOM immediately after reading it to ensure stale DOM context
      // from prior pages is never re-sent on subsequent requests.
      if (typeof (window as any).lastCapturedDOM === 'string') {
        (window as any).lastCapturedDOM = '';
      }
      capturedEnvelopeRef.current = null;
      capturedMetaRef.current = null;
      // Retire the "Page context" pill the moment the context is actually consumed,
      // so the lifecycle reads: capture → pill appears → answer → pill disappears.
      if (domContext) setPageContext(null);

      // Stamp the question card with the page that fed this answer — the pill
      // above just vanished on consumption, so without this nothing in the chat
      // ever showed WHICH page was attached (mirrors "Screenshot attached").
      if (domContext) {
        const pageMeta = consumedPageMeta ?? {};
        setMessages((prev) =>
          prev.map((m) => (m.id === questionCardId ? { ...m, pageContext: pageMeta } : m)),
        );
      }

      if (domContext) {
        console.debug(`[DOM Context] Forwarding captured active-tab DOM structure (${domContext.length} chars)`);
      }

      const customPrompt = currentAttachments.length > 0 ? getScreenshotPresetPrompt() : undefined;
      const effectiveInstruction = dynamicPromptInstruction || customPrompt;
      const options =
        effectiveInstruction || domContext
          ? {
              ...(effectiveInstruction ? { promptInstruction: effectiveInstruction } : {}),
              ...(domContext ? { domContext } : {}),
              ...(domContextEnvelope ? { domContextEnvelope } : {}),
            }
          : undefined;

      // Pass imagePath if attached
      const result = await window.electronAPI.generateWhatToSay(
        undefined,
        currentAttachments.length > 0 ? currentAttachments.map((s) => s.path) : undefined,
        options,
      );
      setScreenContextStatus(result.screenContextStatus || 'not_available');
      setLatestUsedImageInput(Boolean(result.usedImageInput));
      setLatestVisionProviderUsed(result.visionProviderUsed);
      setLatestVisionModelUsed(result.visionModelUsed);
      setLatestVisionFailureReason(result.visionFailureReason);
      // #647 Problem A: an assessment refusal was retried with the capture
      // cropped to the browser's page area. The banner says what happened
      // and suggests the selective screenshot for next time; the retried
      // answer has already replaced the refusal in `result.answer`.
      setRefusalRetryNotice(result.refusalRetry ? { ...result.refusalRetry, at: Date.now() } : null);
      if (result.answer == null) {
        // Another answer took its place, or Stop: nothing went wrong, and "No
        // answer yet" stood under a question that was being answered (2026-12-25).
        if (result.replaced || mutedPressesRef.current.has('what_to_say')) {
          // Closed in the middle, that Auto Answer came a second time below.
          if (result.gaveWay) dropUnansweredRow(answerRowId);
          else closeAnswerRow(answerRowId);
          return;
        }
        // A quiet note, not a sentence at reading size where an answer would
        // be: main's own reason when it gives one, ours otherwise.
        const feedback = result.error ?? CHAT_NOTES.noneYet;
        const noneYet: ChatNote = { kind: 'noneYet', alone: true, ...(result.error ? { text: result.error } : {}) };
        // CRITICAL ORDERING: clear streaming refs and wipe imperative DOM
        // BEFORE the `setMessages` that commits the null-feedback. The old
        // order called `flushToken()` first — which exits early when
        // `streamingTextRef.current === ''` (the placeholder hasn't received
        // tokens), leaving refs WIRED. If a stray late `suggested_answer_token`
        // batch arrives between the early-return and the ref clears below,
        // `queueToken`'s mid-stream path runs and appends fragment text to
        // the row that just got the feedback — producing
        // "Could not generate an answer yet... <stray fragment>".
        //
        // By clearing refs first, any concurrent token batch sees a null ref
        // and takes the first-token branch instead (which mounts its own
        // row); the null-feedback `setMessages` is then unambiguous.
        //
        // Words in this press's row by now are an answer still being written.
        if (!releaseEmptyAnswerRow(answerRowId)) return;
        setMessages((prev) => applyWhatToAnswerNullFeedbackMessages(prev, feedback, undefined, { note: noneYet }, answerRowId));
        pinAnswerPanel();
      } else {
        dropUnansweredRow(answerRowId);
      }
    } catch (err) {
      closeAnswerRow(answerRowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
      pinAnswerPanel();
    } finally {
      endOverlayAction('what_to_say');
      // A Direct stream outlives the start IPC acknowledgement; its correlated
      // terminal event owns the processing state. Legacy WTA is request/response.
      if (!directAssistEnabled) setIsProcessing(false);
    }
  };

  const handleFollowUp = async (intent: string = 'rephrase') => {
    // Timing: the moment this request was accepted (content-free; see diagramTimings).
    diagramRequestAtRef.current = performance.now();
    warmDiagramRendererOnIdle();
    const actionKey = `follow_up:${intent}`;
    if (!tryBeginOverlayAction(actionKey)) return;
    setIsExpanded(true);
    setIsProcessing(true);
    setMessages((prev) => [
      ...prev,
      { id: genMessageId(), role: 'user', text: QUICK_ACTION_LABELS[actionKey] ?? 'Follow-up', isQuickActionLabel: true },
    ]);
    const rowId = prepareIntelligenceStreamPlaceholder(intent);
    analytics.trackCommandExecuted('follow_up_' + intent);

    try {
      const result = await window.electronAPI.generateFollowUp(intent);
      // Nothing came back: cancelled, or overtaken by an answer (see
      // handleClarify). A real failure arrives as onIntelligenceError.
      if (!result?.refined) discardEmptyPlaceholder(intent, rowId);
    } catch (err) {
      discardEmptyPlaceholder(intent, rowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
    } finally {
      endOverlayAction(actionKey);
      setIsProcessing(false);
    }
  };

  const handleRecap = async () => {
    // Timing: the moment this request was accepted (content-free; see diagramTimings).
    diagramRequestAtRef.current = performance.now();
    warmDiagramRendererOnIdle();
    if (!tryBeginOverlayAction('recap')) return;
    setIsExpanded(true);
    setIsProcessing(true);
    setMessages((prev) => [
      ...prev,
      { id: genMessageId(), role: 'user', text: QUICK_ACTION_LABELS.recap, isQuickActionLabel: true },
    ]);
    const rowId = prepareIntelligenceStreamPlaceholder('recap');
    analytics.trackCommandExecuted('recap');

    try {
      const result = await window.electronAPI.generateRecap();
      // Nothing came back: cancelled, or overtaken by an answer (see
      // handleClarify). A real failure arrives as onIntelligenceError.
      if (!result?.summary) discardEmptyPlaceholder('recap', rowId);
    } catch (err) {
      discardEmptyPlaceholder('recap', rowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
    } finally {
      endOverlayAction('recap');
      setIsProcessing(false);
    }
  };

  const handleFollowUpQuestions = async () => {
    if (!tryBeginOverlayAction('follow_up_questions')) return;
    setIsExpanded(true);
    setIsProcessing(true);
    setMessages((prev) => [
      ...prev,
      { id: genMessageId(), role: 'user', text: QUICK_ACTION_LABELS.follow_up_questions, isQuickActionLabel: true },
    ]);
    const rowId = prepareIntelligenceStreamPlaceholder('follow_up_questions');
    analytics.trackCommandExecuted('suggest_questions');

    try {
      const result = await window.electronAPI.generateFollowUpQuestions();
      // Nothing came back: cancelled, or overtaken by an answer (see
      // handleClarify). A real failure arrives as onIntelligenceError.
      if (!result?.questions) discardEmptyPlaceholder('follow_up_questions', rowId);
    } catch (err) {
      discardEmptyPlaceholder('follow_up_questions', rowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
    } finally {
      endOverlayAction('follow_up_questions');
      setIsProcessing(false);
    }
  };

  // The live helpers: What did I miss?, Define, Sound smart (main:
  // llm/liveHelpers.ts). Each streams into the row of the action it reads
  // like: Recap's card for the first two, Clarify's line for Sound smart.
  // What did I miss? looks back to the user's last touch of the overlay
  // before this press (lastOverlayTouchRef), held by main to 3-20 minutes.
  const handleLiveHelper = async (action: LiveHelperAction) => {
    const actionKey = `live:${action}`;
    const shownAs = action === 'sound_smart' ? 'clarify' : 'recap';
    const sinceMs = lastOverlayTouchRef.current.previous;
    if (!tryBeginOverlayAction(actionKey)) return;
    setIsExpanded(true);
    setIsProcessing(true);
    setMessages((prev) => [
      ...prev,
      { id: genMessageId(), role: 'user', text: QUICK_ACTION_LABELS[actionKey], isQuickActionLabel: true },
    ]);
    const rowId = prepareIntelligenceStreamPlaceholder(shownAs);
    analytics.trackCommandExecuted(`live_${action}`);

    try {
      const result = await window.electronAPI.generateLiveHelper?.(action, action === 'catch_me_up' && sinceMs ? { sinceMs } : undefined);
      // Nothing came back: cancelled, or overtaken by an answer (see
      // handleClarify). A real failure arrives as onIntelligenceError.
      if (!result?.text) discardEmptyPlaceholder(shownAs, rowId);
    } catch (err) {
      discardEmptyPlaceholder(shownAs, rowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
    } finally {
      endOverlayAction(actionKey);
      setIsProcessing(false);
    }
  };

  const handleClarify = async () => {
    if (!tryBeginOverlayAction('clarify')) return;
    setIsExpanded(true);
    setIsProcessing(true);
    setMessages((prev) => [
      ...prev,
      { id: genMessageId(), role: 'user', text: QUICK_ACTION_LABELS.clarify, isQuickActionLabel: true },
    ]);
    const rowId = prepareIntelligenceStreamPlaceholder('clarify');
    analytics.trackCommandExecuted('clarify');

    try {
      const result = await window.electronAPI.generateClarify();
      // Nothing came back: cancelled, or overtaken by an answer. Main says
      // nothing for those (a real failure arrives as onIntelligenceError), so
      // the bubble opened above is taken away here if it is still empty.
      if (!result?.clarification) discardEmptyPlaceholder('clarify', rowId);
    } catch (err) {
      discardEmptyPlaceholder('clarify', rowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
    } finally {
      endOverlayAction('clarify');
      setIsProcessing(false);
    }
  };

  const handleCodeHint = async () => {
    // In-flight guard (every other overlay action has one). Without it a rapid
    // double-press of the code-hint hotkey spawned two concurrent IPC/LLM streams;
    // engine generation-id supersession aborted the older one, but both fired.
    if (!tryBeginOverlayAction('code_hint')) {
      postChatHint('code_hint');
      return;
    }
    startLiveAnswerPress('code_hint');
    // The hint is followed to its end also with "Keep the answer's start in
    // view" on (#854): the hold of an earlier answer goes before the question
    // card is added, and the one its own row is given below as well.
    releaseAnswerStartHold();
    setIsExpanded(true);
    setIsProcessing(true);
    pinAnswerPanel();

    const currentAttachments = attachedContext;
    if (currentAttachments.length > 0) {
      setAttachedContext([]);
      // Show the attached image in chat
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'user',
          text: 'Give me a code hint for this',
          hasScreenshot: true,
          screenshotPreview: currentAttachments[0].preview,
          screenshotPreviews: currentAttachments.map((a) => a.preview).filter(Boolean),
        },
      ]);
      // Scroll to bottom when user sends message
      scrollToLatest();
    } else {
      // No screenshot attached — still show a question card so the answer
      // never appears with no preceding "question" bubble.
      setMessages((prev) => [
        ...prev,
        { id: genMessageId(), role: 'user', text: QUICK_ACTION_LABELS.code_hint, isQuickActionLabel: true },
      ]);
    }

    // Its row, under the question card. Without one the hint was written below
    // whatever had been asked meanwhile, or into another answer's row, and its
    // "Thinking" went when any other answer ended (2026-12-25).
    const answerRowId = prepareIntelligenceStreamPlaceholder('what_to_answer');
    namedAnswerRowRef.current.code_hint = answerRowId;
    releaseAnswerStartHold();

    try {
      const result = await window.electronAPI.generateCodeHint(
        currentAttachments.length > 0 ? currentAttachments.map((s) => s.path) : undefined,
      );
      // Nothing came back: as for Brainstorm.
      if (result?.hint) dropUnansweredRow(answerRowId);
      else closeAnswerRow(answerRowId);
    } catch (err) {
      closeAnswerRow(answerRowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
    } finally {
      endOverlayAction('code_hint');
      setIsProcessing(false);
    }
  };

  const handleBrainstorm = async () => {
    // Timing: the moment this request was accepted (content-free; see diagramTimings).
    diagramRequestAtRef.current = performance.now();
    warmDiagramRendererOnIdle();
    if (!tryBeginOverlayAction('brainstorm')) return;
    startLiveAnswerPress('brainstorm');
    setIsExpanded(true);
    setIsProcessing(true);
    analytics.trackCommandExecuted('brainstorm');

    const currentAttachments = attachedContext;
    if (currentAttachments.length > 0) {
      setAttachedContext([]);
      // Show the attached image in chat FIRST: question card must appear before AI response
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'user',
          text: 'Brainstorm with this context',
          hasScreenshot: true,
          screenshotPreview: currentAttachments[0].preview,
          screenshotPreviews: currentAttachments.map((a) => a.preview).filter(Boolean),
        },
      ]);
      // Scroll to bottom when user sends message
      scrollToLatest();
    } else {
      // No screenshot attached — still show a question card so the answer
      // never appears with no preceding "question" bubble.
      setMessages((prev) => [
        ...prev,
        { id: genMessageId(), role: 'user', text: QUICK_ACTION_LABELS.brainstorm, isQuickActionLabel: true },
      ]);
    }

    // Create AI response placeholder AFTER the question card so thinking dots
    // + response appear BELOW it (not above it) — see handleWhatToSay for the
    // same ordering rationale.
    const answerRowId = prepareIntelligenceStreamPlaceholder('what_to_answer');
    namedAnswerRowRef.current.brainstorm = answerRowId;

    try {
      const result = await window.electronAPI.generateBrainstorm(
        currentAttachments.length > 0 ? currentAttachments.map((s) => s.path) : undefined,
      );
      // Nothing came back: cancelled, or overtaken by an answer (see
      // handleClarify). A real failure arrives as onIntelligenceError.
      if (result?.script) dropUnansweredRow(answerRowId);
      else closeAnswerRow(answerRowId);
    } catch (err) {
      closeAnswerRow(answerRowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
    } finally {
      endOverlayAction('brainstorm');
      setIsProcessing(false);
    }
  };
  useEffect(() => {
    const cleanups: (() => void)[] = [];

    // Stream Token — rAF-coalesced via queueToken (same path as intelligence streams).
    // streamId guard (audit finding #3): drop tokens from a superseded chat stream so
    // a phone-mirror or stale desktop stream can't bleed into the active bubble. Tokens
    // without a streamId (back-compat) are always accepted.
    // The id main gave the question just sent: older desktop streams are below it.
    cleanups.push(
      window.electronAPI.onGeminiStreamStarted((data) => {
        if (typeof data?.streamId !== 'number') return;
        // An overlay question's stream: tied to its card. An earlier question
        // whose id arrived after the next one was asked changes nothing else:
        // the newest is still waiting for its own (2026-12-13).
        const cardId = data.clientRequestId;
        if (typeof cardId === 'string' && desktopChatRowsRef.current.has(cardId)) {
          chatRowByStreamRef.current.set(data.streamId, cardId);
        }
        closeStoppedChatCards(data.stoppedStreamIds);
        if (!startedIsNewestQuestion(cardId, newestChatRowRef.current)) return;
        replacedChatStreamFloorRef.current = data.streamId - 1;
        awaitingChatStreamStartRef.current = false;
      }),
    );
    cleanups.push(
      window.electronAPI.onGeminiStreamToken((token, meta) => {
        // Direct Assist owns this overlay row while active. A legacy token that
        // was already queued before cancellation must never be adopted into it.
        if (activeDirectAssistRef.current) return;
        if (isUntiedPhoneEvent(meta)) return;
        // An earlier overlay question still being answered: its words go to its
        // own card, never the newest question's (2026-12-13). Before the stale
        // guard, which drops every stream older than the newest.
        const routed = routeBoundChatEvent({
          streamId: meta?.streamId, rowByStream: chatRowByStreamRef.current,
          slotMsgId: streamingMsgIdRef.current, slotIntent: streamingIntentRef.current, parked: parkedStreamsRef.current,
        });
        if (routed.kind === 'parked') {
          appendParkedToken(routed.key, token);
          return;
        }
        if (routed.kind === 'sealed') {
          // Its card was closed (the idle timer, or a flush): reopened, parked again.
          const entry = {
            msgId: routed.msgId, text: sealedBoundChatTextRef.current.get(routed.msgId) ?? '',
            raf: null, idle: null, streamId: meta?.streamId as number,
          };
          sealedBoundChatTextRef.current.delete(routed.msgId);
          parkedStreamsRef.current.set(routed.key, entry);
          touchParked(routed.key, entry);
          setMessages((prev) => reopenParkedStreamRow(prev, entry.msgId, withDiagramRepairs(entry.text), 'chat'));
          appendParkedToken(routed.key, token);
          return;
        }
        if (staleDesktopChatEvent(meta?.streamId, (meta as any)?.source)) return;
        const decision = resolveChatStreamToken(
          chatStreamIdRef.current, meta?.streamId,
          chatStreamSourceRef.current, (meta as any)?.source,
        );
        chatStreamIdRef.current = decision.activeId;
        chatStreamSourceRef.current = decision.activeSource ?? null;
        if (!decision.accept) return;
        // A parked chat answer is one stream: it adopts its id from its first
        // tagged token, and a token of another (newer — older ones are dropped
        // above) chat stream ends it, so the new question gets its own row.
        const parkedChat = parkedStreamsRef.current.get('chat');
        if (parkedChat && typeof meta?.streamId === 'number') {
          if (parkedChat.streamId == null) parkedChat.streamId = meta.streamId;
          else if (parkedChat.streamId !== meta.streamId) sealParkedStream('chat');
        }
        // Words of a chat answer the idle timer sealed (a slow model, parked
        // before its first word): they continue that row, parked again, rather
        // than opening a second row or taking the slot (review 2026-12-13). Any
        // newer chat question cleared this record (parkActiveStream).
        const idleSealedTok = idleSealedChatRef.current;
        if (idleSealedTok && streamingIntentRef.current !== 'chat' && !parkedStreamsRef.current.has('chat')
          && idleSealedDoneMatches(idleSealedTok.streamId, meta?.streamId)) {
          idleSealedChatRef.current = null;
          const entry = {
            msgId: idleSealedTok.msgId, text: idleSealedTok.text, raf: null, idle: null,
            streamId: idleSealedTok.streamId ?? (typeof meta?.streamId === 'number' ? meta.streamId : null),
          };
          parkedStreamsRef.current.set('chat', entry);
          touchParked('chat', entry);
          setMessages((prev) => reopenParkedStreamRow(prev, entry.msgId, withDiagramRepairs(entry.text), 'chat'));
          appendParkedToken('chat', token);
          return;
        }
        queueToken('chat', token);
      }),
    );

    // Stream Done
    cleanups.push(
      window.electronAPI.onGeminiStreamDone((data) => {
        if (activeDirectAssistRef.current) return;
        if (isUntiedPhoneEvent(data)) return;
        // An overlay question's stream ended: an earlier question's answer ends
        // in its own card (2026-12-13); the newest one's takes the path below.
        const routedDone = routeBoundChatEvent({
          streamId: data?.streamId, rowByStream: chatRowByStreamRef.current,
          slotMsgId: streamingMsgIdRef.current, slotIntent: streamingIntentRef.current, parked: parkedStreamsRef.current,
        });
        if (routedDone.kind !== 'unbound') endBoundChatRow(routedDone.msgId);
        if (routedDone.kind === 'parked' || routedDone.kind === 'sealed') {
          const stop = data?.incomplete ? liveAnswerStopFailure(data.incompleteReason) : null;
          const lateFinal = typeof data?.finalText === 'string' && data.finalText.trim() ? data.finalText : null;
          if (routedDone.kind === 'parked') sealParkedStream(routedDone.key, lateFinal);
          else if (lateFinal) setMessages((prev) => finalizeOrRestoreParkedRow(prev, routedDone.msgId, withDiagramRepairs(lateFinal), 'chat'));
          if (stop) setMessages((prev) => prev.map((m) => (m.id === routedDone.msgId ? { ...m, failure: stop } : m)));
          // The spinner belongs to the answer still painting, if there is one.
          if (streamingMsgIdRef.current === null) setIsProcessing(false);
          return;
        }
        // Replaced by a newer typed question: the new question owns the card
        // and the spinner, so nothing here is released either.
        if (staleDesktopChatEvent(data?.streamId, (data as any)?.source)) return;
        // Ignore a done from a superseded stream (audit finding #3) so it can't
        // tear down a newer stream's row. A done without a streamId is honored
        // (back-compat). On an honored done we clear the adopted id.
        const doneDecision = resolveChatStreamDone(
          chatStreamIdRef.current, data?.streamId,
          chatStreamSourceRef.current, (data as any)?.source,
        );
        chatStreamIdRef.current = doneDecision.activeId;
        chatStreamSourceRef.current = doneDecision.activeSource ?? null;
        if (!doneDecision.honor) {
          // CR-01: a done we do not honor still ends the request THIS surface
          // started. Without this the spinner runs forever whenever the user
          // types while a phone-mirror answer is streaming.
          if (doneDecision.release) setIsProcessing(false);
          return;
        }
        // This chat answer was parked (What to Answer took the slot while it
        // was arriving): it ends in its own row. The snapshot below would read
        // the OTHER stream's text and id, so it must not run for this done.
        if (streamingIntentRef.current !== 'chat' && parkedStreamsRef.current.has('chat')) {
          const parkedId = parkedStreamsRef.current.get('chat')!.msgId;
          const parkedStop = data?.incomplete ? liveAnswerStopFailure(data.incompleteReason) : null;
          sealParkedStream('chat', data?.finalText);
          if (parkedStop) {
            setMessages((prev) => prev.map((m) => (m.id === parkedId ? { ...m, failure: parkedStop } : m)));
          }
          requestStartTimeRef.current = null;
          // The spinner belongs to the answer still painting, if there is one.
          if (streamingMsgIdRef.current === null) setIsProcessing(false);
          return;
        }
        // …or it was parked and then sealed by the idle timer before this done
        // came: the done still ends THAT row (its finalText, if any, replaces
        // the sealed text), never the answer now in the slot.
        const idleSealed = idleSealedChatRef.current;
        if (idleSealed && streamingIntentRef.current !== 'chat' && idleSealedDoneMatches(idleSealed.streamId, data?.streamId)) {
          idleSealedChatRef.current = null;
          const lateFinal = data?.finalText;
          if (typeof lateFinal === 'string' && lateFinal.trim()) {
            // The seal may have removed the row (no words yet): it comes back with the answer.
            setMessages((prev) => finalizeOrRestoreParkedRow(prev, idleSealed.msgId, withDiagramRepairs(lateFinal), 'chat'));
          }
          requestStartTimeRef.current = null;
          if (streamingMsgIdRef.current === null) setIsProcessing(false);
          return;
        }
        // finalText is set ONLY when the backend's coding validate→repair changed
        // the streamed answer — it authoritatively REPLACES the streamed row text
        // (in-place, by id) so the user sees the corrected six-section markdown.
        // Absent in the common case, where the streamed tokens already stand.
        const finalText = data?.finalText;
        // Capture pending text/id BEFORE any clearing. The capture happens
        // synchronously here, but a late-arriving token between this line and
        // the eventual React flush could otherwise clobber streamingTextRef —
        // snapshotting locally means even a racing token can't drop the last
        // few chars from what gets (instantly or eventually) committed.
        const pendingTextSnapshot = streamingTextRef.current;
        const pendingMsgIdSnapshot = streamingMsgIdRef.current;
        const authoritativeText = finalText || pendingTextSnapshot;
        // An answer Natively stopped itself — at the length limit, or because it
        // began repeating — says so under the text (2026-10-04). Attached
        // before either finalize path; both keep the row's other fields.
        // Since 2026-11-29 also a provider that broke off mid-answer, as the
        // live answer path already does: main sent `incomplete` with
        // provider_failed_after_first_token and ownStopFailure had no words for
        // it, so a Gemini answer cut mid-sentence ended with no notice at all.
        const ownStop = data?.incomplete ? liveAnswerStopFailure(data.incompleteReason) : null;
        if (ownStop && pendingMsgIdSnapshot != null) {
          setMessages((prev) => prev.map((m) => (m.id === pendingMsgIdSnapshot ? { ...m, failure: ownStop } : m)));
        }

        setIsProcessing(false);

        // Calculate latency if we have a start time
        let latency = 0;
        if (requestStartTimeRef.current) {
          latency = Date.now() - requestStartTimeRef.current;
          requestStartTimeRef.current = null;
        }

        // Track Usage
        analytics.trackModelUsed({
          model_name: currentModel,
          provider_type: detectProviderType(currentModel),
          latency_ms: latency,
        });

        // Deferred path: the provider is done, but per
        // STREAM_RENDER_CONFIG.flushImmediatelyOnComplete (default false) the
        // reveal ticker keeps draining at the same deterministic rate all the
        // way to the last character instead of snapping to complete just
        // because the network did. Requires an actual live row to defer
        // (pendingMsgIdSnapshot) and — same rule as finalizeStreamingByIntent
        // — that finalText, if present, isn't a REWRITE of what was already
        // streamed (continuing to paint over already-read text would be a
        // visible, confusing rewrite, not a smooth finish).
        const finalTextDiverges = Boolean(finalText) && finalText !== pendingTextSnapshot;
        if (
          pendingMsgIdSnapshot != null &&
          authoritativeText &&
          !STREAM_RENDER_CONFIG.flushImmediatelyOnComplete &&
          !finalTextDiverges
        ) {
          // Do NOT cancel streamingRafRef/streamingCodeRafRef, null
          // streamingNodeRef, or clear streamingMsgIdRef/streamingTextRef —
          // all four would stop the ticker or make paintRevealedNow/revealTick
          // treat this stream as already torn down (see the advisor note this
          // fix is based on). The stream stays fully "live" until
          // finalizeWhenRevealCaughtUp's deferred commit fires.
          finalizeWhenRevealCaughtUp(pendingMsgIdSnapshot, 'chat', authoritativeText);
          return;
        }

        // Instant path (flushImmediatelyOnComplete=true, finalText diverged,
        // or there was no live row to defer at all).
        if (streamingRafRef.current !== null) {
          cancelAnimationFrame(streamingRafRef.current);
          streamingRafRef.current = null;
        }
        if (streamingCodeRafRef.current !== null) {
          cancelAnimationFrame(streamingCodeRafRef.current);
          streamingCodeRafRef.current = null;
        }
        streamingNodeRef.current = null;
        pendingFinalizeRef.current = null;
        if (pendingFinalizeTimeoutRef.current !== null) {
          clearTimeout(pendingFinalizeTimeoutRef.current);
          pendingFinalizeTimeoutRef.current = null;
        }
        // Clear in the next microtask so any token already in the IPC queue
        // before this done arrived is still visible to setMessages. The setMessages
        // callback below reads the snapshot from the closure variable, so this
        // ref clear only affects subsequent question turns.
        queueMicrotask(() => {
          streamingTextRef.current = '';
          streamingMsgIdRef.current = null;
          streamingIntentRef.current = null;
          streamingRenderModeRef.current = 'imperative';
        });

        let empty: ReturnType<typeof emptyAnswerLine> | null = null; // reported once, however often React runs the update
        setMessages((prev) => {
          const idx =
            pendingMsgIdSnapshot != null
              ? prev.findLastIndex((m) => m.id === pendingMsgIdSnapshot)
              : -1;
          const target = idx !== -1 ? prev[idx] : prev[prev.length - 1];
          if (target && target.role === 'system') {
            const text = withDiagramRepairs(finalText || target.text || pendingTextSnapshot);
            // The AI returned nothing: said in the row, which stayed on
            // "Thinking" for good (2026-12-25).
            if (!text) {
              return idx !== -1 && target.isStreaming
                ? prev.map((m) => (m.id === target.id ? { ...m, isStreaming: false, ...(empty ??= emptyAnswerLine()) } : m))
                : prev;
            }
            const isCode =
              text.includes('```') || text.includes('def ') || text.includes('function ');
            if (idx !== -1) {
              const updated = [...prev];
              updated[idx] = { ...target, text, isStreaming: false, isCode };
              return updated;
            }
            return [...prev.slice(0, -1), { ...target, text, isStreaming: false, isCode }];
          }
          // Silent no-op fallback (audit 2026-06-27): previously `return prev`
          // caused streamed answers to be silently blanked whenever the
          // placeholder bubble's role was not 'system' (e.g. a mid-stream
          // renderer remount or a superseded chat stream). When the answer is
          // non-empty, append it as a fresh system message so the user always
          // sees the response. Empty answers are dropped so we don't emit a
          // blank bubble.
          const text = finalText || pendingTextSnapshot;
          if (!text) return prev;
          const isCode =
            text.includes('```') || text.includes('def ') || text.includes('function ');
          return [
            ...prev,
            {
              id: genMessageId(),
              role: 'system',
              text,
              isStreaming: false,
              isCode,
            },
          ];
        });
      }),
    );

    // Stream Error
    cleanups.push(
      window.electronAPI.onGeminiStreamError((error, meta?: { streamId?: number | null; source?: string }) => {
        if (activeDirectAssistRef.current) return;
        // Guard (2026-07-31): a tagged error belonging to another stream must
        // not tear down the one we're rendering. A phone-mirror failure carries
        // source:'phone-mirror' and no streamId; a desktop failure carries the
        // originating streamId — drop it unless it matches the adopted stream.
        // Untagged errors keep the legacy behavior exactly.
        if (meta?.source === 'phone-mirror') {
          // R-02: this branch deliberately keeps a phone failure out of the
          // desktop UI, but it must still RELEASE the stream guard. Phone
          // tokens are tagged source:'phone' (ipcHandlers.ts:12814) while this
          // error is tagged 'phone-mirror' (:12851), and a provider that throws
          // AFTER committing tokens never sends a `done` — so a phone turn that
          // failed mid-answer left the guard pinned to the phone surface
          // forever. Every later DESKTOP stream was then rejected as a
          // cross-surface supersession (accept:false / honor:false): no text at
          // all and a spinner that never stopped, until the user hit Escape.
          // Releasing is safe here because this phone stream is definitively over.
          if (resolveChatStreamSurfaceError(chatStreamSourceRef.current, meta.source).release) {
            chatStreamIdRef.current = null;
            chatStreamSourceRef.current = null;
          }
          // Its own card says so: it stayed on "Thinking" (2026-12-25). Main
          // reports the newest phone question's failure only.
          const phone = phoneChatRef.current;
          if (phone && chatRowByStreamRef.current.get(phone.streamId) === phone.msgId) {
            endBoundChatRow(phone.msgId);
            failChatRow(phone.msgId, failedLine(error));
            if (streamingMsgIdRef.current === null) setIsProcessing(false);
          }
          return;
        }
        // An earlier overlay question failed: its own card is marked, the
        // newest question's answer is left alone (2026-12-13).
        const routedErr = routeBoundChatEvent({
          streamId: meta?.streamId, rowByStream: chatRowByStreamRef.current,
          slotMsgId: streamingMsgIdRef.current, slotIntent: streamingIntentRef.current, parked: parkedStreamsRef.current,
        });
        if (routedErr.kind !== 'unbound') endBoundChatRow(routedErr.msgId);
        if (routedErr.kind === 'parked' || routedErr.kind === 'sealed') {
          const lateFailure = failedLine(error);
          if (routedErr.kind === 'parked') sealParkedStream(routedErr.key, null, lateFailure);
          else {
            setMessages((rows) => {
              const row = rows.find((m) => m.id === routedErr.msgId);
              if (row?.text?.trim()) return rows.map((m) => (m.id === routedErr.msgId ? { ...m, isStreaming: false, failure: { ...lateFailure.failure, partial: true } } : m));
              return finalizeOrRestoreParkedRow(rows, routedErr.msgId, '', 'chat', lateFailure);
            });
          }
          if (streamingMsgIdRef.current === null) setIsProcessing(false);
          return;
        }
        if (staleDesktopChatEvent(meta?.streamId, meta?.source)) return;
        if (typeof meta?.streamId === 'number'
          && chatStreamIdRef.current !== null
          && meta.streamId !== chatStreamIdRef.current) return;
        // A parked chat answer failed: its own row is marked, and the answer
        // painting in the slot is neither flushed nor marked with this error.
        if (streamingIntentRef.current !== 'chat' && parkedStreamsRef.current.has('chat')) {
          sealParkedStream('chat', null, failedLine(error));
          requestStartTimeRef.current = null;
          chatStreamIdRef.current = null;
          chatStreamSourceRef.current = null;
          if (streamingMsgIdRef.current === null) setIsProcessing(false);
          return;
        }
        // An idle-sealed chat answer's late error: its row already holds the
        // text that arrived; the answer in the slot is left alone.
        const idleSealedErr = idleSealedChatRef.current;
        if (idleSealedErr && streamingIntentRef.current !== 'chat' && idleSealedDoneMatches(idleSealedErr.streamId, meta?.streamId)) {
          idleSealedChatRef.current = null;
          // The row is marked, or added back with the error if the seal removed it as empty.
          const lateFailure = failedLine(error);
          setMessages((rows) => {
            const row = rows.find((m) => m.id === idleSealedErr.msgId);
            if (row?.text?.trim()) return rows.map((m) => (m.id === idleSealedErr.msgId ? { ...m, isStreaming: false, failure: { ...lateFailure.failure, partial: true } } : m));
            return finalizeOrRestoreParkedRow(rows, idleSealedErr.msgId, '', 'chat', lateFailure);
          });
          requestStartTimeRef.current = null;
          chatStreamIdRef.current = null;
          chatStreamSourceRef.current = null;
          if (streamingMsgIdRef.current === null) setIsProcessing(false);
          return;
        }
        // The failed question's own row, which need not be the last one: a
        // button pressed since stands below it (2026-12-25).
        const ownRowId = streamingIntentRef.current === 'chat' ? streamingMsgIdRef.current : null;
        flushToken();
        if (ownRowId) releaseEmptyAnswerRow(ownRowId);
        setIsProcessing(false);
        requestStartTimeRef.current = null; // Clear timer on error
        // Symmetry with the done handler: release the adopted chat stream id so the
        // next stream starts clean (audit finding #3). Safe today because ids are
        // monotonic, but keeps token/done/error ref management consistent.
        chatStreamIdRef.current = null;
      chatStreamSourceRef.current = null;
        setMessages((prev) => {
          // Append error to the current message or add new one?
          // Let's add a new error block if the previous one confusing,
          // or just update status.
          // Ideally we want to show the partial response AND the error.
          const ownIdx = ownRowId ? prev.findLastIndex((m) => m.id === ownRowId) : -1;
          const lastMsg = prev[ownIdx];
          const failed = failedLine(error);
          if (lastMsg) {
            const updated = [...prev];
            // An answer that had begun keeps its text and is marked cut off;
            // one that had not is replaced by the reason. Either way the
            // error is no longer written INTO the answer as "[Error: …]".
            updated[ownIdx] = lastMsg.text.trim()
              ? { ...lastMsg, isStreaming: false, failure: { ...failed.failure, partial: true } }
              : { ...lastMsg, isStreaming: false, ...failed };
            return updated;
          }
          return [
            ...prev,
            { id: genMessageId(), role: 'system', ...failed },
          ];
        });
      }),
    );

    // Phone-initiated chat: main process streams tokens via gemini-stream-*; this
    // event adds the user turn + streaming placeholder before tokens arrive.
    cleanups.push(
      window.electronAPI.onPhoneMirrorIncomingChat(({ message, streamId }) => {
        // Main sent the attached screenshots with this question (the phone
        // shows the same tray), so it takes them as a question typed here
        // does, even while a Direct answer keeps the question off this chat.
        const shots = attachedContextRef.current;
        if (shots.length) setAttachedContext([]);
        if (activeDirectAssistRef.current) return;
        // The phone's newer question replaces its older one, and main says
        // nothing more of that: its card is closed as it stands.
        const older = phoneChatRef.current;
        if (older && desktopChatRowsRef.current.has(older.msgId)) {
          sealParkedStream(boundChatKey(older.msgId));
          if (streamingMsgIdRef.current === older.msgId) { flushToken(); dropEmptySlotRow(); }
          endBoundChatRow(older.msgId);
        }
        // A question typed or spoken here goes on in its own card, as with a
        // second question asked here.
        sealParkedStream('chat');
        parkChatForNewQuestion();
        flushToken();
        dropEmptySlotRow();
        requestStartTimeRef.current = Date.now();
        const userId = genMessageId();
        const placeholderId = `${userId}-reply`;
        const phoneStreamId = Number(streamId);
        phoneChatRef.current = { msgId: placeholderId, streamId: phoneStreamId };
        chatRowByStreamRef.current.set(phoneStreamId, placeholderId);
        desktopChatRowsRef.current.add(placeholderId);
        // The slot is this question's now: an earlier one's claim on it would
        // turn its words away.
        chatStreamIdRef.current = null;
        chatStreamSourceRef.current = 'phone';
        streamingMsgIdRef.current = placeholderId;
        streamingIntentRef.current = 'chat';
        streamingTextRef.current = '';
        streamingNodeRef.current = null;
        setMessages((prev) => [
          ...prev,
          shots.length
            ? {
                id: userId,
                role: 'user',
                text: message,
                hasScreenshot: true,
                screenshotPreview: shots[0].preview,
                screenshotPreviews: shots.map((shot) => shot.preview).filter(Boolean),
              }
            : { id: userId, role: 'user', text: message },
          {
            id: placeholderId,
            role: 'system',
            text: '',
            intent: 'chat',
            isStreaming: true,
          },
        ]);
        setIsExpanded(true);
        setIsProcessing(true);
        pinAnswerPanel();
        scrollToLatest();
      }),
    );

    return () => cleanups.forEach((fn) => fn());
  }, [currentModel, queueToken, flushToken, scrollToLatest]); // Ensure tracking captures correct model

  const handleAnswerNow = async () => {
    if (isManualRecording) {
      if (!tryBeginOverlayAction('answer_now')) return;
      // The lock covers turning the recording into a question (the STT tail
      // wait below), where a second Stop must be absorbed. It does NOT cover
      // the answer: main's chat stream resolves only when the whole answer has
      // arrived, and a lock held that long ignored every Stop pressed while the
      // previous spoken answer was still writing. The button stayed on "Stop",
      // the mic kept recording, and the question was never sent; the other
      // buttons (own locks) still worked (customer video, 2026-12-12). Released
      // once, here or in the finally, so a later press's lock is never cleared.
      let answerLockReleased = false;
      const releaseAnswerLock = () => {
        if (answerLockReleased) return;
        answerLockReleased = true;
        answerStopInFlightRef.current = false;
        endOverlayAction('answer_now');
      };
      try {
        // Stop recording - send accumulated voice input to Gemini.
        //
        // The button flips to "Answer" immediately, but the recording gate
        // (isRecordingRef) stays OPEN until the STT tail has landed: the
        // transcript for the last second or two of speech arrives AFTER the
        // Stop press (cloud finals 0.5–2s later, local models 1.5–7s), and the
        // onNativeAudioTranscript handler drops every user chunk while the gate
        // is closed. Closing it first — as this code did until 2026-09-11 —
        // threw away exactly the chunk being waited for, so a short question
        // came back as "No speech detected" (live-reproduced; see
        // src/lib/__tests__/AnswerNowTranscriptTail2026_09_11.test.mjs).
        // The button keeps reading "Stop" until the tail has landed: the state
        // is truthful (the gate IS still open) and a second press in that window
        // is absorbed by tryBeginOverlayAction instead of silently ignored.
        answerStopInFlightRef.current = true;

        // Ask main to flush the provider (a no-op for providers that finalize
        // server-side). Local models report whether a final is now in flight.
        // Older preloads may never acknowledge, so cap the wait.
        let providerReportsPending = false;
        try {
          const finalizeResult: unknown = await Promise.race([
            window.electronAPI.finalizeMicSTT(),
            new Promise<void>((resolve) => setTimeout(resolve, 750)),
          ]);
          providerReportsPending = typeof finalizeResult === 'object' && finalizeResult !== null
            && (finalizeResult as { pending?: boolean }).pending === true;
        } catch (err) {
          console.error('[NativelyInterface] Failed to finalize mic STT:', err);
        }

        // Event-driven: resolves the moment a FINAL user chunk is merged, and
        // is bounded so an empty recording still returns promptly.
        await answerTailWaiterRef.current!.wait({
          hasCapturedFinal: voiceInputRef.current.trim().length > 0,
          hasPendingInterim: manualTranscriptRef.current.trim().length > 0 || providerReportsPending,
        });
        isRecordingRef.current = false;
        answerStopInFlightRef.current = false;
        setIsManualRecording(false);
        // Told now, ahead of the question below: the [isManualRecording]
        // effect reports it only after the question has reached main, and the
        // phone would then add a second Thinking that nothing answers.
        window.electronAPI?.phoneMirrorSetRecording?.(false);
        setManualTranscript('');

        const question = mergeTranscriptChunks(
          voiceInputRef.current,
          manualTranscriptRef.current,
        ).trim();
        setVoiceInput('');
        voiceInputRef.current = '';
        setManualTranscript('');
        manualTranscriptRef.current = '';
        // The recording is consumed: the next Speak/Stop may start now, even
        // while this question's answer is still arriving.
        releaseAnswerLock();

        // The tray as it is now, not as it was at the Stop press: a screenshot
        // taken during the wait above was removed from it and never sent
        // (2026-12-24). With nothing said and none attached at the press it
        // stays there: What to Answer, below, takes it along.
        let currentAttachments = question || attachedContext.length > 0 ? attachedContextRef.current : [];

        if (!question && currentAttachments.length === 0) {
          if (sttUserStatus === 'failed' && sttUserError) {
            // The Transcription Stopped banner says THAT the mic is no longer
            // transcribed; this says WHY (a rejected key, a trial that ended,
            // no credits), which the banner does not. Drawn as the failure
            // notice: the cause as the headline, the mapper's sentence under
            // it. It was "<title>: <body>" behind an emoji cross (issue #301
            // replaced a raw provider error with these words; they are kept).
            const errCat = categorizeSttError(sttUserError);
            setMessages((prev) => [
              ...prev,
              {
                id: genMessageId(),
                role: 'system',
                text: `${errCat.title}: ${errCat.body}`,
                failure: { code: 'STT_FAILED', message: errCat.title, detail: errCat.body },
              },
            ]);
          } else if (sttUserStatus === 'reconnecting') {
            // Nothing is posted: the Transcription Reconnecting banner is
            // already on screen and says all there is to say. The branch
            // stays so a reconnecting mic is not handed off to What to
            // Answer below.
          } else {
            // Issue #540: a healthy but silent mic (listening through headphones,
            // Bluetooth or USB) means the user wants the other party answered.
            // Hand off to What to Answer, which reads main's speaker-labelled
            // transcript (recency window, question extraction, interim guard) and
            // says so itself when there is nothing to answer. A failed mic keeps
            // its reason above and a reconnecting one its banner. Read through
            // handlersRef: this closure is from the Stop press, before the tail
            // wait. Not awaited, so the Answer lock is released immediately.
            void handlersRef.current.handleWhatToSay();
          }
          return;
        }

        // Only what goes with this question leaves the tray, and one still
        // capturing goes along, as in the other two send paths.
        const sentPaths = currentAttachments.map((shot) => shot.path);
        setAttachedContext((prev) => prev.filter((shot) => !sentPaths.includes(shot.path)));
        for (const shot of await pendingShotsRef.current.settle()) {
          currentAttachments = addAttachment(currentAttachments, shot);
        }

        const userMessageId = genMessageId();
        setMessages((prev) => [
          ...prev,
          {
            id: userMessageId,
            role: 'user',
            text: question,
            hasScreenshot: currentAttachments.length > 0,
            screenshotPreview: currentAttachments[0]?.preview,
            screenshotPreviews: currentAttachments.map((a) => a.preview).filter(Boolean),
          },
        ]);

        scrollToLatest();

        if (directAssistEnabled) {
          const directPageContext = consumeDirectPageContext();
          if (directPageContext) {
            setMessages((prev) => prev.map((message) =>
              message.id === userMessageId
                ? {
                    ...message,
                    pageContext: {
                      title: directPageContext.title,
                      url: directPageContext.url,
                    },
                  }
                : message,
            ));
          }
          await beginDirectAssist({
            // A recording turn with no recognized speech is image-only. Mark it
            // as screenshot input so transcript privacy does not reject a valid
            // deliberate capture that contains no transcript at all.
            source: question ? 'stt' : 'screenshot',
            currentRequest: question || 'Analyze the attached screenshot.',
            imagePaths: currentAttachments.map((attachment) => attachment.path),
            pageContext: directPageContext,
            userMessageId,
          });
          return;
        }

        // The answer still arriving for an earlier overlay question keeps going
        // in its own card (2026-12-13); an answer of another intent still
        // arriving keeps its own row; a legacy parked chat (a phone turn) ends.
        sealParkedStream('chat');
        parkChatForNewQuestion();
        // A spoken answer of the SAME intent still in the slot is not parked
        // (parking is for another intent): commit it before this placeholder
        // takes the slot, as typed send does. Reachable since Stop works while
        // an answer is arriving (releaseAnswerLock above).
        flushToken();
        // flushToken leaves an open row with no words yet (an earlier spoken
        // question asked again before its first word) open: main sends that
        // replaced stream no done, so it stayed an empty card forever. Every
        // open row but the parked ones is closed here, as typed send does
        // (review 2026-12-13). A closed row with no words draws nothing.
        tokenBufRef.current.intent = '';
        tokenBufRef.current.text = '';
        if (tokenBufRef.current.raf !== null) {
          cancelAnimationFrame(tokenBufRef.current.raf);
          tokenBufRef.current.raf = null;
        }
        setMessages((prev) => sealStreamingRowsExcept(prev, parkedRowIds(parkedStreamsRef.current)));
        const placeholderId = genMessageId();
        // Tied to its own stream once main names it (parallelChatAnswers.mjs).
        desktopChatRowsRef.current.add(placeholderId);
        newestChatRowRef.current = placeholderId;
        streamingMsgIdRef.current = placeholderId;
        // Settings › Overlay › "Keep the answer's start in view" (#854).
        answerStartHoldIdRef.current = getKeepAnswerStartInView() ? placeholderId : null;
        streamingIntentRef.current = 'chat';
        streamingTextRef.current = '';
        streamingNodeRef.current = null;
        if (streamingRafRef.current !== null) {
          cancelAnimationFrame(streamingRafRef.current);
          streamingRafRef.current = null;
        }
        pinAnswerPanel();
        setMessages((prev) => [
          ...prev,
          {
            id: placeholderId,
            role: 'system',
            text: '',
            intent: 'chat',
            isStreaming: true,
          },
        ]);

        setIsProcessing(true);

        // R-17: claim the desktop surface BEFORE the round-trip. The stream's
        // id does not exist until main allocates it, so without a claim a
        // phone turn still streaming owns the guard and swallows this whole
        // answer (see chatStreamGuard.mjs). Claiming also evicts that phone
        // stream from the bubble, which is correct: the user just chose this
        // surface. The desktop done/error handlers both clear it again.
        // Only while this is still the newest question: a question asked
        // during the transcript search below owns the claim, and re-arming
        // the wait for it would drop its whole answer (2026-12-13).
        const claimDesktopChat = () => {
          if (newestChatRowRef.current !== placeholderId) return;
          // Not from a phone question asked during the search: this card is
          // parked then and gets its words by its stream's id.
          if (streamingMsgIdRef.current === placeholderId) {
            chatStreamIdRef.current = null;
            chatStreamSourceRef.current = 'desktop';
          }
          // As for a typed question: older desktop streams' events are dropped
          // until main names this one's (isStaleDesktopChatEvent).
          awaitingChatStreamStartRef.current = true;
          requestStartTimeRef.current = Date.now();
        };

        try {
          let prompt = '';
          // A follow-up skipped past live RAG goes the way typed chat does (V3:
          // conversation ring + live-meeting evidence). On the caller-owned
          // speaking prompt it kept the history but lost the transcript the
          // previous answer came from, and disowned that answer.
          let followUpViaChat = false;

          // Prior turns only — the new user bubble was just queued via
          // setMessages, so React state here is still the previous ring.
          const conversationContextForSubmit = buildConversationContextFromMessages(messages);
          // A prior user turn is enough: answers are `system` rows, and every
          // answer follows a user row (typed, spoken or a quick-action label).
          const hasPriorChat = messages.some((m) => m.role === 'user');

          if (currentAttachments.length > 0) {
            prompt = `You are a helper. The user has provided a screenshot and a spoken question/command.
User said: "${question}"
${conversationContextForSubmit ? `\nPrior conversation context:\n${conversationContextForSubmit}\n` : ''}
Instructions:
1. Analyze the screenshot in the context of what the user said.
2. Provide a direct, helpful answer.
3. Be concise.`;
          } else {
            // Issue #552: live RAG answers from transcript chunks alone and
            // never sees prior chat. Referential follow-ups skip it and go the
            // typed-chat route below; self-contained questions still hit
            // ragQueryLive.
            followUpViaChat = shouldSkipLiveRagForChatFollowUp(question, { hasPriorChat });
            // Only a question ABOUT the meeting goes to the transcript search;
            // an interview question read out wants an answer, not a summary
            // of the meeting (spokenTurnAsksAboutMeeting, 2026-12-12).
            if (!followUpViaChat && spokenTurnAsksAboutMeeting(question)) {
              claimDesktopChat();
              const ragResult = await window.electronAPI.ragQueryLive?.(question, placeholderId);
              // Answered from the transcript, or stopped during the search
              // (its card is untied then): no chat stream will start for it.
              if (ragResult?.success || !desktopChatRowsRef.current.has(placeholderId)) {
                endBoundChatRow(placeholderId);
                return;
              }
            }

            prompt = `You are a real-time interview assistant. The user just repeated or paraphrased a question from their interviewer.
Instructions:
1. Extract the core question being asked
2. Provide a clear, concise, and professional answer that the user can say out loud
3. Keep the answer conversational but informative (2-4 sentences ideal)
4. Do NOT include phrases like "The question is..." - just give the answer directly
5. Format for speaking out loud, not for reading
${conversationContextForSubmit ? `\nPrior conversation context:\n${conversationContextForSubmit}\n` : ''}
Provide only the answer, nothing else.`;
          }

          claimDesktopChat();
          await window.electronAPI.streamGeminiChat(
            question,
            currentAttachments.length > 0 ? currentAttachments.map((s) => s.path) : undefined,
            followUpViaChat ? conversationContextForSubmit : prompt,
            // `liveQuestion`: a turn of this session (unlike a question about a
            // past meeting), so main decides the diagram contract for it with
            // the design that is on the table.
            // `parallel` + `clientRequestId`: an earlier question still being
            // answered keeps going in its own card (2026-12-13).
            followUpViaChat
              ? { liveQuestion: true, parallel: true, clientRequestId: placeholderId }
              : { skipSystemPrompt: true, liveQuestion: true, parallel: true, clientRequestId: placeholderId },
          );
        } catch (err) {
          // Its card is no longer tied to a stream (none will start, or it failed).
          const wasStopped = !desktopChatRowsRef.current.has(placeholderId) && streamingMsgIdRef.current !== placeholderId;
          forgetParked(boundChatKey(placeholderId));
          endBoundChatRow(placeholderId);
          // Stopped for a newer question past the limit, or by Stop: closed, not failed.
          if (wasStopped) return;
          const failed = failedLine(err);
          // This question's own row shows the error: replaced if it has no
          // words yet, else the error follows it. Found by id, never "the last
          // message", which may be a newer question's placeholder.
          const showFailure = (prev: Message[]) => {
            const idx = prev.findIndex((m) => m.id === placeholderId);
            if (idx !== -1 && !prev[idx].text) {
              const updated = [...prev];
              updated[idx] = { id: genMessageId(), role: 'system', ...failed };
              return updated;
            }
            return [...prev, { id: genMessageId(), role: 'system' as const, ...failed }];
          };
          // A newer question started while this invoke was awaiting: the
          // stream refs and the spinner are its own now.
          if (newestChatRowRef.current !== placeholderId) {
            setMessages(showFailure);
            return;
          }
          // R-17: a throw from invoke() never reaches the main process, so no
          // gemini-stream-error follows and nothing else releases the claim we
          // took above. Left set, it would pin the guard to 'desktop' and block
          // every phone turn — the bug this fix removes, inverted.
          awaitingChatStreamStartRef.current = false;
          chatStreamIdRef.current = null;
          chatStreamSourceRef.current = null;
          if (streamingMsgIdRef.current === placeholderId) {
            streamingMsgIdRef.current = null;
            streamingIntentRef.current = null;
            streamingTextRef.current = '';
          }
          setIsProcessing(false);
          setMessages(showFailure);
        }
      } finally {
        releaseAnswerLock();
      }
    } else {
      // Start recording - reset voice input state.
      // A previous Stop may still be collecting its transcript tail; starting
      // now would wipe voiceInput while that snapshot is being taken.
      if (answerStopInFlightRef.current) return;
      // Ambient AI Chat: main captured no audio for this meeting, so a
      // recording would draw "Listening..." with nothing able to arrive in it
      // (issue #679). Go where a Stop with nothing heard goes (issue #540).
      if (ambientChat.on) {
        setAmbientMicDismissed(false);
        void handlersRef.current.handleWhatToSay();
        return;
      }
      setVoiceInput('');
      voiceInputRef.current = '';
      setManualTranscript('');
      isRecordingRef.current = true; // Update ref immediately
      setIsManualRecording(true);

      // Ensure native audio is connected
      try {
        // Native audio is now managed by main process
        // await window.electronAPI.invoke('native-audio-connect');
      } catch (err) {
        // Already connected, that's fine
      }
    }
  };

  const selectSkill = useCallback((skill: SkillSummary) => {
    const prefix = inputValue.startsWith('$') ? '$' : '/';
    setInputValue(`${prefix}${skill.id} `);
    setSkillPickerIndex(0);
    textInputRef.current?.focus();
  }, [inputValue]);

  const handleManualSubmit = async () => {
    // Timing: the moment this request was accepted (content-free; see diagramTimings).
    diagramRequestAtRef.current = performance.now();
    warmDiagramRendererOnIdle();
    if (!inputValue.trim() && attachedContext.length === 0 && !pendingShotsRef.current.inFlight()) return;

    const rawUserText = inputValue;
    const userText = inputValue.trim();
    const nowMs = Date.now();
    if (manualSubmitInFlightRef.current) return;
    const last = lastManualSubmitRef.current;
    if (
      shouldDedupeManualSubmit({
        text: userText,
        lastText: last?.text ?? null,
        lastAtMs: last?.atMs ?? null,
        nowMs,
      })
    ) {
      return;
    }
    manualSubmitInFlightRef.current = true;
    lastManualSubmitRef.current = { text: userText, atMs: nowMs };
    analytics.trackChatQuestionSent();

    // Cleared now, before the wait below (2026-11-06): what is typed during
    // it is the next question, and clearing after the wait erased it.
    setInputValue('');

    // ⌘H then Enter in one motion: wait for a screenshot still capturing.
    let currentAttachments = attachedContext;
    for (const shot of await pendingShotsRef.current.settle()) {
      currentAttachments = addAttachment(currentAttachments, shot);
    }
    if (!userText && currentAttachments.length === 0) {
      // Empty input sent only for a capture that then failed: nothing to send.
      manualSubmitInFlightRef.current = false;
      lastManualSubmitRef.current = last;
      return;
    }

    // Clear the tray (the input was cleared before the wait above)
    setAttachedContext([]);

    // Seal any in-flight streaming rows from a previous turn before we
    // append the new user message + placeholder. Without this, the rAF
    // token coalescer (queueToken) can append tokens of the next stream
    // onto the prior row whenever the streaming intent matches —
    // surfacing as the next answer starting mid-sentence with leftover
    // text from the previous turn. Also flush any tokens still pending
    // in the rAF buffer so they land on the prior row, not the new one.
    // An answer of another intent still arriving (an Auto Answer) is parked
    // in its own row instead; the answer still arriving for an earlier overlay
    // question keeps going in its own card (2026-12-13).
    sealParkedStream('chat');
    parkChatForNewQuestion();
    flushToken();
    tokenBufRef.current.intent = '';
    tokenBufRef.current.text = '';
    if (tokenBufRef.current.raf !== null) {
      cancelAnimationFrame(tokenBufRef.current.raf);
      tokenBufRef.current.raf = null;
    }
    setMessages((prev) => sealStreamingRowsExcept(prev, parkedRowIds(parkedStreamsRef.current)));

    const userMessageId = genMessageId();
    setMessages((prev) => [
      ...prev,
      {
        id: userMessageId,
        role: 'user',
        text: userText || (currentAttachments.length > 0 ? 'Analyze this screenshot' : ''),
        hasScreenshot: currentAttachments.length > 0,
        screenshotPreview: currentAttachments[0]?.preview,
        screenshotPreviews: currentAttachments.map((a) => a.preview).filter(Boolean),
      },
    ]);

    // Scroll to bottom when user sends message
    scrollToLatest();

    if (directAssistEnabled) {
      try {
        const directPageContext = consumeDirectPageContext();
        if (directPageContext) {
          setMessages((prev) => prev.map((message) =>
            message.id === userMessageId
              ? {
                  ...message,
                  pageContext: {
                    title: directPageContext.title,
                    url: directPageContext.url,
                  },
                }
              : message,
          ));
        }
        await beginDirectAssist({
          source: 'typed',
          // Keep the user's typed instruction unchanged. Only an attachment-only
          // turn needs a deterministic fallback because it has no text to retain.
          currentRequest: rawUserText.trim().length > 0
            ? rawUserText
            : 'Analyze the attached screenshot.',
          imagePaths: currentAttachments.map((attachment) => attachment.path),
          pageContext: directPageContext,
          userMessageId,
        });
      } finally {
        manualSubmitInFlightRef.current = false;
      }
      return;
    }

    // Add placeholder for streaming response — wire queueToken to this row so
    // the first gemini-stream-token does not spawn a second streaming bubble.
    const placeholderId = genMessageId();
    // Tied to its own stream once main names it (parallelChatAnswers.mjs).
    desktopChatRowsRef.current.add(placeholderId);
    newestChatRowRef.current = placeholderId;
    streamingMsgIdRef.current = placeholderId;
    // Settings › Overlay › "Keep the answer's start in view" (#854).
    answerStartHoldIdRef.current = getKeepAnswerStartInView() ? placeholderId : null;
    streamingIntentRef.current = 'chat';
    streamingTextRef.current = '';
    streamingNodeRef.current = null;
    streamingRenderModeRef.current = 'imperative';
    if (streamingRafRef.current !== null) {
      cancelAnimationFrame(streamingRafRef.current);
      streamingRafRef.current = null;
    }
    if (streamingCodeRafRef.current !== null) {
      cancelAnimationFrame(streamingCodeRafRef.current);
      streamingCodeRafRef.current = null;
    }
    setMessages((prev) => [
      ...prev,
      {
        id: placeholderId,
        role: 'system',
        text: '',
        intent: 'chat',
        isStreaming: true,
      },
    ]);

    setIsExpanded(true);
    setIsProcessing(true);
    pinAnswerPanel();
    const conversationContextForSubmit = buildConversationContextFromMessages(messages);
    const mySubmit = ++manualSubmitSeqRef.current;

    try {
      // No RAG pre-flight here (issue #552). It used to intercept every typed
      // message during a live meeting and answer from transcript chunks alone,
      // returning before conversationContextForSubmit was ever sent — so a
      // follow-up like "do via stack" reached the model with no referent. The
      // V3 chat path now carries the conversation ring AND live-meeting
      // evidence (JIT semantic + raw transcript), so one transport serves
      // both the first question and the follow-up. The voice path keeps its
      // RAG query; its answers are recorded in main so this path can see them.

      // Pass imagePath if attached, AND conversation context
      // R-17: claim the desktop surface before the round-trip (see the note at
      // the other streamGeminiChat call site).
      // Until main names this question's stream, every desktop chat event is
      // an older question's and is dropped (isStaleDesktopChatEvent).
      awaitingChatStreamStartRef.current = true;
      chatStreamIdRef.current = null;
      chatStreamSourceRef.current = 'desktop';
      requestStartTimeRef.current = Date.now();
      // Sent: the next question may go while this one streams (main stops this
      // stream for it). The double-press dedupe above still applies.
      manualSubmitInFlightRef.current = false;
      await window.electronAPI.streamGeminiChat(
        userText || 'Analyze this screenshot',
        currentAttachments.length > 0 ? currentAttachments.map((s) => s.path) : undefined,
        conversationContextForSubmit, // Pass freshly-derived context so "answer this" works
        // An earlier question still being answered keeps going in its own card (2026-12-13).
        { parallel: true, clientRequestId: placeholderId },
      );
    } catch (err) {
      const wasStopped = !desktopChatRowsRef.current.has(placeholderId) && streamingMsgIdRef.current !== placeholderId;
      forgetParked(boundChatKey(placeholderId));
      endBoundChatRow(placeholderId);
      if (wasStopped) return;
      // This question's own card shows the error: replaced if it has no words
      // yet, else the error follows it. Found by id, never "the last message",
      // which may be a newer question's card.
      const failedOwn = failedLine(err);
      const showFailure = (prev: Message[]) => {
        const idx = prev.findIndex((m) => m.id === placeholderId);
        if (idx !== -1 && !prev[idx].text) {
          const updated = [...prev];
          updated[idx] = { id: genMessageId(), role: 'system', ...failedOwn };
          return updated;
        }
        return [...prev, { id: genMessageId(), role: 'system' as const, ...failedOwn }];
      };
      // A newer question (typed or spoken) started meanwhile: the claim and the
      // spinner are its own.
      if (newestChatRowRef.current !== placeholderId) {
        setMessages(showFailure);
        return;
      }
      // No stream will start for a send that failed.
      awaitingChatStreamStartRef.current = false;
      // R-17: release the claim taken above — see the note at the other call site.
      chatStreamIdRef.current = null;
      chatStreamSourceRef.current = null;
      if (streamingMsgIdRef.current === placeholderId) {
        streamingMsgIdRef.current = null;
        streamingIntentRef.current = null;
        streamingTextRef.current = '';
      }
      setIsProcessing(false);
      setMessages(showFailure);
    } finally {
      if (mySubmit === manualSubmitSeqRef.current) manualSubmitInFlightRef.current = false;
    }
  };

  // A button the user made (Settings › Overlay › Your buttons). It runs like
  // Define: main puts the button's contract in the system prompt as its
  // action, with the mode and the core rules, and reads the conversation as
  // context (llm/customButtons.ts); the answer streams into Recap's card.
  // With "Screenshot every press" the screen goes with it.
  const handleCustomButton = async (id: OverlayCustomButtonId) => {
    const button = getOverlayCustomButton(id);
    if (!button) return;
    const actionKey = `custom:${button.id}`;
    if (!tryBeginOverlayAction(actionKey)) return;
    setIsExpanded(true);
    setIsProcessing(true);
    setMessages((prev) => [
      ...prev,
      { id: genMessageId(), role: 'user', text: button.name, isQuickActionLabel: true },
    ]);
    analytics.trackCommandExecuted(button.screenshot ? 'custom_button_screenshot' : 'custom_button');

    let rowId: string | undefined;
    try {
      const imagePaths: string[] = [];
      if (button.screenshot) {
        waitingPressesRef.current.add(actionKey);
        try {
          const shot = await window.electronAPI.takeScreenshot();
          if (shot?.path) imagePaths.push(shot.path);
        } catch (err) {
          console.warn('[custom-button] screenshot failed; asking without it:', err);
        }
      }
      if (mutedPressesRef.current.has(actionKey) || !takesItsTurn(actionKey)) return; // stopped while the screen was read, or a later press is being answered
      rowId = prepareIntelligenceStreamPlaceholder('recap');
      // A button saved before its contract was written runs on the user's own words.
      // The description always goes too: the contract is short and can drop details.
      const instruction = button.instruction || button.prompt;
      const result = await window.electronAPI.generateCustomButton?.({ name: button.name, instruction, description: button.prompt, imagePaths, readMinutes: overlayCustomReadMinutes(button.prompt) });
      if (!result?.text) discardEmptyPlaceholder('recap', rowId);
    } catch (err) {
      if (rowId) discardEmptyPlaceholder('recap', rowId);
      setMessages((prev) => [
        ...prev,
        {
          id: genMessageId(),
          role: 'system',
          ...failedLine(err),
        },
      ]);
    } finally {
      endOverlayAction(actionKey);
      setIsProcessing(false);
    }
  };

  // Refresh the latest-handler ref on every render so the captured-key
  // listener (mounted with [] deps) calls the CURRENT closure, not a
  // stale snapshot from first render.
  handleManualSubmitRef.current = handleManualSubmit;

  const clearChat = () => {
    resetChatState();
  };

  // ── Diagram artifacts: per-window state the row renderer reads ──────────
  const diagramsEnabled = useDiagramsEnabled();
  // The newest answer row. Only it may start an automatic repair.
  const latestAnswerIdRef = useRef<string | null>(null);
  // Recomputed when the ROWS change (a row added, or a row's streaming flag
  // flipping), not when a streaming row's text grows: the signature below has
  // no text in it, so the reveal's per-frame commits cost nothing here.
  const diagramRowsSignature = useMemo(
    () => messages.map((m) => (m.role === 'system' ? `${m.id}:${m.isStreaming ? 1 : 0}` : '')).join('|'),
    [messages],
  );
  const messagesForDiagramsRef = useRef(messages);
  messagesForDiagramsRef.current = messages;
  useEffect(() => {
    let latestId: string | null = null;
    let lastValidSource: string | null = null;
    let previous: { beforeMsgId: string; source: string } | null = null;
    for (const m of messagesForDiagramsRef.current) {
      if (m.role !== 'system') continue;
      latestId = m.id;
      if (m.isStreaming) {
        if (lastValidSource) previous = { beforeMsgId: m.id, source: lastValidSource };
      } else if (mentionsVisualTag(m.text)) {
        const found = latestDiagramInAnswer(m.text);
        if (found) lastValidSource = found.source;
      }
    }
    latestAnswerIdRef.current = latestId;
    previousDiagramRef.current = previous;
  }, [diagramRowsSignature]);

  // A repaired block drew. Put the working source into the answer that held
  // the broken one — exact-source match only, so it cannot land in another
  // answer — so copy, export, a reopened meeting and the next follow-up all
  // see the diagram that is actually on screen. Stable identity ([]): the
  // card's memo comparator and the row renderer both depend on it.
  const handleDiagramRepaired = useCallback((originalSource: string, repairedSource: string) => {
    // Remembered for the text still to be committed by the running stream.
    const repairs = diagramRepairsRef.current;
    repairs.delete(originalSource);
    repairs.set(originalSource, repairedSource);
    while (repairs.size > 24) {
      const oldest = repairs.keys().next().value;
      if (oldest === undefined) break;
      repairs.delete(oldest);
    }
    setMessages((prev) => {
      let changed = false;
      const next = prev.map((m) => {
        if (m.role !== 'system' || !mentionsVisualTag(m.text)) return m;
        const text = replaceMermaidSource(m.text, originalSource, repairedSource);
        if (text === m.text) return m;
        changed = true;
        return { ...m, text };
      });
      return changed ? next : prev;
    });
    // Direct Assist's history is this surface's conversation state: the next
    // follow-up must start from the diagram that works, not the broken one.
    directAssistHistoryRef.current = directAssistHistoryRef.current.map((turn) =>
      turn.role === 'assistant' && mentionsVisualTag(turn.content)
        ? { ...turn, content: replaceMermaidSource(turn.content, originalSource, repairedSource) }
        : turn,
    );
  }, []);

  // The newest answer's diagram changed height on its own (the drawing arrived
  // after the last text commit): keep following the bottom, exactly as a text
  // commit would. followStreamBottom honours a scroll-up by the user.
  const handleDiagramLayout = useCallback(() => {
    requestAnimationFrame(() => followStreamBottom());
  }, [followStreamBottom]);

  // PERF: useCallback so MessageRow's memo comparator can rely on a stable
  // function identity. Deps are the things the closure actually reads that
  // can change: theme + memoized markdown components + memoized appearance.
  // setMessages is a stable React setter and isLightTheme drives both the
  // other deps so its inclusion is mostly defensive.
  const renderMessageText = useCallback(
    (msg: Message) => {
      const labelColorClass = isLightSurface ? 'text-slate-500' : 'text-slate-400';
      const headerBorderClass = isLightSurface ? 'border-b pb-1.5 border-black/5' : 'border-b pb-1.5 border-white/5';

      // ── Imperative streaming short-circuit ──────────────────────────────
      // While the message is mid-stream, render a plain div with a ref so
      // queueToken can write rendered markdown HTML directly to the DOM node
      // without going through React reconciliation.
      // On stream completion, flushToken() resets streamingMsgIdRef and the
      // next render falls through to the normal intent-specific path below.
      //
      // isActiveReactCodeStream also requires msg.text to already satisfy the
      // SAME condition the "Code Solution" branch below checks —
      // `msg.isCode || msg.text.includes('```')`. streamingRenderModeRef
      // flips to 'react-code' the instant the RAW, unpaced arrived text
      // (streamingTextRef.current) contains a fence, but msg.text is the
      // PACED, revealed prefix (commitRevealedCodeText), which lags behind
      // by design (the reveal ticker's smoothing buffer + rate cap). Without
      // this extra check, there was a real window — between the mode flip
      // and msg.text catching up to the fence — where neither this
      // thinking-dots branch NOR the Code Solution branch below matched:
      // the row fell through to a generic/default render with nothing to
      // show ("the dot is gone and it's back to the response card" with a
      // blank/empty body). Tying this flag to msg.text instead of the raw
      // mode ref keeps something rendering until there's real content to
      // hand off to, and is safe to leave permanently true afterwards: once
      // the paced text contains a fence it never loses it (reveal only
      // grows forward).
      // A drawing is on its way: the ARRIVED text holds a visual fence the paced
      // text has not reached yet. Its lead is prose, and it was on screen as
      // formatted Markdown a frame ago (the imperative path). It goes straight
      // to the Markdown renderer the finished answer uses — the raw-text
      // branch below showed it as literal "**"/"#"/"-" until the reveal caught
      // up with the fence, then formatted it again.
      const preFenceDiagramStream =
        msg.id === streamingMsgIdRef.current &&
        streamingRenderModeRef.current === 'react-code' &&
        diagramsEnabled &&
        msg.role === 'system' &&
        Boolean(msg.text) &&
        !msg.isCode &&
        hasOpeningMermaidFence(streamingTextRef.current);
      const isActiveReactCodeStream =
        msg.id === streamingMsgIdRef.current &&
        streamingRenderModeRef.current === 'react-code' &&
        // …or a tilde-fenced diagram, which has no backtick fence at all.
        (msg.isCode || msg.text.includes('```') || hasOpeningMermaidFence(msg.text) || preFenceDiagramStream);
      // A parked answer (another took the slot while it was arriving) is
      // painted from React state through the same Markdown and diagram
      // renderer a finished answer uses, still marked streaming, so a diagram
      // being written shows as being generated, not as raw Mermaid or cut off.
      const isParkedRow = msg.role === 'system' && Boolean(msg.isStreaming) && isParkedRowId(parkedStreamsRef.current, msg.id);
      if (isParkedRow && !msg.text) {
        return (
          <div
            key="parked-thinking"
            className="w-full ai-response-card my-2.5 min-h-[24px] transition-opacity duration-200 markdown-content text-ov-14 leading-relaxed natively-streaming-answer"
          >
            <div className="flex items-center min-h-[24px] py-0.5">
              <span className="natively-thinking-label text-ov-13">{t('Thinking')}</span>
            </div>
          </div>
        );
      }
      if (msg.isStreaming && msg.role === 'system' && !msg.isNegotiationCoaching && !isActiveReactCodeStream && !isParkedRow) {
        // React-code pre-fence gap: streamingRenderModeRef already flipped to
        // 'react-code' (the raw arrived text has a fence) but the paced
        // msg.text hasn't caught up to it yet — isActiveReactCodeStream above
        // is deliberately false for exactly this window. The ref-registered
        // imperative div a few lines down is the WRONG destination here:
        // queueToken wipes that node's innerHTML the instant it flips modes,
        // and revealTick's react-code branch paints via commitRevealedCodeText
        // (a plain setMessages), never paintRevealedNow — nothing imperative
        // writes to the ref node in this mode anymore. Reusing that branch
        // would render blank the moment msg.text becomes non-empty (its
        // isThinking flips false, killing the label, with no React child to
        // fill the gap). Render straight off msg.text/React state instead —
        // the label while still empty, paced text + cursor once content has
        // arrived — the SAME shape (raw text + sibling cursor span, not
        // ReactMarkdown) as the "handoff gap" block further below. Raw text
        // is deliberate, not a shortcut: ReactMarkdown wraps text in a
        // block-level <p>, which pushes a sibling cursor span onto its own
        // line below the text instead of sitting inline at the live edge —
        // confirmed by a standalone repro rendering this exact JSX. A
        // transient literal "**"/"-" before the markdown closes is the
        // accepted tradeoff elsewhere in this same streaming path (e.g. the
        // unclosed-fence code preview below); a cursor floating on its own
        // line reads as visibly broken, so raw text wins here.
        //
        // CRITICAL: this branch deliberately uses a DIFFERENT key
        // ("streaming-precode") than the ref-registered imperative div right
        // below (key="streaming"), even though both represent "the same
        // streaming row mid-flight". Reusing "streaming" here would make
        // React RECONCILE instead of unmount when this branch takes over
        // from the imperative one — i.e. diff this branch's real React
        // children against the imperative div's last-known-to-React
        // children (typically the label, since msg.text/React state never
        // changes during imperative-mode streaming). But the imperative
        // div's ACTUAL dom contents were long since overwritten out-of-band
        // by paintRevealedNow's `node.innerHTML = ...` (math-aware rendered output)
        // — React's fiber has no idea. If React then tried to reconcile
        // (not unmount) that div's children against ITS stale record, it
        // would attempt to remove a child DOM node that innerHTML already
        // detached, which throws (or at best corrupts the tree) — the same
        // family of DOM-ownership bug the key="streaming" mechanism further
        // below exists to prevent for the imperative-to-finalized-card
        // handoff. A distinct key forces a clean unmount/mount here too:
        // unmounting removes the whole `node` element in one shot (no
        // per-child diffing), so the mismatch between React's fiber and the
        // real DOM never gets exercised.
        if (msg.id === streamingMsgIdRef.current && streamingRenderModeRef.current === 'react-code') {
          const isThinking = !msg.text;
          return (
            <div
              key="streaming-precode"
              className="w-full ai-response-card my-2.5 min-h-[24px] transition-opacity duration-200 markdown-content whitespace-pre-wrap text-ov-14 leading-relaxed natively-streaming-answer"
            >
              {isThinking ? (
                <div className="flex items-center min-h-[24px] py-0.5">
                  <span className="natively-thinking-label text-ov-13">{t('Thinking')}</span>
                </div>
              ) : (
                msg.text
              )}
            </div>
          );
        }
        if (msg.id === streamingMsgIdRef.current) {
          // CRITICAL: key="streaming" forces React to UNMOUNT this div (taking
          // the imperative innerHTML with it) when the row transitions to the
          // finalized "Code Solution" / "Say this" / etc. branches below. Those
          // branches return a div with no key — React sees different keys and
          // mounts a fresh DOM node instead of reusing this one.
          //
          // Without the key, React reuses the same <div> across the streaming
          // and finalized JSX (same type, same position). The fiber's child list
          // says []  (the streaming JSX has no children), so on reconciliation
          // React APPENDS the new finalized children to whatever innerHTML the
          // imperative path wrote — the user sees the streaming markdown
          // STACKED on top of the React-rendered "Code Solution" tree, which is
          // exactly the duplicate-answer bug.
          return (
            <div
              key="streaming"
              ref={(el) => registerStreamingNode(msg.id, el)}
              className="w-full ai-response-card my-2.5 min-h-[24px] transition-opacity duration-200 markdown-content whitespace-pre-wrap text-ov-14 leading-relaxed natively-streaming-answer"
            >
              {/*
               * Shimmering "Thinking..." label INSIDE the streaming bubble. Renders
               * while no tokens have arrived yet (text === ''). When the first
               * token lands, queueToken's mid-stream path does
               *   streamingNodeRef.current.textContent = streamingTextRef.current
               * which REPLACES these React-rendered children with a text node,
               * and the subsequent RAF replaces that with math-aware rendered HTML.
               *
               * React's fiber still thinks the child is this label — but
               * because we never re-trigger the streaming branch with
               * different JSX while text is flowing, no reconciliation kicks
               * in and the imperative DOM persists. Once the row finalizes,
               * key="streaming" causes a full unmount, so the label-vs-text
               * discrepancy never causes a reconciliation conflict.
               *
               * The outer div's className must stay constant across isThinking
               * — it is never re-rendered by React while tokens stream in (the
               * imperative writes above bypass reconciliation), so any
               * isThinking-conditional class here would freeze at whichever
               * value was present on first paint. That is also why the label
               * takes its colours from the --overlay-text-* tokens in CSS
               * rather than from the `isLightTheme` prop: the class string
               * here stays constant, so there is nothing to freeze. Its
               * layout (flex/items-center) lives on the inner wrapper below,
               * which unmounts cleanly once real text arrives.
               *
               * Placing the label INSIDE the bubble (instead of as a separate
               * pill below the message list) gives the classic messaging
               * "typing indicator" UX — the word appears where the answer
               * will, then smoothly hands off to the answer text.
               */}
              {!msg.text && (
                <div className="flex items-center min-h-[24px] py-0.5">
                  <span className="natively-thinking-label text-ov-13">{t('Thinking')}</span>
                </div>
              )}
            </div>
          );
        }
        // Handoff gap after flushToken(): imperative ref cleared but React has
        // not yet reconciled — keep showing accumulated text instead of blank.
        if (msg.text) {
          return (
            <div key="streaming" className="w-full ai-response-card my-2.5 transition-opacity duration-200 markdown-content whitespace-pre-wrap text-ov-14 leading-relaxed">
              {msg.text}
            </div>
          );
        }
      }
      // ────────────────────────────────────────────────────────────────────

      // Negotiation coaching card takes priority
      if (msg.isNegotiationCoaching && msg.negotiationCoachingData) {
        return (
          <NegotiationCoachingCard
            {...msg.negotiationCoachingData}
            phase={msg.negotiationCoachingData.phase as any}
            interfaceTheme={interfaceTheme}
            isLightTheme={isLightTheme}
            onSilenceTimerEnd={() => {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === msg.id
                    ? {
                        ...m,
                        negotiationCoachingData: m.negotiationCoachingData
                          ? { ...m.negotiationCoachingData, showSilenceTimer: false }
                          : undefined,
                      }
                    : m,
                ),
              );
            }}
          />
        );
      }

      // Code-containing messages get special styling
      // We split by code blocks to keep the "Code Solution" UI intact for the code parts
      // But use ReactMarkdown for the text parts around it
      if (msg.isCode || (msg.role === 'system' && (msg.text.includes('```') || hasOpeningMermaidFence(msg.text) || preFenceDiagramStream))) {
        // Teleprompter gist on CODE answers (live report 2026-08-23:
        // "[[GIST]] Use a hash map for O(n) lookup" painted literally): this
        // branch returned before the gist split below ever ran, so every
        // fenced answer rendered the marker as text. Split it off here and
        // render the same bottom chip the prose surfaces use.
        const { body: codeGistBody, gist: codeGistLine } = splitGistLine(msg.text);
        const parts = codeGistBody.split(/(```[\s\S]*?(?:```|$))/g);

        // One fenced CODE part → the code card. Shared by the code-only path
        // (the regex split above, unchanged) and the diagram path below.
        const renderFencePart = (part: string, key: React.Key): React.ReactNode => {
          // Language class allows +/#/- so c++, objective-c, f# match.
          const match = part.match(/```([\w+#-]*)\s+([\s\S]*?)(?:```|$)/);
          const lang = match && match[1] ? match[1] : '';
          // Raw, UNTRIMMED — see below for why the streaming path
          // must not trim this.
          const rawCode = match && match[2]
            ? match[2]
            : part.replace(/^```[\w+#-]*\s*/, '').replace(/```$/, '');
          // Still-open fence on a still-streaming row → the
          // per-completed-line preview (kills the flicker, adds
          // the per-line reveal fade). Anything else (already
          // closed, or streaming already ended) → the static,
          // full-context-highlighted block, same as always.
          if (isUnclosedCodeFencePart(part) && msg.isStreaming) {
            // Deliberately NOT .trim()'d: splitStreamingCodeLines
            // decides "this line is complete" by finding a
            // trailing \n. Trimming it here would strip the most
            // recently arrived line's newline the instant it
            // lands (before the NEXT character confirms there's
            // more text after it), so that line would render as
            // the unhighlighted in-progress line for one extra
            // tick, then flip to highlighted-and-faded-in a tick
            // late — a small but real one-tick color pop on every
            // single line. The static HighlightedCode path below
            // still trims (rawCode.trim()) since a finalized block
            // should never show a stray trailing blank line.
            return (
              <StreamingHighlightedCode
                key={key}
                code={rawCode}
                lang={lang}
                isLightTheme={isLightTheme}
                codeTheme={codeTheme}
                codeBlockClass={codeBlockClass}
                codeHeaderClass={codeHeaderClass}
                codeHeaderTextClass={codeHeaderTextClass}
                codeLineNumberColor={codeLineNumberColor}
                appearance={appearance}
                isModernTheme={isModernTheme}
                isGlassTheme={isGlassTheme}
                showCodeHeader={showCodeHeader}
              />
            );
          }
          return (
            <HighlightedCode
              key={key}
              code={rawCode.trim()}
              lang={lang}
              isLightTheme={isLightTheme}
              codeTheme={codeTheme}
              codeBlockClass={codeBlockClass}
              codeHeaderClass={codeHeaderClass}
              codeHeaderTextClass={codeHeaderTextClass}
              codeLineNumberColor={codeLineNumberColor}
              appearance={appearance}
              isModernTheme={isModernTheme}
              isGlassTheme={isGlassTheme}
              showCodeHeader={showCodeHeader}
            />
          );
        };
        // Regular text - Render with Markdown
        const renderProsePart = (part: string, key: React.Key): React.ReactNode => (
          <div key={key} className="markdown-content">
            <ReactMarkdown
              remarkPlugins={REMARK_PLUGINS}
              rehypePlugins={REHYPE_PLUGINS}
              components={mdComponents.codeText}
            >
              {normalizeFinalizedMarkdownMath(part)}
            </ReactMarkdown>
          </div>
        );

        // ── Diagram artifacts ────────────────────────────────────────────
        // A ```mermaid block is drawn as a diagram card. Dispatch is on the
        // block's own tag — never on the action that produced the answer and
        // never by guessing at untagged code. The shared fence scanner decides
        // what is a complete block, so a closing fence that is still arriving
        // is not mistaken for one. With the feature switched off this path is
        // skipped and a Mermaid block is the ordinary code card it always was.
        const diagramParse = diagramsEnabled && mayHoldMermaidFence(codeGistBody, Boolean(msg.isStreaming))
          ? parseFencedBlocks(codeGistBody, { final: !msg.isStreaming })
          : null;
        const hasDiagram = Boolean(diagramParse && (
          diagramParse.blocks.some(isVisualBlock)
          || (msg.isStreaming && isMermaidOpeningTail(diagramParse.tail))
        ));
        const renderedParts: React.ReactNode[] = [];
        if (hasDiagram && diagramParse) {
          // Keys follow each block's own ordinal, so nothing remounts as the
          // answer grows or when the authoritative final text replaces it.
          let lead = '';
          diagramParse.blocks.forEach((block, i) => {
            if (block.kind === 'prose') {
              if (block.text.trim()) {
                renderedParts.push(renderProsePart(block.text, `p${i}`));
                lead = block.text;
              }
              return;
            }
            const fence = block as FenceBlock;
            if (isVisualBlock(fence)) {
              const before = previousDiagramRef.current;
              renderedParts.push(
                <DiagramArtifact
                  key={`d${fence.diagramIndex}`}
                  // What the block is written in decides what draws it: Mermaid,
                  // the chart adapter, or a notation adapter.
                  kind={fence.kind as 'mermaid' | 'chart' | 'notation'}
                  artifactId={`${msg.id}:d${fence.diagramIndex}`}
                  turnId={msg.id}
                  source={fence.source}
                  info={fence.info}
                  complete={fence.closed}
                  streaming={Boolean(msg.isStreaming)}
                  description={describeDiagramFromLead(lead)}
                  // An update still being written keeps the last valid version
                  // of the SAME design on screen (decided from shared
                  // component names — a fresh design shows no "previous").
                  previousSource={!fence.closed && msg.isStreaming && before?.beforeMsgId === msg.id
                    ? previousVersionFor(fence.source, before.source)
                    : undefined}
                  // One bounded automatic repair, for the newest answer only,
                  // and never after the user pressed Stop on it.
                  allowAutoRepair={latestAnswerIdRef.current === msg.id && !diagramRepairBlockedRef.current.has(msg.id)}
                  onRepaired={handleDiagramRepaired}
                  // Only the newest answer follows the bottom; an older row
                  // redrawing (a theme change) must not move the scroll.
                  onLayout={latestAnswerIdRef.current === msg.id ? handleDiagramLayout : undefined}
                  themeKey={`${isLightTheme ? 'l' : 'd'}:${interfaceTheme ?? 'default'}`}
                />,
              );
              return;
            }
            // Ordinary code in a mixed answer keeps the code card. A plain
            // backtick fence is passed through byte for byte (exactly what the
            // regex split would have produced); a tilde or indented fence is
            // normalised to that form.
            const raw = codeGistBody.slice(fence.start, fence.end);
            const plain = fence.fenceChar === '`' && fence.fenceLength === 3 && raw.startsWith('```');
            const part = plain
              ? (fence.closed ? raw.replace(/\s+$/, '') : raw)
              : `\`\`\`${fence.lang}\n${fence.source}${fence.closed ? '\n```' : ''}`;
            renderedParts.push(renderFencePart(part, `c${fence.fenceIndex}`));
          });
          // A fence line still being typed: a code fence shows at once, as it
          // always has; one that is turning into ```mermaid stays hidden so
          // the card never appears first as an empty code block.
          if (msg.isStreaming && diagramParse.tail.kind === 'opening-fence' && !isMermaidOpeningTail(diagramParse.tail)) {
            renderedParts.push(renderFencePart(diagramParse.tail.text.trimStart(), 'tail'));
          }
        } else {
          // Keys match the diagram path above (p<block>, c<fence>), so a code
          // card or a paragraph already on screen is not torn down and rebuilt
          // when a visual fence shows up later in the same answer.
          let blockOrdinal = 0;
          let fenceOrdinal = 0;
          parts.forEach((part, i) => {
            if (!part) {
              // An empty piece of the split (an answer that opens with a
              // fence): rendered as it always was, and not counted.
              renderedParts.push(renderProsePart(part, `e${i}`));
              return;
            }
            if (part.startsWith('```')) {
              renderedParts.push(renderFencePart(part, `c${fenceOrdinal}`));
              fenceOrdinal += 1;
            } else {
              renderedParts.push(renderProsePart(part, `p${blockOrdinal}`));
            }
            blockOrdinal += 1;
          });
        }
        return (
          // code-card-mount-in: a one-time cross-fade (@starting-style, see
          // index.css) for the FIRST render of this branch — i.e. exactly
          // the instant a streaming row hands off from the imperative
          // prose bubble (thinking dots / plain reveal text) to this
          // React-rendered code-solution layout. React reuses this div's
          // identity across every later tick (same position, same type),
          // so the fade fires once at the handoff and never again — a
          // deliberate cross-fade instead of the hard, silent DOM swap the
          // "different layout before vs after" complaint was describing.
          <div className="w-full ai-response-card my-2.5 transition-opacity duration-200 relative group code-card-mount-in">
            {/* Answer cards carry no copy button; the only copy action is
                the code block's own (CodeBlockChrome, on the headerless dark
                code theme). */}
            <div className={`space-y-2 text-ov-15 leading-relaxed${hasDiagram ? ' diagram-answer-parts' : ''}`}>
              {renderedParts}
              {codeGistLine ? <div className="overlay-gist-chip">{codeGistLine}</div> : null}
            </div>
          </div>
        );
      }

      // Teleprompter gist: a trailing [[GIST]] line is display metadata, not
      // spoken text — split it off the finalized answer and render it as a
      // bottom summary chip on the spoken-answer surfaces below. Copy actions
      // get the body without the marker.
      const { body: gistBody, gist: gistLine } = splitGistLine(msg.text);
      const gistChip = gistLine ? <div className="overlay-gist-chip">{gistLine}</div> : null;

      // Custom Styled Labels (Shorten, Recap, Follow-up) - also use Markdown for content
      if (msg.intent === 'shorten') {
        return (
          <div className="w-full ai-response-card my-2.5 transition-opacity duration-200 relative group">
            <div className="text-ov-14 leading-relaxed markdown-content">
              <ReactMarkdown
                remarkPlugins={REMARK_PLUGINS}
                rehypePlugins={REHYPE_PLUGINS}
                components={mdComponents.shortenText}
              >
                {normalizeFinalizedMarkdownMath(gistBody)}
              </ReactMarkdown>
              {gistChip}
            </div>
          </div>
        );
      }

      if (msg.intent === 'recap') {
        return (
          <div className="w-full ai-response-card my-2.5 transition-opacity duration-200 relative group">
            <div className="text-ov-14 leading-relaxed markdown-content">
              <ReactMarkdown
                remarkPlugins={REMARK_PLUGINS}
                rehypePlugins={REHYPE_PLUGINS}
                components={mdComponents.recapText}
              >
                {normalizeFinalizedMarkdownMath(gistBody)}
              </ReactMarkdown>
              {gistChip}
            </div>
          </div>
        );
      }

      if (msg.intent === 'follow_up_questions') {
        return (
          <div className="w-full ai-response-card my-2.5 transition-opacity duration-200 relative group">
            <div className="text-ov-14 leading-relaxed markdown-content">
              <ReactMarkdown
                remarkPlugins={REMARK_PLUGINS}
                rehypePlugins={REHYPE_PLUGINS}
                components={mdComponents.followUpQuestionsText}
              >
                {normalizeFinalizedMarkdownMath(msg.text)}
              </ReactMarkdown>
            </div>
          </div>
        );
      }

      if (msg.intent === 'what_to_answer') {
        // Split text by code blocks (Handle unclosed blocks at EOF).
        // gistBody (not msg.text): the [[GIST]] line renders as the chip below.
        const parts = gistBody.split(/(```[\s\S]*?(?:```|$))/g);

        return (
          <div className="w-full ai-response-card my-2.5 transition-opacity duration-200 relative group">
            <div className="text-ov-14 leading-relaxed">
              {parts.map((part, i) => {
                if (part.startsWith('```')) {
                  // Robust matching: handles unclosed blocks for streaming (```...$)
                  const match = part.match(/```(\w*)\s+([\s\S]*?)(?:```|$)/);

                  // Fallback logic: if it starts with ticks, treat as code (even if unclosed)
                  if (match || part.startsWith('```')) {
                    const lang = match && match[1] ? match[1] : 'python';
                    let code = '';

                    if (match && match[2]) {
                      code = match[2].trim();
                    } else {
                      // Manual strip if regex failed
                      code = part
                        .replace(/^```\w*\s*/, '')
                        .replace(/```$/, '')
                        .trim();
                    }

                    return (
                      <HighlightedCode
                        key={i}
                        code={code}
                        lang={lang}
                        isLightTheme={isLightTheme}
                        codeTheme={codeTheme}
                        codeBlockClass={codeBlockClass}
                        codeHeaderClass={codeHeaderClass}
                        codeHeaderTextClass={codeHeaderTextClass}
                        codeLineNumberColor={codeLineNumberColor}
                        appearance={appearance}
                        isModernTheme={isModernTheme}
                        isGlassTheme={isGlassTheme}
                        showCodeHeader={showCodeHeader}
                      />
                    );
                  }
                }
                // Regular text - Render Markdown
                return (
                  <div key={i} className="markdown-content">
                    <ReactMarkdown
                      remarkPlugins={REMARK_PLUGINS}
                      rehypePlugins={REHYPE_PLUGINS}
                      components={mdComponents.whatToAnswerText}
                    >
                      {normalizeFinalizedMarkdownMath(part)}
                    </ReactMarkdown>
                  </div>
                );
              })}
              {gistChip}
            </div>
          </div>
        );
      }

      // Fallback for general system/chat messages to ensure they maintain card structure after streaming ends
      if (msg.role === 'system' && !msg.isNegotiationCoaching) {
        return (
          <div className="w-full ai-response-card my-2.5 transition-opacity duration-200 relative group">
            <div className="text-ov-14 leading-relaxed markdown-content">
              <ReactMarkdown
                remarkPlugins={REMARK_PLUGINS}
                rehypePlugins={REHYPE_PLUGINS}
                components={mdComponents.standard}
              >
                {normalizeFinalizedMarkdownMath(gistBody)}
              </ReactMarkdown>
              {gistChip}
            </div>
          </div>
        );
      }

      // Standard Text Messages (e.g. from User or Interviewer)
      // We still want basic markdown support here too
      return (
        <div className="markdown-content">
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={REHYPE_PLUGINS}
            components={mdComponents.standard}
          >
            {normalizeFinalizedMarkdownMath(msg.text)}
          </ReactMarkdown>
        </div>
      );
    },
    // `t` is useCallback(..., [lang]) in i18n.tsx — its identity is stable
    // across renders and changes only on a language switch, so listing it
    // keeps the thinking label translatable without costing MessageRow its
    // React.memo bailout (which compares this callback by identity).
    // diagramsEnabled: flipping the switch must re-dispatch every row (a
    // Mermaid block is a diagram card when on, a code card when off).
    // handleDiagramRepaired is stable ([]).
    [isLightTheme, isLightSurface, mdComponents, appearance, t, diagramsEnabled, handleDiagramRepaired, handleDiagramLayout, interfaceTheme],
  );

  // We use a ref to hold the latest handlers to avoid re-binding the event listener on every render
  const handlersRef = useRef({
    handleWhatToSay,
    handleFollowUp,
    handleFollowUpQuestions,
    handleRecap,
    handleAnswerNow,
    handleClarify,
    handleCodeHint,
    handleBrainstorm,
  });

  // Update ref on every render so the event listener always access latest state/props
  handlersRef.current = {
    handleWhatToSay,
    handleFollowUp,
    handleFollowUpQuestions,
    handleRecap,
    handleAnswerNow,
    handleClarify,
    handleCodeHint,
    handleBrainstorm,
  };

  useEffect(() => {
    // ── Continuous, frame-rate-independent scroll with momentum ──
    // Velocity is integrated against real elapsed time so 60Hz, 120Hz, and
    // dropped-frame paths all produce the same physical speed. While a key
    // is held we ease velocity up to TERMINAL; on release we decay it
    // exponentially, which is what makes the stop feel weighted instead of
    // snapped. Sub-pixel motion is preserved via a fractional accumulator,
    // and we write `scrollTop` directly to bypass any browser scroll-behavior
    // smoothing that would fight the loop.
    const TERMINAL_VELOCITY = 1400; // px/s at full hold
    const ACCEL_SECONDS = 0.18; // time to reach terminal from rest
    const DECAY_HALF_LIFE = 0.09; // seconds for velocity to halve after release
    const DECAY_K = Math.LN2 / DECAY_HALF_LIFE;
    const MIN_VELOCITY = 6; // px/s — snap to 0 below this
    const MAX_FRAME_DT = 0.05; // clamp to absorb tab-throttle hiccups

    let direction: -1 | 0 | 1 = 0; // -1 up, 0 idle, 1 down (or both up+down → 0)
    let upHeld = false;
    let downHeld = false;
    let velocity = 0; // signed px/s
    let positionFraction = 0; // sub-pixel accumulator
    let lastTs = 0;
    let rafId: number | null = null;

    const recomputeDirection = () => {
      direction = upHeld === downHeld ? 0 : upHeld ? -1 : 1;
    };

    const tick = (ts: number) => {
      const container = scrollContainerRef.current;
      if (!container) {
        rafId = null;
        lastTs = 0;
        return;
      }
      if (lastTs === 0) lastTs = ts;
      const dt = Math.min((ts - lastTs) / 1000, MAX_FRAME_DT);
      lastTs = ts;

      if (direction !== 0) {
        const target = direction * TERMINAL_VELOCITY;
        const step = (TERMINAL_VELOCITY / ACCEL_SECONDS) * dt;
        if (Math.abs(target - velocity) <= step) velocity = target;
        else velocity += Math.sign(target - velocity) * step;
      } else {
        velocity *= Math.exp(-DECAY_K * dt);
        if (Math.abs(velocity) < MIN_VELOCITY) velocity = 0;
      }

      // Cache layout reads once per frame, then a single scrollTop write.
      const maxScroll = container.scrollHeight - container.clientHeight;
      const current = container.scrollTop;
      const move = velocity * dt + positionFraction;
      const intMove = Math.trunc(move);
      positionFraction = move - intMove;

      if (intMove !== 0) {
        let next = current + intMove;
        if (next <= 0) {
          next = 0;
          if (velocity < 0) {
            velocity = 0;
            positionFraction = 0;
          }
        } else if (next >= maxScroll) {
          next = maxScroll;
          if (velocity > 0) {
            velocity = 0;
            positionFraction = 0;
          }
        }
        if (next !== current) container.scrollTop = next;
      }

      if (direction !== 0 || velocity !== 0) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
        lastTs = 0;
        positionFraction = 0;
      }
    };

    const startScrollLoop = () => {
      if (rafId === null) rafId = requestAnimationFrame(tick);
    };
    const releaseScroll = () => {
      upHeld = false;
      downHeld = false;
      recomputeDirection();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const {
        handleWhatToSay,
        handleFollowUp,
        handleFollowUpQuestions,
        handleRecap,
        handleAnswerNow,
        handleClarify,
        handleCodeHint,
        handleBrainstorm,
      } = handlersRef.current;

      // Chat Shortcuts (Scope: Local to Chat/Overlay usually, but we allow them here if focused)
      if (isShortcutPressed(e, 'whatToAnswer')) {
        e.preventDefault();
        handleWhatToSay();
      } else if (isShortcutPressed(e, 'clarify')) {
        e.preventDefault();
        handleClarify();
      } else if (isShortcutPressed(e, 'followUp')) {
        e.preventDefault();
        handleFollowUpQuestions();
      } else if (isShortcutPressed(e, 'dynamicAction4')) {
        e.preventDefault();
        handleRecap();
      } else if (isShortcutPressed(e, 'answer')) {
        e.preventDefault();
        handleAnswerNow();
      } else if (isShortcutPressed(e, 'codeHint')) {
        e.preventDefault();
        handleCodeHint();
      } else if (isShortcutPressed(e, 'brainstorm')) {
        e.preventDefault();
        handleBrainstorm();
      } else if (isShortcutPressed(e, 'scrollUp')) {
        e.preventDefault();
        // Detach from the bottom now, not after the scroll listener notices —
        // but only if the chat can actually scroll up.
        const chat = scrollContainerRef.current;
        if (chat && canScrollUp(chat)) armAutoScrollInterrupt();
        upHeld = true;
        recomputeDirection();
        startScrollLoop();
      } else if (isShortcutPressed(e, 'scrollDown')) {
        e.preventDefault();
        downHeld = true;
        recomputeDirection();
        startScrollLoop();
      } else if (isShortcutPressed(e, 'moveWindowUp') || isShortcutPressed(e, 'moveWindowDown')) {
        // Prevent default scrolling when moving window
        e.preventDefault();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      // Users typically lift the modifier (Cmd/Ctrl) first, so releasing
      // either it or the arrow ends the hold and lets momentum decay.
      if (e.key === 'ArrowUp') {
        upHeld = false;
        recomputeDirection();
      } else if (e.key === 'ArrowDown') {
        downHeld = false;
        recomputeDirection();
      } else if (e.key === 'Meta' || e.key === 'Control') {
        releaseScroll();
      }
    };

    // Window blur swallows keyup; reset to avoid stuck scrolling.
    const handleBlur = () => releaseScroll();

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [isShortcutPressed, armAutoScrollInterrupt]);

  // General Global Shortcuts (Rebindable)
  // We listen here to handle them when the window is focused (renderer side)
  // Global shortcuts (when window blurred) are handled by Main process -> GlobalShortcuts
  // But Main process events might not reach here if we don't listen, or we want unified handling.
  // Actually, KeybindManager registers global shortcuts. If they are registered as global,
  // Electron might consume them before they reach here?
  // 'toggle-app' is Global.
  // 'toggle-visibility' is NOT Global in default config (isGlobal: false), so it depends on focus.
  // So we MUST listen for them here.

  // Active Window Screenshot (#849): one handler for the initial ref and the
  // per-render update below. Tracked like takeScreenshot (a send pressed while
  // it captures takes it along; src/lib/activeWindowShot.mjs). A failure
  // expands the overlay, as an attached capture does: collapsed, the notice
  // would expire unseen.
  const activeWindowScreenshot = async () => {
    try {
      await runActiveWindowShot({
        capture: () => window.electronAPI.takeActiveWindowScreenshot(),
        pending: pendingShotsRef.current,
        attach: handleScreenshotAttach,
        failed: (error) => {
          setIsExpanded(true);
          setCaptureFallback({ kind: 'error', label: 'Capture failed: nothing was attached', detail: error, reason: error, at: Date.now() });
        },
      });
    } catch (err) {
      console.error('Error triggering active window screenshot:', err);
    }
  };

  // Reset / Cancel: stops what is being written, else starts over. Whether
  // something is, is looked up: `isProcessing` goes off with ANY answer that
  // ends and is never on for an Auto Answer, so the key wiped the chat, the
  // session, the attachments and a half-typed question while an answer was
  // still being written (2026-12-25).
  const resetCancel = async () => {
    const pressRunning = [...overlayActionInFlightRef.current]
      .some((actionKey) => answerKindOfPress(actionKey) !== null && !mutedPressesRef.current.has(actionKey));
    if (isProcessing || pressRunning || streamingTextRef.current !== ''
      || parkedStreamsRef.current.size > 0 || desktopChatRowsRef.current.size > 0
      || messages.some((m) => m.isStreaming)) {
      stopAnswers();
      return;
    }
    await window.electronAPI.resetIntelligence();
    resetChatState();
    setAttachedContext([]);
    setInputValue('');
  };

  const generalHandlersRef = useRef({
    toggleVisibility: () => window.electronAPI.toggleWindow(),
    processScreenshots: handleWhatToSay,
    resetCancel,
    toggleMousePassthrough: () => requestMousePassthrough(!isMousePassthrough),
    takeScreenshot: async () => {
      try {
        const data = await pendingShotsRef.current.track(
          window.electronAPI.takeScreenshot() as Promise<{ path: string; preview: string } | null>,
        );
        // A send pressed while this was capturing already took it along.
        if (data && data.path && !pendingShotsRef.current.claimed(data.path)) {
          handleScreenshotAttach(data);
        }
      } catch (err) {
        console.error('Error triggering screenshot:', err);
      }
    },
    selectiveScreenshot: async () => {
      try {
        const data = await window.electronAPI.takeSelectiveScreenshot();
        if (data && !data.cancelled && data.path) {
          handleScreenshotAttach(data as { path: string; preview: string });
        }
      } catch (err) {
        console.error('Error triggering selective screenshot:', err);
      }
    },
    activeWindowScreenshot,
  });

  // Update ref
  generalHandlersRef.current = {
    toggleVisibility: () => window.electronAPI.toggleWindow(),
    processScreenshots: handleWhatToSay,
    resetCancel,
    toggleMousePassthrough: () => requestMousePassthrough(!isMousePassthrough),
    takeScreenshot: async () => {
      try {
        const data = await pendingShotsRef.current.track(
          window.electronAPI.takeScreenshot() as Promise<{ path: string; preview: string } | null>,
        );
        // A send pressed while this was capturing already took it along.
        if (data && data.path && !pendingShotsRef.current.claimed(data.path)) {
          handleScreenshotAttach(data);
        }
      } catch (err) {
        console.error('Error triggering screenshot:', err);
      }
    },
    selectiveScreenshot: async () => {
      try {
        const data = await window.electronAPI.takeSelectiveScreenshot();
        if (data && !data.cancelled && data.path) {
          handleScreenshotAttach(data as { path: string; preview: string });
        }
      } catch (err) {
        console.error('Error triggering selective screenshot:', err);
      }
    },
    activeWindowScreenshot,
  };

  useEffect(() => {
    const handleGeneralKeyDown = (e: KeyboardEvent) => {
      const handlers = generalHandlersRef.current;
      const target = e.target as HTMLElement;
      const isInput =
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;

      if (isShortcutPressed(e, 'toggleVisibility')) {
        // Always allow toggling visibility
        e.preventDefault();
        handlers.toggleVisibility();
      } else if (isShortcutPressed(e, 'processScreenshots')) {
        // The bound accelerator carries a modifier (Cmd/Ctrl+Enter): it is the
        // "What should I say?" trigger, never text entry, so the input-focus
        // suppression must not swallow it. Without this, a press while the chat
        // textarea holds focus does nothing at all — the textarea's own Enter
        // handler claims it and no-ops on an empty input.
        if (!isInput || e.metaKey || e.ctrlKey) {
          e.preventDefault();
          handlers.processScreenshots();
        }
        // If input focused, let default behavior (Enter) happen or handle it via onKeyDown in Input
      } else if (isShortcutPressed(e, 'resetCancel')) {
        e.preventDefault();
        handlers.resetCancel();
      } else if (isShortcutPressed(e, 'takeScreenshot')) {
        e.preventDefault();
        handlers.takeScreenshot();
      } else if (isShortcutPressed(e, 'selectiveScreenshot')) {
        e.preventDefault();
        handlers.selectiveScreenshot();
      } else if (isShortcutPressed(e, 'activeWindowScreenshot')) {
        e.preventDefault();
        handlers.activeWindowScreenshot();
      } else if (isShortcutPressed(e, 'toggleMousePassthrough')) {
        e.preventDefault();
        handlers.toggleMousePassthrough();
      }
    };

    window.addEventListener('keydown', handleGeneralKeyDown);
    return () => window.removeEventListener('keydown', handleGeneralKeyDown);
  }, [isShortcutPressed]);

  // Global "Capture & Process" shortcut handler (issue #90)
  // Registered separately so it always has the latest handlersRef via stable ref access.
  // Main process takes the screenshot and sends "capture-and-process" with path+preview;
  // we attach the screenshot to context and immediately trigger AI analysis.
  useEffect(() => {
    if (!window.electronAPI.onCaptureAndProcess) return;
    const unsubscribe = window.electronAPI.onCaptureAndProcess((data) => {
      setIsExpanded(true);

      // Store screenshot in a stable ref BEFORE updating React state.
      // This fixes the React 18 concurrent mode timing race where setTimeout(0)
      // could fire before setAttachedContext had flushed, leaving handleWhatToSay
      // with an empty attachedContext and causing silent failures.
      pendingCaptureRef.current = data;
      // The answer can start before the tray effect records this one.
      phoneShotPathsRef.current.set(data.preview, data.path);

      setAttachedContext((prev) => addAttachment(prev, data));

      // Use requestAnimationFrame so we wait for at least one paint cycle —
      // more reliable than setTimeout(0) under React 18 concurrent scheduling.
      // The ref guarantees handleWhatToSay has the screenshot regardless of
      // whether the state update has flushed yet.
      requestAnimationFrame(() => {
        try {
          handlersRef.current.handleWhatToSay();
        } finally {
          pendingCaptureRef.current = null;
        }
      });
    });
    return unsubscribe;
  }, []);

  // Inertial-scroll engine. Each globalShortcut fire kicks velocity on one
  // axis; a single RAF loop integrates position with friction. A lone tap
  // glides ~250ms then decays; rapid taps sustain motion. Needed because
  // Carbon HotKey on macOS does not auto-repeat with Cmd held, so naive
  // per-fire scrollBy(100px) produces stuttery, taps-only motion.
  const inertialScrollRef = useRef<{
    kick: (axis: 'vert' | 'horiz', direction: -1 | 1) => void;
  } | null>(null);

  useEffect(() => {
    const KICK_VELOCITY = 900; // px/s added per press
    const TERMINAL_VELOCITY = 3200; // px/s clamp
    const FRICTION_HALF_LIFE = 0.16; // seconds for velocity to halve
    const MIN_VELOCITY = 8; // px/s — snap to zero below
    const MAX_FRAME_DT = 0.05; // clamp for tab-throttle hiccups

    const state = {
      raf: null as number | null,
      lastTs: 0,
      vert: { vel: 0, target: null as HTMLElement | null, frac: 0 },
      horiz: { vel: 0, target: null as HTMLElement | null, frac: 0 },
    };

    const resolveHorizontalTarget = (container: HTMLElement): HTMLElement | null => {
      const containerRect = container.getBoundingClientRect();
      const containerCenter = (containerRect.top + containerRect.bottom) / 2;

      const preElements = container.querySelectorAll('pre');
      let best: HTMLElement | null = null;
      let bestDistance = Infinity;

      preElements.forEach((pre) => {
        // Walk up from <pre> until we find the actual horizontal scroller.
        // Markdown renderers often wrap <pre> in a div that holds overflow-x.
        let scroller: HTMLElement | null = pre as HTMLElement;
        while (scroller && scroller !== container) {
          if (scroller.scrollWidth > scroller.clientWidth + 1) break;
          scroller = scroller.parentElement;
        }
        if (!scroller || scroller === container) return;
        if (scroller.scrollWidth <= scroller.clientWidth + 1) return;

        const rect = scroller.getBoundingClientRect();
        if (rect.bottom < containerRect.top || rect.top > containerRect.bottom) return;

        const distance = Math.abs((rect.top + rect.bottom) / 2 - containerCenter);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = scroller;
        }
      });

      return best;
    };

    const tick = (ts: number) => {
      if (state.lastTs === 0) state.lastTs = ts;
      const dt = Math.min((ts - state.lastTs) / 1000, MAX_FRAME_DT);
      state.lastTs = ts;
      const decay = Math.pow(0.5, dt / FRICTION_HALF_LIFE);

      const stepAxis = (axis: 'vert' | 'horiz') => {
        const a = state[axis];
        if (Math.abs(a.vel) < MIN_VELOCITY || !a.target) {
          a.vel = 0;
          a.frac = 0;
          a.target = null;
          return false;
        }
        const move = a.vel * dt + a.frac;
        const intMove = Math.trunc(move);
        a.frac = move - intMove;
        if (intMove !== 0) {
          if (axis === 'vert') a.target.scrollTop += intMove;
          else a.target.scrollLeft += intMove;
        }
        a.vel *= decay;
        return true;
      };

      const vertActive = stepAxis('vert');
      const horizActive = stepAxis('horiz');

      if (vertActive || horizActive) {
        state.raf = requestAnimationFrame(tick);
      } else {
        state.raf = null;
        state.lastTs = 0;
      }
    };

    const kick = (axis: 'vert' | 'horiz', direction: -1 | 1) => {
      const container = scrollContainerRef.current;
      if (!container) return;

      let target: HTMLElement | null;
      if (axis === 'vert') {
        // The global-shortcut path is how the overlay is scrolled while it is
        // click-through (native wheel never arrives), so it must detach the
        // chat itself; only an upward kick that can actually move counts.
        if (direction < 0 && canScrollUp(container)) armAutoScrollInterrupt();
        target = container;
      } else {
        target = resolveHorizontalTarget(container);
        // No visible scrollable code block → no-op rather than scrolling
        // an off-screen one or shaking the chat container sideways.
        if (!target) return;
      }

      const a = state[axis];
      // Reverse direction: reset rather than fight existing momentum.
      if (a.target !== target || Math.sign(a.vel) === -direction) {
        a.vel = 0;
        a.frac = 0;
      }
      a.target = target;
      const next = a.vel + direction * KICK_VELOCITY;
      a.vel = Math.max(-TERMINAL_VELOCITY, Math.min(TERMINAL_VELOCITY, next));

      if (state.raf === null) state.raf = requestAnimationFrame(tick);
    };

    inertialScrollRef.current = { kick };

    return () => {
      if (state.raf !== null) cancelAnimationFrame(state.raf);
      inertialScrollRef.current = null;
    };
  }, [armAutoScrollInterrupt]);

  // Stealth Global Shortcuts Handler
  // Listens for shortcuts triggered when the app is in the background
  useEffect(() => {
    if (!window.electronAPI.onGlobalShortcut) return;
    const unsubscribe = window.electronAPI.onGlobalShortcut(({ action }) => {
      const handlers = handlersRef.current;
      const generalHandlers = generalHandlersRef.current;

      if (action === 'whatToAnswer') handlers.handleWhatToSay();
      else if (action === 'shorten') handlers.handleFollowUp('shorten');
      else if (action === 'followUp') handlers.handleFollowUpQuestions();
      else if (action === 'recap') handlers.handleRecap();
      else if (action === 'dynamicAction4') handlers.handleRecap();
      else if (action === 'answer') handlers.handleAnswerNow();
      else if (action === 'clarify') handlers.handleClarify();
      else if (action === 'codeHint') handlers.handleCodeHint();
      else if (action === 'brainstorm') handlers.handleBrainstorm();
      else if (action === 'scrollUp') inertialScrollRef.current?.kick('vert', -1);
      else if (action === 'scrollDown') inertialScrollRef.current?.kick('vert', 1);
      else if (action === 'scrollLeft') inertialScrollRef.current?.kick('horiz', -1);
      else if (action === 'scrollRight') inertialScrollRef.current?.kick('horiz', 1);
      else if (action === 'focusInput') {
        // Stealth-focus the chat input: the panel-type overlay (macOS) is
        // already key without activating the app. We just need the input
        // element to be the active DOM target so keystrokes land in it.
        // Defer to next frame so an expand-from-collapsed has time to
        // mount the input before .focus() runs.
        setIsExpanded(true);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => textInputRef.current?.focus());
        });
      } else if (action === 'processScreenshots') generalHandlers.processScreenshots();
      else if (action === 'resetCancel') generalHandlers.resetCancel();
      else if (action === 'takeScreenshot') generalHandlers.takeScreenshot();
      else if (action === 'selectiveScreenshot') generalHandlers.selectiveScreenshot();
      else if (action === 'activeWindowScreenshot') generalHandlers.activeWindowScreenshot();
    });
    return unsubscribe;
  }, []);

  // ── Stealth keyboard tap (CGEventTap) — true Cluely-grade input path ──
  //
  // When the OS-level tap is engaged (toggled by Cmd/Ctrl+Shift+Space),
  // every keystroke is captured BEFORE the foreground app sees it and
  // forwarded here. We append `chars` directly to inputValue without ever
  // touching DOM focus — the chat input never has to be the active element,
  // so the panel never has to be the key window. Zoom/browser stays as the
  // OS frontmost+key application throughout the entire typing session.
  //
  // HID virtual keycodes referenced below (stable across layouts):
  //   36 = Return,  48 = Tab,  51 = Delete (Backspace),  53 = Esc,
  //   76 = Numpad Enter,  123 = Left,  124 = Right,  125 = Down,  126 = Up.
  useEffect(() => {
    if (!window.electronAPI?.onStealthTapState || !window.electronAPI?.onStealthKeyCaptured) return;

    // Effect-scoped flag set when Esc is observed in the captured-key
    // stream. Suppresses non-Esc events that may have been queued by the
    // worker thread before the user pressed Esc. Cleared on each new
    // active=true state event (a new tap session). Hoisted here so both
    // listeners see the same binding.
    let escSuppressUntilNextActive = false;

    const unsubState = window.electronAPI.onStealthTapState(({ active: anyActive, reason, target }) => {
      // The hook also types into the notes window (2026-10-20); a session of
      // its own is the only one the overlay shows or expands for. A notes
      // session still proves the hook works here.
      if (anyActive) isCgEventTapAvailableRef.current = true;
      const active = anyActive && (target ?? 'overlay') === 'overlay';
      stealthTapActiveRef.current = active;
      setStealthTapActive(active);
      if (active) {
        isCgEventTapAvailableRef.current = true;
        // Auto-expand the overlay so the user can see what they're
        // typing. We do NOT call .focus() — the whole point of the
        // tap is to avoid window-level focus.
        setIsExpanded(true);
        setStealthPermissionMissing(false);
        escSuppressUntilNextActive = false;
      }
      if (!active && reason === 'permission') {
        isCgEventTapAvailableRef.current = false;
        setStealthPermissionMissing(true);
      }
    });

    const unsubKey = window.electronAPI.onStealthKeyCaptured((ev) => {
      // CONTRACT WITH RUST: keyboard_tap.rs pass-through filter (R3)
      // returns the event unmodified for ANY system-modifier key
      // (Cmd / Ctrl / Option / Fn) and for ALL F-keys, so the OS
      // routes those normally to the foreground app. The exceptions
      // (native-module/src/edit_shortcut.rs, both hooks): Cmd/Ctrl+V/A/C/X
      // arrive tagged CMD (macOS) or CTRL (Windows), and word delete
      // arrives as Backspace tagged OPT (macOS) or CTRL (Windows).
      // Nothing else with a modifier reaches this listener, so there is
      // no Cmd+Enter or Cmd+Backspace branch.

      // Esc handled regardless of active state (main process broadcasts
      // it BEFORE stopping the tap, so we get here while still active;
      // see StealthKeyboardManager.handleCapturedKey ordering).
      if (ev.isKeyDown && ev.keyCode === 53) {
        setInputValue('');
        escSuppressUntilNextActive = true;
        return;
      }

      // Belt-and-braces clear of the Esc-suppress flag on the first
      // key event of a new session. State and captured-key arrive on
      // separate IPC channels and ordering across channels is NOT
      // guaranteed — if the first keystroke of a new session arrives
      // before the state-active broadcast, the suppress flag (set by
      // a prior Esc) would still be true and the keystroke would be
      // dropped. We re-check the ref (which the state listener flips
      // synchronously on receipt): if the ref is now true, this is a
      // legitimate new-session keystroke → clear suppress and proceed.
      if (escSuppressUntilNextActive && stealthTapActiveRef.current) {
        console.warn(
          '[stealth] cross-channel race resolved by ref check — captured-key arrived before state event',
        );
        escSuppressUntilNextActive = false;
      }
      if (escSuppressUntilNextActive) return; // drop late-arriving keys after Esc
      if (!stealthTapActiveRef.current) return; // ignore other events after stop
      if (!ev.isKeyDown) return; // we only act on keyDown

      // Ctrl/Cmd+V/A/C/X: the hooks deliver these instead of passing them to the
      // foreground app (native-module/src/edit_shortcut.rs). Never typed as text.
      const editLetter = editShortcutLetter(ev);
      if (editLetter === 'v') {
        // Issue #351: text first, then a clipboard image (diagram / PDF
        // snippet). Excel, Word and PowerPoint put a picture of the copied text
        // beside the text, so an image-first paste would attach it instead.
        // attachClipboardImage broadcasts screenshot-attached itself.
        void (async () => {
          try {
            const text = await window.electronAPI.stealthReadClipboard?.();
            // Not after the session ended (Esc, a submit on macOS), and on top
            // of any keys typed while the clipboard was read.
            if (!pastedText(text) && stealthTapActiveRef.current && !escSuppressUntilNextActive) {
              const result = await window.electronAPI.attachClipboardImage?.();
              if (result?.error) console.warn('[stealth] pasted image not attached:', result.error);
              return;
            }
            if (!stealthTapActiveRef.current || escSuppressUntilNextActive || !pastedText(text)) return;
            const allSelected = stealthAllSelectedRef.current;
            if (allSelected) markStealthAllSelected(false);
            setInputValue((prev) => paste({ value: prev, allSelected }, text ?? '').value);
          } catch {
            /* ignore */
          }
        })();
        return;
      }
      if (editLetter) {
        // Issue #758: code selected in an answer. The overlay is never focused
        // on Windows, but the selection is still there to read; Chromium leaves
        // the code blocks' user-select:none line numbers out of the text.
        const pageSelection = editLetter === 'c' ? window.getSelection()?.toString() ?? '' : '';
        const next = editCommand({ value: inputValueRef.current, allSelected: stealthAllSelectedRef.current }, editLetter, pageSelection);
        if (next.copy !== undefined) window.electronAPI.stealthWriteClipboard?.(next.copy).catch(() => {});
        markStealthAllSelected(next.allSelected);
        if (next.value !== inputValueRef.current) setInputValue(next.value);
        return;
      }

      switch (ev.keyCode) {
        case 36: // Return
        case 76: // Numpad Enter
          markStealthAllSelected(false);
          handleManualSubmitRef.current();
          // macOS parity: on macOS the input holds real DOM focus, so submitting
          // leaves the caret in the box and the user can type the next message
          // immediately. Windows can't hold focus — the stealth hook IS the
          // input path — so ending the session on Enter would send the next
          // keystrokes to the meeting app instead. Keep it engaged; the session
          // still ends on Esc, a click outside Natively, or an app switch.
          if (!isWindows) {
            window.electronAPI.stealthTapStop().catch(() => {});
          }
          return;
        case 51: { // Backspace — word-delete with the modifier (Ctrl on Windows,
          // Option on macOS; the hooks tag it), else one char or the whole selection.
          const wasSelected = stealthAllSelectedRef.current;
          if (wasSelected) markStealthAllSelected(false);
          if (isWordDelete(ev)) {
            setInputValue((prev) => deleteWord({ value: prev, allSelected: wasSelected }).value);
          } else {
            setInputValue((prev) => backspace({ value: prev, allSelected: wasSelected }).value);
          }
          return;
        }
        // ROUND 4 FIX (#6): Tab (48) and arrows (123-126) used to
        // be no-op'd here. They're now passed through at the Rust
        // layer (keyboard_tap.rs F-key whitelist) so they reach the
        // user's foreground app normally. Removing the dead cases
        // keeps the contract honest: this switch only sees text-
        // worthy keys + Backspace + Enter. If anyone ever changes
        // the Rust filter to deliver Tab again, decide explicitly
        // what it should do here rather than copy-pasting a no-op.
      }

      // Append printable chars. CGEventKeyboardGetUnicodeString already
      // honors the active layout, dead keys, and IME — we don't need to
      // re-derive characters from keyCode + modifiers ourselves. Filter
      // shift-only modifier (it's already encoded in the chars).
      if (
        ev.chars &&
        ev.chars.length > 0 &&
        ev.chars !== '\r' &&
        ev.chars !== '\n' &&
        ev.chars !== '\t'
      ) {
        const wasSelected = stealthAllSelectedRef.current;
        if (wasSelected) markStealthAllSelected(false);
        setInputValue((prev) => typed({ value: prev, allSelected: wasSelected }, ev.chars).value);
      }
    });

    return () => {
      unsubState();
      unsubKey();
    };
  }, []);

  // ── Stealth hotkey registration-failure listener ──
  //
  // KeybindManager fires this when globalShortcut.register() returns false
  // (the OS or another app owns the accelerator). Without surfacing it,
  // the user presses the hotkey, nothing happens, and they assume the
  // stealth feature is broken. We filter to the stealth-typing keybind
  // and render an inline banner pointing to Settings → Shortcuts.
  //
  // Two gaps closed (2026-11-09):
  //  - a conflict already there at launch was never shown: main's boot-time
  //    registration runs before this window exists, so the push is missed.
  //    The snapshot (getKeybindRegistrationFailures) is read on mount, unless
  //    a live push has already said something newer;
  //  - a closed banner came back: every full re-registration (a mode switch,
  //    a meeting start) re-tests the shortcut and re-sends the same failure.
  //    The close holds while the failure is the same accelerator; a success,
  //    or a conflict on another accelerator, is new and shows again.
  const dismissedHotkeyConflictRef = useRef<string | null>(null);
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onKeybindRegistrationFailed) return;
    let heardLive = false;
    const offFailed = api.onKeybindRegistrationFailed(({ id, accelerator }) => {
      if (id !== 'chat:focusInput') return;
      heardLive = true;
      if (dismissedHotkeyConflictRef.current === accelerator) return;
      dismissedHotkeyConflictRef.current = null;
      setStealthHotkeyConflict(accelerator);
    });
    // Clears a stale conflict banner once the shortcut re-registers successfully
    // (e.g. right after the user rebinds it via the "Rebind" button → Settings),
    // instead of leaving it up until the user manually dismisses it.
    const offSucceeded = api.onKeybindRegistrationSucceeded?.(({ id }) => {
      if (id !== 'chat:focusInput') return;
      heardLive = true;
      dismissedHotkeyConflictRef.current = null;
      setStealthHotkeyConflict(null);
    });
    api.getKeybindRegistrationFailures?.()
      .then((failures) => {
        if (heardLive) return;
        const conflict = failures?.find((f) => f.id === 'chat:focusInput');
        if (conflict?.accelerator) setStealthHotkeyConflict(conflict.accelerator);
      })
      .catch(() => { /* older main without the snapshot: the pushes still work */ });
    return () => { offFailed(); offSucceeded?.(); };
  }, []);

  // ── Click-to-activate: engage CGEventTap on chat-input click only
  //    (opt-IN model) ──
  //
  // ROUND 3 FIX (#1): previously this listener engaged the tap on ANY
  // mousedown anywhere in the overlay (opt-OUT via data-stealth-ignore).
  // That model broke hard: clicking the Settings button engaged the tap,
  // then Settings opened and the user couldn't type their API key (tap
  // intercepted at OS level → keystrokes went to Natively's read-only
  // chat input). Worse, every NEW button added to the overlay was a
  // regression risk — forgetting `data-stealth-ignore` re-introduced the
  // bug silently.
  //
  // Inverted to opt-IN: tap ONLY engages when the user clicks an element
  // marked with `data-stealth-engage="true"` (the chat input wrapper).
  // Buttons run their normal onClick handlers without engaging the tap.
  // Two paths still let the user start typing stealth-style:
  //   • Click the chat input → tap engages → DOM focus blocked → type
  //   • Press the activation hotkey (Cmd/Ctrl+Shift+Space) → tap engages
  //
  // mousedown (not click) so we engage BEFORE the input would otherwise
  // take DOM focus — preventing the panel from becoming key window, which
  // is the precise event coding-interview platforms detect via blur.
  useEffect(() => {
    const stealthTapShouldAutoEngage = window.electronAPI?.stealthTapShouldAutoEngage;
    const stealthTapAvailable = window.electronAPI?.stealthTapStart;
    if (!stealthTapAvailable) return;

    // Resolve the IME-safety policy once at mount. While the promise is in
    // flight we keep the default (true) so users on plain ASCII layouts
    // see no behaviour change. The probe runs on the main process via
    // `defaults read com.apple.HIToolbox`; see electron/services/
    // ImeDetector.ts for the reason this gate exists at all.
    // Probe for IME state (Pinyin, Hangul, Kanji). Result refines
    // stealthAutoEngageOkRef from its safe-true default; we do NOT
    // need to re-check CGEventTap availability here — the synchronous
    // window.electronAPI.platform guard above already covers that.
    if (stealthTapShouldAutoEngage) {
      stealthTapShouldAutoEngage()
        .then((ok) => {
          stealthAutoEngageOkRef.current = !!ok;
        })
        .catch(() => {
          /* fail open — keep default */
        });
    }

    // WINDOWS: seed availability at mount so the FIRST input click engages the
    // hook. On macOS `isCgEventTapAvailableRef` flips true only after the first
    // active broadcast (the hotkey) — fine there, because clicking the input
    // without the tap still types (the NSPanel becomes key). On Windows the
    // overlay is WS_EX_NOACTIVATE and is NEVER focused, so without this the
    // first click would engage nothing and keystrokes would go to the meeting
    // app — a silently dead input until the user found Ctrl+Shift+Space. Gated
    // to win32 so macOS behaviour is untouched. Stays false when the native
    // hook is absent (stale binary) so blockInputFocus doesn't preventDefault a
    // click that then has no input path at all.
    if (window.electronAPI?.platform === 'win32' && window.electronAPI?.stealthTapAvailable) {
      window.electronAPI
        .stealthTapAvailable()
        .then((ok) => {
          if (ok) isCgEventTapAvailableRef.current = true;
        })
        .catch(() => {
          /* fail closed — leave the input clickable via the normal path */
        });
    }

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const isStealthEngageTarget = Boolean(target?.closest?.('[data-stealth-engage="true"]'));
      if (
        !shouldFireStealthTapStart({
          stealthTapActive: stealthTapActiveRef.current,
          stealthAutoEngageOk: stealthAutoEngageOkRef.current,
          isStealthEngageTarget,
        })
      ) {
        return;
      }
      if (!isCgEventTapAvailableRef.current) return;
      window.electronAPI.stealthTapStart().catch((err) => {
        console.warn('[stealth] tap start IPC failed', err);
      });
    };

    const onFocusRefresh = () => {
      window.electronAPI?.stealthTapRefreshIme?.();
    };

    document.addEventListener('mousedown', onMouseDown, true); // capture phase
    window.addEventListener('focus', onFocusRefresh);
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('focus', onFocusRefresh);
    };
  }, []);

  // ── ModelSelector click-outside close ──
  //
  // ROUND 3 FIX (#4): replaces the dead `on('blur')` handler in the
  // ModelSelectorWindowHelper. With NSPanel-nonactivating the model-
  // selector window may never become key on click, so its blur listener
  // never fires and the dropdown stays open forever. We close it here
  // by firing an IPC on every overlay mousedown EXCEPT clicks on the
  // toggle button itself (which would race with toggleWindow's open/close
  // logic). Main process no-ops the IPC if model selector is already
  // closed.
  useEffect(() => {
    if (!window.electronAPI?.modelSelectorCloseIfOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest?.('[data-model-selector-toggle="true"]')) {
        window.electronAPI.modelSelectorCloseIfOpen().catch(() => {});
      }
      // Same treatment for the settings dropdown: any overlay-body mousedown
      // that isn't on the settings toggle itself closes it (guarded so the
      // toggle's own open/close logic doesn't race). Clicks OUTSIDE the
      // overlay entirely are handled by the main-process click-catcher.
      if (!target?.closest?.('[data-settings-toggle="true"]')) {
        window.electronAPI?.dismissOverlayPopovers?.({ settings: true, model: false }).catch(() => {});
      }
    };
    document.addEventListener('mousedown', onMouseDown, true); // capture phase
    return () => document.removeEventListener('mousedown', onMouseDown, true);
  }, []);

  // ── Input-click DOM-focus block ──
  //
  // When the user clicks the chat input, the browser tries to focus the
  // <input> element. That focus promotes the NSPanel to key window —
  // which fires window.onblur on whatever app was previously focused
  // (Zoom, browser, IDE). preventDefault() on mousedown blocks the focus
  // attempt entirely. The above mousedown listener has already fired
  // stealthTapStart() in capture phase, so by the time we get here, the
  // tap is engaging and DOM focus is no longer the typing path.
  const blockInputFocus = useCallback((e: React.MouseEvent<HTMLInputElement>) => {
    if (
      !shouldBlockStealthFocus({
        stealthAutoEngageOk: stealthAutoEngageOkRef.current,
        isCgEventTapAvailable: isCgEventTapAvailableRef.current,
      })
    ) {
      return;
    }
    e.preventDefault();
    // Don't blur an already-focused element — that itself fires events.
    if (document.activeElement === textInputRef.current) {
      textInputRef.current?.blur();
    }
  }, []);

  // ── Derived STT status for the rolling transcript indicator (interviewer channel) ──
  const interviewerSttIndicatorStatus = sttInterviewerStatus;
  // Strip consecutive error count from display — show only in expanded diagnostics
  const interviewerSttIndicatorError = sttInterviewerError?.replace(
    /\s*\(\d+ consecutive errors\):?/gi,
    '',
  );
  const sttSummary = getSttSummary(
    sttUserStatus,
    sttInterviewerStatus,
    sttUserProvider,
    sttInterviewerProvider,
    sttNotConfigured,
    sttUserError,
    sttInterviewerError,
  );
  // Warnings and errors are BANNERS, not pills (owner request: "just the banner
  // based is enough"). So the status row keeps only the one neutral progress
  // note, "Preparing Apple Speech…", and the STT states that used to be pills
  // are drawn by OverlayBanner:
  //   not configured  -> the Transcription Not Configured banner
  //   failed          -> error banner below
  //   reconnecting    -> warning banner below
  // The neutral 'awaiting-audio' state ("Listening for audio…") stays
  // suppressed, as before: it showed on every launch.
  //
  // When an audio-capture-failure banner is showing it already conveys the
  // hard failure with the fix, so the STT failure banner stands down rather
  // than saying the same thing twice.
  // Not for advice (a Bluetooth mic in call mode): that does not explain a stop.
  const audioFailureBannerActive = systemAudioWarning?.kind === 'audio-capture-failure' && audioWarningSeverity(systemAudioWarning) >= 2;
  // With no keys the transcription provider is 'none', so "Transcription Not
  // Configured" is true in three moments where saying it would be wrong: the
  // second it takes the automatic trial to arrive; after the trial has run out
  // (the expiry reverts the provider to 'none'); and when the trial could not
  // start. In the last two the trial banner already says what happened and
  // what to do, and "open Settings → Audio" beside it is the wrong advice.
  // An "ended" the user closed still explains it (useOverlayTrial `closed`).
  const trialExplainsNoStt = trial.pending || trial.banner === 'ended' || trial.banner === 'failed';
  const sttFailed = sttUserStatus === 'failed' || sttInterviewerStatus === 'failed';
  const sttReconnecting = sttUserStatus === 'reconnecting' || sttInterviewerStatus === 'reconnecting';
  const shouldShowSttSummaryPill =
    !sttNotConfigured && !sttFailed && !sttReconnecting &&
    (sttUserStatus === 'preparing' || sttInterviewerStatus === 'preparing');
  // What to do depends on why. An antivirus re-signing the connection, or a
  // firewall dropping it, was reported as "check your provider and its key",
  // and a customer reinstalled ten times before turning their antivirus off.
  const sttConnectionAdvice = (() => {
    const cause = sttConnectionCause([
      sttUserStatus === 'failed' || sttUserStatus === 'reconnecting' ? sttUserError : '',
      sttInterviewerStatus === 'failed' || sttInterviewerStatus === 'reconnecting' ? sttInterviewerError : '',
    ]);
    if (cause === 'secure-connection') return t('Antivirus HTTPS scanning or a network filter is intercepting the connection. Allow Natively in your antivirus, or turn off its HTTPS scanning for Natively.');
    if (cause === 'unreachable') return t('Natively cannot reach the transcription service. Check your internet connection, and allow Natively in your firewall and antivirus.');
    return null;
  })();
  // An on-device model has no key and no provider to check (issue #707: a
  // Windows user whose local model was refused for memory was told to check
  // its key). A local failure is terminal, so only a failed channel counts.
  const sttLocalModelAdvice = (() => {
    const cause = sttLocalModelCause([
      sttUserStatus === 'failed' ? sttUserError : '',
      sttInterviewerStatus === 'failed' ? sttInterviewerError : '',
    ]);
    if (cause === 'memory') return t('There is not enough free memory for the local model. Close other apps, or choose a smaller local model in Settings → Audio.');
    if (cause === 'download') return t('The local model has not finished downloading. Check your internet connection, or choose a cloud provider in Settings → Audio.');
    if (cause === 'model') return t('The local speech model stopped. Restart the meeting, or choose another local model or a cloud provider in Settings → Audio.');
    if (cause === 'slow') return t('This local model is too slow for this computer, so text arrives later and later. Choose a lighter local model in Settings → Audio.');
    return null;
  })();
  // kind picks the icon: only a live reconnect spins. The backup-provider
  // banner used the same spinning arrows, and a user whose key was stopped for
  // quota reported it as "transcription reconnecting" (user log 2026-11-03).
  //
  // Every one of them has the banner's ✕ (2026-11-09): "Your pack has ended"
  // and the backup-provider note could sit there for the rest of a call. A
  // close holds for this meeting (sttBannerDismissed, keyed below), and a
  // banner that says something new (reconnecting → stopped, another pack
  // reason, another stand-in) shows again.
  const sttStatusBanner: { tone: 'warning' | 'error'; kind: 'stopped' | 'reconnecting' | 'backup' | 'pack' | 'behind'; title: string; message: string; key: string; settingsTab?: string; action?: string } | null =
    packEndedReason
      ? {
          // Before every transcription case: when the pack is the cause, the
          // provider advice below is wrong. Says what the pack covered, not
          // that Pro stopped: a lifetime or Pro licence the user also owns
          // keeps Pro on (packClockWiring re-checks it after this is sent).
          tone: 'error',
          kind: 'pack',
          title: packEndedReason === 'hours_used' ? t('Your pack hours are used up') : t('Your pack has ended'),
          message: sttFailed
            ? t('Natively transcription has stopped. Add hours or choose a plan in Plans & Billing.')
            : t('What the pack included has stopped. Add hours or choose a plan in Plans & Billing.'),
          settingsTab: 'plans',
          action: t('Add hours'),
          key: `pack:${packEndedReason}`,
        }
      : sttNotConfigured
      ? null
      : sttFailed && !audioFailureBannerActive
        ? {
            tone: 'error',
            kind: 'stopped',
            title: t('Transcription Stopped'),
            // Two lines: what stopped, then what to do. The provider's own
            // error (often a bare status like "401 Unauthorized") is not
            // shown; a code on screen explains nothing.
            message: `${
              sttUserStatus === 'failed' && sttInterviewerStatus === 'failed'
                ? t('Nothing is being transcribed right now.')
                : sttUserStatus === 'failed'
                  ? t('Your microphone is no longer being transcribed.')
                  : t('Interviewer audio is no longer being transcribed.')
            } ${sttConnectionAdvice ?? sttLocalModelAdvice ?? t('Check your transcription provider and its key in Settings.')}`,
            key: sttStoppedKey(sttUserStatus, sttInterviewerStatus),
          }
        : sttReconnecting && !sttFailed
          ? {
              tone: 'warning',
              kind: 'reconnecting',
              title: t('Transcription Reconnecting'),
              message: `${t('The connection to your speech-to-text provider dropped.')} ${sttConnectionAdvice ?? t('Retrying.')}`,
              key: sttReconnectingKey(sttUserStatus, sttInterviewerStatus),
            }
          : (sttUserFallback || sttInterviewerFallback)
            ? {
                // Still transcribing, on a stand-in: a warning, not a failure.
                tone: 'warning',
                kind: 'backup',
                title: t('Transcribing on a backup provider'),
                message: sttInterviewerFallback || sttUserFallback,
                key: `backup:${sttInterviewerFallback || sttUserFallback}`,
              }
            : sttBehind
              ? {
                  // Text still comes, only late: advice, not a fault.
                  tone: 'warning',
                  kind: 'behind',
                  title: t('Transcription Falling Behind'),
                  message: t('This local model is too slow for this computer, so text arrives later and later. Choose a lighter local model in Settings → Audio.'),
                  settingsTab: 'audio',
                  key: 'behind',
                }
              : null;
  const sttStatusBannerOpen = !!sttStatusBanner && !sttBannerDismissed.includes(sttStatusBanner.key);

  // At most two banners at once, the most important first
  // (overlay/overlayBannerSlots.mjs holds the order and why, 2026-11-09). About
  // a dozen folds used to stack without limit and push the answer off screen
  // mid-call. One that wants to show but has no slot is only held: its state
  // is untouched, so it folds in by itself when a slot frees.
  // The audio banner that stands in for "Transcription Stopped" takes its rank,
  // so the cap never holds both back.
  const audioBannerSlotId = audioBannerId(audioWarningSeverity(systemAudioWarning), audioFailureBannerActive && sttFailed);
  const proStandDownBanner = proStandDownCopy(proStandDown, t);
  const ownKeyRefusedBanner = ownKeyRefusedCopy(ownKeyRefused, t);
  const clickThroughRefusedText = clickThroughRefusedCopy(window.electronAPI?.platform, t);
  const bannerSlots = pickOverlayBanners({
    [audioBannerSlotId]: !!systemAudioWarning,
    'stt-error': sttStatusBannerOpen && sttStatusBanner?.tone === 'error',
    'stt-not-configured': sttNotConfigured && !trialExplainsNoStt,
    'stt-warning': sttStatusBannerOpen && sttStatusBanner?.tone === 'warning',
    'ambient-mic': showAmbientMicNotice,
    guide: overlayGuide.wants,
    trial: !!trial.banner,
    'auto-answer-access': autoAnswerAccessNotice,
    'pro-stand-down': proStandDownBanner !== null,
    'own-key-refused': ownKeyRefusedBanner !== null,
    'mirror-notice': mirrorNotice !== null,
    'auto-stop': autoStop.stopsAt !== null,
    'last-time': !!lastTime.recap,
    'capture-fallback': !!captureFallback,
    'refusal-retry': !!refusalRetryNotice,
    'stealth-permission': (isMac || isWindows) && stealthPermissionMissing,
    'hotkey-conflict': !!stealthHotkeyConflict,
    'click-through-refused': clickThroughRefused,
  });
  const audioWarningSlotted = !!systemAudioWarning && bannerSlots.has(audioBannerSlotId);
  // Whether the vision chip will render (mirrors the IIFE's early-return guard).
  const visionPillFailed = screenContextStatus === 'failed' || !!latestVisionFailureReason;
  const visionPillSucceeded =
    (latestUsedImageInput || screenContextStatus === 'available') && !visionPillFailed;
  // Suppressed: vision pill ("Vision: provider") is not required in the UI.
  const showVisionPill = false;
  // Gate the whole status-pill row on having at least one pill. Otherwise the
  // empty row still reserved pt-3+pb-1, leaving a visible gap above the rolling
  // transcript on launch (no mode yet, STT pill suppressed, no vision/llm).
  // Suppressed: mode label pill is not required in the UI.
  // Suppressed: LLM privacy label pill is not required in the UI.
  // Suppressed: vision pill ("Vision: provider") is not required in the UI.
  const dismissPageContext = () => {
    setPageContext(null);
    try {
      if (typeof (window as any).lastCapturedDOM === 'string') {
        (window as any).lastCapturedDOM = '';
      }
    } catch (_) {}
  };
  const hasStatusPill = shouldShowSttSummaryPill || !!pageContext || meetingMute.muted;
  const statusPillBaseClass = `flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium shadow-sm backdrop-blur-xl ${isLightTheme ? 'bg-white/55 border-black/10' : 'bg-black/20 border-white/10'}`;

  // Suppress the shell's scale/translate entry animation until it has rendered
  // expanded at least once (set via onAnimationComplete). On the first content
  // render the OS window is still settling its bounds, so animating
  // scale 0.95→1 / y 20→0 would feed the size-reporter a moving box and read as
  // a shake. `false` tells Framer Motion to mount at the `animate` state with no
  // enter transition. Re-expansions after mount get the full animation.
  const expandedMotionInitial = hasRenderedExpandedRef.current
    ? { opacity: 0, y: 8, scale: 0.97 }
    : false;
  const markExpandedRendered = useCallback(() => {
    hasRenderedExpandedRef.current = true;
  }, []);

  const copyDiagnostics = async () => {
    const version = import.meta.env.VITE_APP_VERSION || 'unknown';
    const [arch, osVersion] = await Promise.all([
      window.electronAPI?.getArch?.().catch(() => 'unknown'),
      window.electronAPI?.getOsVersion?.().catch(() => 'unknown'),
    ]);
    const userCat = sttUserError ? categorizeSttError(sttUserError) : null;
    const interviewerCat = sttInterviewerError ? categorizeSttError(sttInterviewerError) : null;
    const report = [
      '## STT Diagnostic Report',
      `App Version: ${version}`,
      `Build Commit: ${import.meta.env.VITE_BUILD_COMMIT || 'unknown'}`,
      `Platform: ${osVersion} (${arch})`,
      `---`,
      `Microphone Provider: ${sttUserProvider}`,
      `Microphone Status: ${sttUserStatus}`,
      userCat ? `Microphone Category: ${userCat.title} [${userCat.category}]` : '',
      `Microphone Error: ${sttUserError || 'N/A'}`,
      `---`,
      `System Audio Provider: ${sttInterviewerProvider}`,
      `System Audio Status: ${sttInterviewerStatus}`,
      interviewerCat
        ? `System Audio Category: ${interviewerCat.title} [${interviewerCat.category}]`
        : '',
      `System Audio Error: ${sttInterviewerError || 'N/A'}`,
      `Timestamp: ${new Date().toISOString()}`,
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await copyText(report);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = report;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  };

  // Skill picker: derived from inputValue — open when the user types / or $ followed
  // only by word chars (no space yet). Closes automatically once a space is typed.
  const skillPickerQuery = (() => {
    const m = inputValue.match(/^[/$]([A-Za-z0-9_-]*)$/);
    return m ? m[1].toLowerCase() : null;
  })();
  const filteredSkills = skillPickerQuery !== null
    ? availableSkills.filter(
        (s) => s.id.includes(skillPickerQuery) || s.name.toLowerCase().includes(skillPickerQuery),
      )
    : [];
  const clampedPickerIndex = Math.min(skillPickerIndex, Math.max(0, filteredSkills.length - 1));


  return (
    <>
    {/* The resize toggle and the TopPill render in their OWN aux
        BrowserWindows (OverlayAuxWindows.tsx), positioned by the main
        process around this window. This window is exactly the shell card. */}
    <div
      ref={contentRef}
      data-interface-theme={interfaceTheme}
      // Settings › Overlay › Text size: every text-ov-* size below reads it.
      data-overlay-text-size={overlayTextSize}
      style={overlayTextSizeStyle(overlayTextSize)}
      // CENTERED (mx-auto) in the fixed-width window: the window never
      // width-resizes, so centering is stable — the panel's center (and the
      // pill window centered over this window) never moves as the panel
      // springs 600↔732 symmetrically inside it.
      // p-[6px] (OVERLAY_PANEL_INSET) is the ring's gutter, and it is load
      // bearing on BOTH axes. Vertically this element's offsetHeight is what
      // reportShellSize sends as the window height, so the padding grows the
      // window and leaves the card inset from its top and bottom edges — the
      // only way anything can paint outside the card, which was previously
      // flush to the window. Horizontally it keeps contentEl's outer box at the
      // full window width when the panel is expanded, so mx-auto still centres
      // and panelLeft (measured from THIS element) stays self-consistent.
      className="ov-motion flex flex-col items-center w-fit mx-auto h-fit min-h-0 bg-transparent p-[6px] rounded-[24px] font-sans gap-2 overlay-text-primary"
    >
      {/*
       * Always-mounted: isExpanded drives opacity/scale/pointer-events only.
       * AnimatePresence is removed because the shell must stay in the DOM
       * across Cmd+B so scrollContainerRef.current survives — Cmd+B
       * (toggle-expand) was unmounting the entire shell and resetting
       * scrollTop to 0 on re-show. OS-window show/hide is owned by the
       * [isExpanded] effect (L2270-2292); the visual fade is just so the
       * moment of toggle reads smoothly. When hidden, pointer-events:none
       * lets background apps receive clicks. The `data-shell-root` attribute
       * is a test selector (see tests/e2e/cmd-b-chat-scroll-persistence).
       */}
      <motion.div
        data-shell-root=""
        initial={expandedMotionInitial}
        animate={
          isExpanded
            ? {
                opacity: 1,
                y: 0,
                scale: 1,
                pointerEvents: 'auto',
                // Enter: slightly longer, pure ease-out so the moment you're
                // watching (the arrival) decelerates smoothly. easeInOut delayed
                // the front half and read as sluggish.
                transition: { duration: 0.34, ease: [0.23, 1, 0.32, 1] },
              }
            : {
                opacity: 0,
                y: 6,
                scale: 0.98,
                pointerEvents: 'none',
                // Exit faster than enter (asymmetric timing = responsive feel) with
                // an ease-in so it accelerates away instead of lingering.
                transition: { duration: 0.22, ease: [0.32, 0, 0.67, 0] },
              }
        }
        onAnimationComplete={markExpandedRendered}
        // `inert` (React 19 native) removes the hidden shell from the tab
        // order, hit-testing, AND the accessibility tree in one shot — unlike
        // aria-hidden, which leaves the chat input still focusable inside an
        // a11y-hidden subtree (a WCAG focus-trap violation if the input held
        // focus when Cmd+B fired). Only applied while collapsed.
        inert={!isExpanded}
        className="relative flex flex-col items-center gap-2 w-full"
      >
            <motion.div
              ref={shellRef}
              data-shell-card=""
              className={`relative max-w-full backdrop-blur-2xl border rounded-[24px] overflow-hidden flex flex-col draggable-area overlay-shell-surface overlay-shell-container ${overlayPanelClass}`}
              style={{
                ...appearance.shellStyle,
                // The panel width is bound to the LIVE `shellWidth` motion value,
                // animated 600↔732 by OVERLAY_RESIZE_SPRING. The content reflows
                // (text re-wrap + code re-layout) to the real panel width on every
                // frame, so it is always correct at every in-between width — there
                // is no clipping, no phantom layout width, no transform distortion.
                // The OS window stays a fixed OVERLAY_WINDOW_WIDTH (732) and
                // the panel is centered (mx-auto) inside it, so this width
                // change never touches a native setBounds, the X origin never
                // moves, and the panel's center is pixel-stable.
                //
                // The cost of reflowing per frame is held down by keeping each
                // reflow cheap: `contain: layout style` scopes it to this subtree
                // (below), and syntax highlighting is memoized on the code STRING +
                // language so a width change re-wraps text without re-tokenizing.
                width: shellWidth,
                // contain: layout/style isolates this box's layout/style from the
                // ancestor chain so the per-frame width reflow (and any content
                // growth) does not dirty layout up to the document — the reflow is
                // SCOPED to this subtree. NOT `size` (would stop the box sizing to
                // its content and break offsetHeight reporting); NOT `paint` (would
                // clip the backdrop-blur, which must keep working).
                contain: 'layout style',
              }}
            >
              {isGlassTheme && <GlassEffectLayer parentRef={shellRef} cornerRadius={24} />}

              {/* Chrome that comes and goes folds open and shut (ChromeFold)
                  instead of jumping the card and the window. */}
              <ChromeFold show={hasStatusPill || !!trial.chip} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} testId="fold-status-pills">
              <div className="relative no-drag flex flex-wrap items-center justify-center gap-1.5 px-4 pt-3 pb-1">
                {/* The free trial's countdown, for as long as one is running. */}
                {trial.chip && <TrialChip minutesLeft={trial.chip.minutesLeft} tone={trial.chip.tone} />}
                {/* Muted in the meeting app: Natively hears silence on the mic until you unmute there. */}
                {meetingMute.muted && (
                  <div
                    className={`${statusPillBaseClass} ${getStatusToneClass('warn')}`}
                    title={t("Your microphone isn't transcribed while you're muted in the meeting app.")}
                  >
                    <MicOff className="h-3 w-3 opacity-70" />
                    <span>{meetingMute.app ? `${t('Muted in')} ${meetingMute.app}` : t('Muted')}</span>
                  </div>
                )}
                {shouldShowSttSummaryPill && (
                  <div
                    className={`${statusPillBaseClass} ${getStatusToneClass(sttSummary.tone)}`}
                    title={sttSummary.detail}
                  >
                    <Mic className="h-3 w-3 opacity-70" />
                    <span>{sttSummary.label}</span>
                  </div>
                )}
                {pageContext && (
                  // The captured page: a clear Liquid Glass chip (owner's pick
                  // over a banner and a row above the input). It replaced a
                  // flat green status pill.
                  <PageContextChip
                    label={pageContextChipLabel(pageContext)}
                    partial={!!pageContext.partial}
                    title={
                      pageContext.partial
                        ? `Only part of this page could be read automatically${
                            pageContext.missing?.length ? ` (missing: ${pageContext.missing.join(', ')})` : ''
                          }. Highlight the relevant text or press the capture hotkey to capture it manually.`
                        : pageContext.url
                          ? `${pageContext.url} · ${pageContext.chars.toLocaleString()} chars · used on your next answer`
                          : `${pageContext.chars.toLocaleString()} chars · used on your next answer`
                    }
                    // The list button toggles: a second press closes the picker.
                    onPickTab={() => { if (tabPicker !== null) setTabPicker(null); else void openTabPicker(); }}
                    pickerOpen={tabPicker !== null}
                    onDismiss={dismissPageContext}
                    pickTabLabel={t('Pick a different browser tab')}
                    dismissLabel={t('Dismiss captured page context')}
                  />
                )}
              </div>
              </ChromeFold>

              {/* Multi-tab picker — choose which open browser tab to capture. */}
              <ChromeFold show={tabPicker !== null} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-1 pb-1" testId="fold-tab-picker">
              {tabPicker !== null && (
                <TabPicker
                  tabs={tabPicker}
                  loading={tabPickerLoading}
                  currentUrl={pageContext?.url}
                  hostOf={hostnameFromUrl}
                  onPick={(tabId) => { void pickTab(tabId); }}
                  onClose={() => setTabPicker(null)}
                  onRetry={() => { void openTabPicker(); }}
                  labels={{
                    title: t('Pick a tab to capture'),
                    loading: t('Finding open tabs…'),
                    empty: t('No capturable tabs — is the browser open and the extension connected?'),
                    close: t('Close tab picker'),
                    retry: t('Try again'),
                    current: t('Captured'),
                  }}
                />
              )}
              </ChromeFold>

              {/*
                System Audio / Screen Recording Warning Banner.

                Rendered through the shared <OverlayBanner> primitive (see
                src/components/ui/OverlayBanner.tsx) — same surface, spacing,
                type ramp and button hierarchy as the stealth-Accessibility
                banner further down, which used to be a hand-rolled second
                design for the identical job.

                Layout: copy on the left, actions trailing right on the SAME
                row, matching the sibling `sttNotConfigured` banner's
                `justify-between` shape. Pre-fix the two buttons sat on their
                own row under a full-width paragraph, floating in the banner's
                lower-left with the whole right half of the banner empty. The
                primitive keeps a min-width floor on the copy column so the
                row wraps (rather than crushing the text into a ~150px ribbon,
                the shape that shipped the vertical-overflow bug).
              */}
              <ChromeFold show={audioWarningSlotted} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-audio-warning">
              {systemAudioWarning && (() => {
                /*
                  Which macOS pane actually FIXES this warning.

                  Derived from `titleKey` first, then `channel`. `channel` is a
                  TRANSPORT label ('mic' vs 'system' capture stream), not a
                  remedy label, and the old predicate
                    wantsScreenCapturePane = kind === 'screen-recording-permission'
                                             || channel === 'system'
                  read it as one — so every microphone-fault warning that
                  arrives on the system channel (anything routed through
                  sendSystemAudioPermissionDenied, which hard-stamps
                  channel:'system', e.g. the mic-denied / mic-zero-fill titles)
                  was told "Open Screen Settings" and deep-linked to Screen
                  Recording. Same bug sent "Input and Output Are the Same
                  Device" — a Sound-output misconfiguration with no privacy
                  pane at all — to Screen Recording.

                  `titleKey` is the reason encoded by main.ts
                  `permissionTitleKey()`; substring-matched on the RAW key (NOT
                  t(titleKey) — the ja/ru catalogs translate these, so matching
                  the rendered string would silently break routing for exactly
                  those users) so a future "Microphone …" title routes itself.
                  Keys today: 'Screen Recording Blocked', '… (Dev Build)',
                  'Screen Recording Restricted', 'Screen Recording Grant
                  Expired', 'System Audio Unavailable', 'Microphone Blocked',
                  'Microphone Is Silent', 'Input and Output Are the Same
                  Device', 'No System Audio for 8s'.

                  Warnings whose title says nothing about a pane keep their
                  existing channel routing exactly: channel 'mic' → Microphone
                  pane, channel 'system' → Screen Recording pane, absent
                  channel → internal Settings (so an undefined channel must be
                  compared with === 'system', never !== 'mic' — `channel` is
                  optional on the type and forwarded verbatim from
                  payload.channel).
                */
                const rawTitleKey = systemAudioWarning.titleKey ?? '';
                // Where the one action goes, per platform (audioWarningAction.mjs):
                // a macOS privacy pane, Windows mic privacy settings, or
                // Natively Settings → Audio. The old fallback opened the
                // quick-settings popover off-screen (-10000,-10000), so on
                // Windows every "Open Settings" did nothing visible.
                const warningAction = audioWarningAction({
                  platform: isMac ? 'darwin' : isWindows ? 'win32' : 'other',
                  kind: systemAudioWarning.kind,
                  channel: systemAudioWarning.channel,
                  titleKey: systemAudioWarning.titleKey,
                  message: systemAudioWarning.message,
                  advisory: audioWarningSeverity(systemAudioWarning) === 1,
                });
                const deepLinkUrl = warningAction.type === 'external' ? warningAction.url : null;
                const wantsMicrophonePane = warningAction.type === 'external' && warningAction.pane === 'microphone';

                // Identity of THIS warning, so visiting a pane for one problem
                // does not promote the button on a different problem that
                // happens to appear next.
                const warningIdentity = `${systemAudioWarning.kind}:${rawTitleKey}:${systemAudioWarning.channel ?? ''}`;
                // Exactly one action renders. Restart only replaces the
                // settings action once the user has actually been sent to the
                // pane, and only where a restart is what applies the grant —
                // a device-config fault (same input and output) is fixed by
                // changing the device, so a restart there would do nothing.
                const showRestartInstead =
                  isMac &&
                  !!deepLinkUrl &&
                  permissionPaneVisited === warningIdentity;
                return (
                  <OverlayBanner
                    className="mx-4"
                    /*
                      A blocked permission and a capture that gave up are
                      errors: nothing is being heard and nothing will change
                      until the user acts. A stuck channel main is still
                      retrying (a silent mic, an expired grant) is a warning.
                    */
                    tone={
                      systemAudioWarning.kind === 'screen-recording-permission' || systemAudioWarning.terminal
                        ? 'error'
                        : 'warning'
                    }
                    /*
                      The title is an i18n KEY shipped from the main process
                      (main.ts `permissionTitleKey`) so it stays localisable
                      while naming the fault the body no longer repeats.
                      Emitters that predate it fall back to the original
                      per-kind titles.
                    */
                    title={
                      systemAudioWarning.titleKey
                        ? t(systemAudioWarning.titleKey)
                        : systemAudioWarning.kind === 'screen-recording-permission'
                        ? t('Screen Recording Permission Denied')
                        : t('Audio Capture Issue')
                    }
                    message={systemAudioWarning.message}
                    messageTooltip={systemAudioWarning.message}
                    onDismiss={() => setAudioWarnings(dismissShownAudioWarning)}
                    dismissLabel={t('Dismiss')}
                    actions={
                      <>
                        {/*
                          PRIMARY: open the pane that fixes it. This is step
                          one of the real task (open → grant → restart), so it
                          is the only filled button; pre-fix both buttons were
                          the same amber tint at the same weight and nothing
                          said which to press first.
                        */}
{showRestartInstead ? (
                          <OverlayBannerButton
                            variant="primary"
                            onClick={async () => {
                              if (appRestarting) return; // in-flight guard
                              setAppRestarting(true);
                              try {
                                await window.electronAPI?.restartApp?.();
                              } catch (err) {
                                console.warn('[UI] restart-app failed:', err);
                                setAppRestarting(false);
                              }
                            }}
                            disabled={appRestarting}
                            aria-busy={appRestarting}
                            title={t('macOS often needs a full app restart before a fresh Screen Recording grant takes effect — restart now instead of manually quitting and reopening')}
                          >
                            {appRestarting ? t('Restarting…') : t('Restart Now')}
                          </OverlayBannerButton>
                        ) : (
                          <OverlayBannerButton
                            variant="primary"
                            onClick={() => {
                              if (deepLinkUrl) {
                                window.electronAPI.openExternal(deepLinkUrl);
                                // Sending the user to the pane is what makes a
                                // restart meaningful, so that click is what
                                // promotes the button.
                                setPermissionPaneVisited(warningIdentity);
                              } else if (warningAction.type === 'mic-privacy') {
                                window.electronAPI?.openMicSettings?.();
                              } else if (warningAction.type === 'settings-tab') {
                                window.electronAPI?.openSettingsTab?.(warningAction.tab);
                              }
                            }}
                            title={
                              deepLinkUrl
                                ? wantsMicrophonePane
                                  ? t('Open macOS Microphone privacy settings')
                                  : t('Open macOS Screen Recording privacy settings')
                                : warningAction.type === 'mic-privacy'
                                ? t('Open Windows microphone privacy settings')
                                : t('Open Natively audio settings')
                            }
                          >
                            {deepLinkUrl
                              ? wantsMicrophonePane
                                ? t('Open Mic Settings')
                                : t('Open Screen Settings')
                              : warningAction.type === 'mic-privacy'
                              ? t('Open Mic Settings')
                              : t('Open Audio Settings')}
                          </OverlayBannerButton>
                        )}
                        {/*
                          SECONDARY: the follow-up step. The banner carries
                          exactly two actions: open the right pane, then
                          relaunch (macOS does not apply a fresh Screen
                          Recording grant until the app restarts). The third
                          button — "Repair Permissions", a tccutil reset — was
                          removed here: three same-weight buttons crowded the
                          strip, and it is a last-resort recovery rather than
                          the step a user takes next. `repairTccPermissions`
                          remains wired in preload/ipcHandlers; it currently
                          has no other UI entry point.
                        */}
                                              </>
                    }
                  />
                );
              })()}
              </ChromeFold>

              {/* A recurring meeting started: what last time's notes left open
                  (overlay/LastTimeRecapNotice.tsx; main: AssistService). */}
              <ChromeFold show={!!lastTime.recap && bannerSlots.has('last-time')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-last-time">
              {lastTime.recap && <LastTimeRecapBanner state={lastTime} />}
              </ChromeFold>

              {/* The first-run guide: What to answer, screenshots, the notepad
                  hand-off and the stop prompt (guide/OverlayGuide.tsx). */}
              <ChromeFold show={overlayGuide.wants && bannerSlots.has('guide')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-guide">
              {overlayGuide.wants && overlayGuide.node}
              </ChromeFold>

              {/* The free trial that starts by itself with a meeting: it began,
                  it is nearly over, it ran out, or it could not start
                  (overlay/TrialNotice.tsx). Never blocks the overlay. */}
              <ChromeFold show={!!trial.banner && bannerSlots.has('trial')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-trial-notice">
              {trial.banner && <TrialNoticeBanner trial={trial} />}
              </ChromeFold>

              {/* Nothing said for a while: Natively stops in a minute unless
                  something is said or the user keeps going
                  (overlay/AutoStopNotice.tsx; main: MeetingEndDetector). */}
              <ChromeFold show={autoStop.stopsAt !== null && bannerSlots.has('auto-stop')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-auto-stop">
              {autoStop.stopsAt !== null && <AutoStopNoticeBanner notice={autoStop} />}
              </ChromeFold>

              {/* An Ambient AI Chat meeting, from its start: users turn the
                  setting on thinking it is something good, then report the mic
                  as broken. Say why, and turn it off from here; main starts
                  the meeting's capture (setAmbientChatEnabled). */}
              <ChromeFold show={showAmbientMicNotice && bannerSlots.has('ambient-mic')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-ambient-mic">
              {showAmbientMicNotice && (
                <OverlayBanner
                  className="mx-4"
                  tone="warning"
                  icon={<MicOff strokeWidth={2.2} />}
                  title={t('Mic is off')}
                  message={t('Ambient AI Chat is on, so this meeting is not being heard or transcribed.')}
                  onDismiss={() => setAmbientMicDismissed(true)}
                  dismissLabel={t('Dismiss')}
                  actions={
                    <OverlayBannerButton
                      variant="primary"
                      onClick={() => window.electronAPI?.setAmbientChatEnabled?.(false)}
                    >
                      {t('Turn on mic')}
                    </OverlayBannerButton>
                  }
                />
              )}
              </ChromeFold>

              {/* PR #173: STT Not Configured Warning Banner */}
              <ChromeFold show={sttNotConfigured && !trialExplainsNoStt && bannerSlots.has('stt-not-configured')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-stt-not-configured">
              {sttNotConfigured && !trialExplainsNoStt && (
                /*
                  The shared banner, as an error: with no provider nothing is
                  transcribed at all. It was a hand-rolled orange box (orange
                  text on an orange wash, a dismiss ✕ that only showed on
                  hover). Title and sentence are the existing keys.
                */
                <OverlayBanner
                  className="mx-4"
                  tone="error"
                  icon={<MicOff strokeWidth={2.2} />}
                  title={t('Transcription Not Configured')}
                  message={t('No STT provider selected. Open Settings → Audio to pick one.')}
                  onDismiss={() => setSttNotConfigured(false)}
                  dismissLabel={t('Dismiss')}
                  actions={
                    <OverlayBannerButton
                      variant="primary"
                      // Settings › Audio, which is where the sentence sends
                      // the user. This used to open the quick-toggles popup.
                      onClick={() => window.electronAPI?.openSettingsTab?.('audio')}
                    >
                      {t('Open Settings')}
                    </OverlayBannerButton>
                  }
                />
              )}
              </ChromeFold>

              {/* Auto Answer was on but is paused: it is now Pro, or free when
                  the user shares the transcripts of meetings where it runs
                  (autoAnswerAccess.ts). Opens Settings › General, where the
                  consent sheet explains exactly what is shared. */}
              <ChromeFold show={autoAnswerAccessNotice && bannerSlots.has('auto-answer-access')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-auto-answer-access">
              {autoAnswerAccessNotice && (
                <OverlayBanner
                  className="mx-4"
                  tone="warning"
                  icon={<Sparkles strokeWidth={2.2} />}
                  title={t('Auto Answer is paused')}
                  message={t('Auto Answer is now part of Natively Pro. Keep it free by sharing meeting transcripts to improve it, or get Pro.')}
                  onDismiss={() => setAutoAnswerAccessNotice(false)}
                  dismissLabel={t('Dismiss')}
                  actions={
                    <OverlayBannerButton variant="primary" onClick={() => { setAutoAnswerAccessNotice(false); window.electronAPI?.openSettingsTab?.('general'); }}>
                      {t('Choose')}
                    </OverlayBannerButton>
                  }
                />
              )}
              </ChromeFold>

              {/* Without Pro a Pro mode was switched off, or the trial's end
                  deleted the résumé (overlay/proStandDownCopy.mjs). Closing or
                  acting on it tells main, which stops sending it. */}
              <ChromeFold show={proStandDownBanner !== null && bannerSlots.has('pro-stand-down')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-pro-stand-down">
              {proStandDownBanner && (
                <OverlayBanner
                  className="mx-4"
                  tone="warning"
                  icon={<Lock strokeWidth={2.2} />}
                  title={proStandDownBanner.title}
                  message={proStandDownBanner.message}
                  onDismiss={() => { setProStandDown(null); window.electronAPI?.proStandDownNoticeSeen?.()?.catch?.(() => {}); }}
                  dismissLabel={t('Dismiss')}
                  actions={
                    <OverlayBannerButton variant="primary" onClick={() => { setProStandDown(null); window.electronAPI?.proStandDownNoticeSeen?.()?.catch?.(() => {}); window.electronAPI?.openSettingsTab?.(proStandDownBanner.tab); }}>
                      {proStandDownBanner.action}
                    </OverlayBannerButton>
                  }
                />
              )}
              </ChromeFold>

              {/* One of the user's own AI keys is invalid or out of credit
                  (overlay/ownKeyRefusedCopy.mjs). The app skips it; this says
                  which and why, once per key. */}
              <ChromeFold show={ownKeyRefusedBanner !== null && bannerSlots.has('own-key-refused')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-own-key-refused">
              {ownKeyRefusedBanner && (
                <OverlayBanner
                  className="mx-4"
                  tone="warning"
                  icon={<KeyRound strokeWidth={2.2} />}
                  title={ownKeyRefusedBanner.title}
                  message={ownKeyRefusedBanner.message}
                  onDismiss={() => setOwnKeyRefused(null)}
                  dismissLabel={t('Dismiss')}
                  actions={
                    <OverlayBannerButton variant="primary" onClick={() => { setOwnKeyRefused(null); window.electronAPI?.openSettingsTab?.(ownKeyRefusedBanner.tab); }}>
                      {ownKeyRefusedBanner.action}
                    </OverlayBannerButton>
                  }
                />
              )}
              </ChromeFold>

              {/* #630, the screen mirrored to a projector or another display:
                  - shown-after-mirror: Natively hid itself during the mirror and
                    is back now it ended. Only after it ends: during it, the
                    notice would be on the shared screen too.
                  - shown-while-mirrored: the user pressed Toggle Visibility
                    while mirrored, so Natively is on the shared screen anyway.
                    Say so, and how to hide it again. */}
              <ChromeFold show={mirrorNotice !== null && bannerSlots.has('mirror-notice')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-mirror-notice">
              {mirrorNotice && (
                <OverlayBanner
                  className="mx-4"
                  tone="warning"
                  icon={<MonitorOff strokeWidth={2.2} />}
                  title={mirrorNotice === 'shown-while-mirrored' ? t('Your screen is mirrored') : t('Hidden while your screen was mirrored')}
                  message={mirrorNotice === 'shown-while-mirrored'
                    ? `${t('Natively is showing on the other display too. To hide it, press')} ${(shortcuts.toggleVisibility ?? []).join(isMac ? '' : '+')}.`
                    : t('A mirrored display shows everything on your screen, so Natively stayed off both. To keep it on your own screen while you present, extend your desktop instead.')}
                  onDismiss={() => setMirrorNotice(null)}
                  dismissLabel={t('Dismiss')}
                />
              )}
              </ChromeFold>

              {/* Transcription failed or is reconnecting. These two used to
                  be pills in the status row ("STT needs attention", "STT
                  reconnecting"); warnings and errors are banners now (owner
                  request), so each says what happened in a sentence and the
                  failure carries the fix. */}
              <ChromeFold show={sttStatusBannerOpen && bannerSlots.has(sttStatusBanner?.tone === 'error' ? 'stt-error' : 'stt-warning')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-stt-status">
              {sttStatusBanner && (
                <OverlayBanner
                  className="mx-4"
                  tone={sttStatusBanner.tone}
                  icon={sttStatusBanner.kind === 'pack' || sttStatusBanner.kind === 'behind'
                    ? <Clock strokeWidth={2.2} />
                    : sttStatusBanner.kind === 'stopped'
                    ? <MicOff strokeWidth={2.2} />
                    : sttStatusBanner.kind === 'backup'
                      ? <Repeat2 strokeWidth={2.2} />
                      : <RefreshCw strokeWidth={2.2} className="ov-banner-spin" />}
                  title={sttStatusBanner.title}
                  message={sttStatusBanner.message}
                  onDismiss={() => setSttBannerDismissed((prev) => (prev.includes(sttStatusBanner.key) ? prev : [...prev, sttStatusBanner.key]))}
                  dismissLabel={t('Dismiss')}
                  actions={sttStatusBanner.tone === 'error' || sttStatusBanner.kind === 'behind' ? (
                    <OverlayBannerButton
                      variant="primary"
                      onClick={() => window.electronAPI?.openSettingsTab?.(sttStatusBanner.settingsTab ?? 'audio')}
                    >
                      {sttStatusBanner.action ?? t('Open Settings')}
                    </OverlayBannerButton>
                  ) : undefined}
                />
              )}
              </ChromeFold>

              {/* A page capture (Cmd/Ctrl+Shift+Y) fell back to a screenshot,
                  or captured nothing. It used to be an amber pill whose
                  explanation lived in a tooltip; the banner shows the
                  explanation. Label and detail are main's own strings
                  (electron/services/pageCaptureFallback.ts). */}
              <ChromeFold show={!!captureFallback && bannerSlots.has('capture-fallback')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-capture-fallback">
              {captureFallback && (
                <OverlayBanner
                  className="mx-4"
                  // "Capture failed — nothing was attached" is the one case
                  // where neither the page nor a screenshot got through.
                  tone={captureFallback.label.startsWith('Capture failed') ? 'error' : 'warning'}
                  icon={<Image strokeWidth={2.2} />}
                  title={captureFallback.label}
                  message={captureFallback.detail}
                  onDismiss={() => setCaptureFallback(null)}
                  dismissLabel={t('Dismiss page capture notice')}
                  // The detail sends the user to pair or re-pair the extension
                  // in Settings → Companion (tab id phone-mirror); take them there.
                  actions={captureFallback.detail.includes('Settings → Companion') ? (
                    <OverlayBannerButton
                      variant="primary"
                      onClick={() => window.electronAPI?.openSettingsTab?.('phone-mirror')}
                    >
                      {t('Open Companion')}
                    </OverlayBannerButton>
                  ) : undefined}
                />
              )}
              </ChromeFold>

              {/* #647 Problem A: the screenshot answer came back as an
                  assessment refusal and was retried with the capture cropped
                  to the browser's page area. Warning tone: the answer the
                  user sees is degraded, and the selective screenshot
                  (⌘/Ctrl+Shift+H) is the way around it. */}
              <ChromeFold show={!!refusalRetryNotice && bannerSlots.has('refusal-retry')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-refusal-retry">
              {refusalRetryNotice && (
                <OverlayBanner
                  className="mx-4"
                  tone="warning"
                  icon={<Crop strokeWidth={2.2} />}
                  title={t('Answer was retried without the browser border')}
                  message={refusalRetryNotice.improved
                    ? t('The screenshot included the browser border, which can read as a live test. Answer re-asked with just the page. Next time, crop out the browser with a selective screenshot.')
                    : t('The screenshot included the browser border, which can read as a live test. Next time, crop out the browser with a selective screenshot.')}
                  onDismiss={() => setRefusalRetryNotice(null)}
                  dismissLabel={t('Dismiss')}
                />
              )}
              </ChromeFold>

              {/* The two stealth-typing banners sit up here with the rest
                  (owner request); they used to sit above the prompt input. */}
              {/* Stealth hotkey conflict banner — shown if globalShortcut.register()
                                  failed for chat:focusInput (typically because the configured
                                  activation hotkey is already claimed by another app or by the
                                  OS). Click-to-activate still works (mousedown listener is
                                  independent of the hotkey), but the user can rebind in Settings. */}
              <ChromeFold show={!!stealthHotkeyConflict && bannerSlots.has('hotkey-conflict')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-hotkey-conflict">
              {stealthHotkeyConflict && (
                /*
                  The shared banner, as a warning: clicking the input still
                  activates stealth typing. It was a hand-rolled rose box
                  that printed the raw accelerator ("CommandOrControl+
                  Shift+Space"); the keys are now drawn as the platform's
                  own keycaps, the way the input placeholder draws them.
                  No title: the two halves of the sentence are the existing
                  keys, and they do not split into a heading and a body.
                */
                <OverlayBanner
                  className="mx-4"
                  data-stealth-ignore="true"
                  icon={<Keyboard strokeWidth={2.2} />}
                  message={
                    <>
                      {t('Stealth typing hotkey')}{' '}
                      <span className="ov-banner-keys">
                        {acceleratorToKeys(stealthHotkeyConflict).map((key, i) => (
                          <kbd key={i}>{key}</kbd>
                        ))}
                      </span>{' '}
                      {t('is already in use. Click the input to activate, or rebind in Settings.')}
                    </>
                  }
                  onDismiss={() => {
                    dismissedHotkeyConflictRef.current = stealthHotkeyConflict;
                    setStealthHotkeyConflict(null);
                  }}
                  dismissLabel={t('Dismiss')}
                  dismissButtonProps={{ 'data-stealth-ignore': 'true' }}
                  actions={
                    <OverlayBannerButton
                      variant="primary"
                      onClick={() => window.electronAPI.openSettingsTab('keybinds')}
                      data-stealth-ignore="true"
                    >
                      {t('Rebind')}
                    </OverlayBannerButton>
                  }
                />
              )}
              </ChromeFold>

              {/* Click-through refused (issue #845): once on, nothing on the
                  overlay can be clicked and its shortcut is the only way back,
                  so main will not turn it on while that shortcut cannot fire. */}
              <ChromeFold show={clickThroughRefused && bannerSlots.has('click-through-refused')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-click-through-refused">
              {clickThroughRefused && (
                <OverlayBanner
                  className="mx-4"
                  data-stealth-ignore="true"
                  icon={<Keyboard strokeWidth={2.2} />}
                  message={
                    <>
                      {clickThroughRefusedText.bannerLead}{' '}
                      <span className="ov-banner-keys">
                        {(shortcuts.toggleMousePassthrough || [getModifierSymbol('cmd'), 'Shift', 'B']).map((key, i) => (
                          <kbd key={i}>{key}</kbd>
                        ))}
                      </span>{' '}
                      {clickThroughRefusedText.bannerTail}
                    </>
                  }
                  onDismiss={() => setClickThroughRefused(false)}
                  dismissLabel={t('Dismiss')}
                  dismissButtonProps={{ 'data-stealth-ignore': 'true' }}
                  actions={
                    <OverlayBannerButton
                      variant="primary"
                      onClick={() => window.electronAPI.openSettingsTab('keybinds')}
                      data-stealth-ignore="true"
                    >
                      {t('Rebind')}
                    </OverlayBannerButton>
                  }
                />
              )}
              </ChromeFold>

              {/* Stealth tap permission banner — shown only when the user
                                  pressed the activation hotkey but Accessibility wasn't
                                  granted. macOS-only: Accessibility is a TCC concept that
                                  doesn't exist on Windows, and the underlying CGEventTap
                                  Rust module ships only in the Darwin binary. Gating here
                                  is belt-and-suspenders on top of the native-side gate. */}
              <ChromeFold show={isMac && stealthPermissionMissing && bannerSlots.has('stealth-permission')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-accessibility">
              {isMac && stealthPermissionMissing && (
                <OverlayBanner
                  className="mx-4"
                  data-stealth-ignore="true"
                  /*
                    Unified onto the same primitive as the system-audio
                    banner above: same surface, radius, padding, type ramp,
                    icon chip, primary/secondary button pair and inline ✕.
                    Previously this was a second design for the same job
                    (bare sentence + three flat amber buttons + a "×" glyph).
                    The heading is new; the sentence below it is byte-for-byte
                    the existing key, which has shipped ja/ru translations.
                  */
                  title={t('Accessibility Access Needed')}
                  message={t('Stealth typing needs Accessibility access. Grant it in System Settings, then restart Natively.')}
                  onDismiss={() => setStealthPermissionMissing(false)}
                  dismissLabel={t('Dismiss')}
                  dismissButtonProps={{ 'data-stealth-ignore': 'true' }}
                  actions={
                    <>
                      <OverlayBannerButton
                        variant="primary"
                        onClick={() => window.electronAPI.stealthTapOpenSettings()}
                        title={t('Open macOS Accessibility privacy settings')}
                        data-stealth-ignore="true"
                      >
                        {t('Open Settings')}
                      </OverlayBannerButton>
                      <OverlayBannerButton
                        variant="secondary"
                        onClick={async () => {
                          if (appRestarting) return; // in-flight guard
                          setAppRestarting(true);
                          try {
                            await window.electronAPI?.restartApp?.();
                          } catch (err) {
                            console.warn('[UI] restart-app failed:', err);
                            setAppRestarting(false);
                          }
                        }}
                        disabled={appRestarting}
                        aria-busy={appRestarting}
                        data-stealth-ignore="true"
                        title={t('Accessibility grants often need a full app restart to take effect')}
                      >
                        {appRestarting ? t('Restarting…') : t('Restart Now')}
                      </OverlayBannerButton>
                    </>
                  }
                />
              )}
              </ChromeFold>

              {/* Windows: the same failure (the keyboard hook would not
                  start) sets this state, but the banner above is macOS-only,
                  so stealth typing just did nothing. There is no permission
                  to grant; the usual cause is security software blocking the
                  low-level hook. */}
              <ChromeFold show={isWindows && stealthPermissionMissing && bannerSlots.has('stealth-permission')} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} innerClassName="pt-3 pb-1" testId="fold-stealth-hook-blocked">
              {isWindows && stealthPermissionMissing && (
                <OverlayBanner
                  className="mx-4"
                  data-stealth-ignore="true"
                  title={t('Stealth Typing Blocked')}
                  message={t('Windows did not let Natively capture typing. This is usually security software blocking the keyboard hook. Allow Natively there, then try again.')}
                  onDismiss={() => setStealthPermissionMissing(false)}
                  dismissLabel={t('Dismiss')}
                  dismissButtonProps={{ 'data-stealth-ignore': 'true' }}
                  actions={
                    <OverlayBannerButton
                      variant="primary"
                      onClick={() => { void window.electronAPI.stealthTapStart?.(); }}
                      title={t('Try to start stealth typing again')}
                      data-stealth-ignore="true"
                    >
                      {t('Try Again')}
                    </OverlayBannerButton>
                  }
                />
              )}
              </ChromeFold>

              {/* Phase 3 — Dynamic action card row (Cluely-style live triggers).
                                Appears between status pills and rolling transcript so users see
                                actionable suggestions in their primary scan path. Bar self-hides
                                when no actions are present. */}
              <DynamicActionBar
                onAcceptAction={(action: DynamicActionPayload) => {
                  void handleWhatToSay(action.promptInstruction);
                }}
                surfaceStyle={appearance.chipStyle}
                requestHeightMotion={requestChromeHeightMotion}
                // The keycap names the shortcut only when pressing it will
                // actually fire: global shortcuts on, and the chord not taken
                // by another app (useShortcuts' registration conflicts).
                shortcutKeys={globalShortcutsEnabled && !shortcutConflicts.has('acceptSuggestion') ? shortcuts.acceptSuggestion : []}
                shortcutEnabled={isExpanded}
              />

              {/* Rolling Transcript Bar — live transcript + on-demand diagnostics
                  for hard failures. Reconnecting/awaiting-audio status is owned by
                  the top status pill, so the bar no longer mounts for those (which
                  also avoids an empty bar / duplicated status text). */}
              <ChromeFold show={!!(showTranscript && rollingTranscript)} overlayVisible={isExpanded} requestHeightMotion={requestChromeHeightMotion} testId="fold-transcript">
                <RollingTranscript
                  text={rollingTranscript}
                  isActive={isInterviewerSpeaking}
                  surfaceStyle={appearance.transcriptStyle}
                  interviewerChannel={{
                    status: interviewerSttIndicatorStatus,
                    error: interviewerSttIndicatorError,
                    provider: sttInterviewerProvider,
                  }}
                  microphoneChannel={{
                    status: sttUserStatus,
                    error: sttUserError,
                    provider: sttUserProvider,
                  }}
                />
              </ChromeFold>

              {/* Chat History - Only show if there are messages OR active states,
                  or a pinned height that needs a viewport to fill it. No padding
                  while mounted for the pin alone: box-sizing keeps a padded box
                  at its padding (32px) however small its max-height, which
                  showed as a gap under the transcript and pushed the footer
                  past the window once the chrome had outgrown the pin. */}
              {/* AUTO EXPAND / CONTRACT — the animated box.
                  Its height carries OVERLAY_RESIZE_TWEEN (300ms /
                  cubic-bezier(0.22, 1, 0.36, 1)) while the panel's WIDTH keeps
                  its 420ms spring; the scroller inside keeps its
                  natural, content-driven height so the ResizeObserver that feeds
                  the tween measures something the tween cannot change. The clip
                  lives HERE and not on the card because the card's own
                  overflow-hidden would slice the footer off for the whole tween.
                  `relative z-10` is lifted off the scroller onto this box so the
                  stacking order against the card's other children is unchanged.
                  Always mounted: it is the box that plays the contract to 0 after
                  the scroller has gone. */}
              <motion.div
                ref={viewportBoxRef}
                data-viewport-box=""
                className="relative z-10 overflow-hidden shrink-0"
                style={{ height: viewportHeightPx }}
              >
              {showAnswerPanel && (
                <motion.div
                  ref={scrollContainerRef}
                  className={`overlay-scroll-fade relative flex-1 overflow-y-auto overflow-x-hidden ${hasChatContent ? 'p-4 space-y-3' : 'p-0'} no-drag isolate`}
                  layout={false}
                  style={{ scrollbarWidth: 'none', maxHeight: scrollMaxH, minHeight: scrollMinH }}
                >
                  {/* Every row spans the full inner width of the scroll
                                        container, which itself rides the shell's animated
                                        width. Bubble max-widths are percentages so the text
                                        and code grow with the canvas — same as iMessage /
                                        Mail when their windows resize. Reflow during the
                                        700 ms tween is gentle (≈0.3 px / frame width delta)
                                        and reads as the canvas "breathing", not jitter.
                                        The other polish (sticky bottom, stable code line
                                        layout via wrapLongLines:false, stability gate that
                                        suppresses transitions during scroll) keeps the
                                        motion calm.

                                        Each row is rendered through React.memo'd MessageRow
                                        so a setMessages on the streaming row does NOT
                                        re-render every prior message — bailout fires on
                                        identity equality (msg, theme, callbacks). */}
                  {displayMessages
                    .map((msg: Message) => (
                    <MessageRow
                      key={msg.id}
                      msg={msg}
                      isLightTheme={isLightSurface}
                      isLavenderTheme={isLavenderTheme}
                      appearance={appearance}
                      renderMessageText={renderMessageText}
                    />
                  ))}

                  {/* Active Recording State with Live Transcription.
                      The pale emeralds are for a dark panel; on the light one
                      they wash out (emerald-300 on the tinted pane is about
                      1.1:1), so it takes the dark end of the scale, the way
                      the user bubble swaps blue-100 for blue-900. The label
                      and the bars are the transcript's colour at full
                      strength: at emerald-400, the label at 70%, they were
                      the faintest things on the glass and modern panels.
                      The fill stays `bg-emerald-500/10` in both: the glass and
                      modern recipes in index.css select on that class. */}
                  {isManualRecording && (
                    <div className="ov-listening-in flex flex-col items-end gap-1">
                      {/* Live transcription preview */}
                      {(manualTranscript || voiceInput) && (
                        <div className={`max-w-[85%] px-3.5 py-2.5 bg-emerald-500/10 border rounded-[18px] rounded-tr-[4px] ${isLightSurface ? 'border-emerald-600/30' : 'border-emerald-500/20'}`}>
                          <span className={`text-ov-13 ${isLightSurface ? 'text-emerald-900' : 'text-emerald-300'}`}>
                            {voiceInput}
                            {voiceInput && manualTranscript ? ' ' : ''}
                            {manualTranscript}
                          </span>
                        </div>
                      )}
                      <div className={`px-3 py-2 flex gap-1.5 items-center bg-emerald-500/10 border rounded-full ${isLightSurface ? 'border-emerald-600/30' : 'border-emerald-500/20'}`}>
                        <span className="ov-listening-wave" aria-hidden>
                          {[0, 1, 2, 3].map((i) => (
                            <span key={i} className={`stt-wave-dot w-[3px] h-1.5 rounded-full ${isLightSurface ? 'bg-emerald-700' : 'bg-emerald-300'}`} />
                          ))}
                        </span>
                        <span className={`text-[10px] ml-1 ${isLightSurface ? 'text-emerald-800' : 'text-emerald-300'}`}>{t('Listening...')}</span>
                      </div>
                    </div>
                  )}

                  {/*
                   * Shimmering "Thinking..." indicator (no card chrome —
                   * see `.ai-response-card` neutralization in index.css).
                   * Gated on `!hasStreamingPlaceholder` so it never co-exists
                   * with a streaming system row, which already renders its own
                   * identical label inside `renderMessageText`
                   * (the `isThinking` branch there). Without this gate the
                   * user would see the word TWICE during the wait — one
                   * per surface — even though neither has a visible bubble to
                   * "double up" with anymore.
                   *
                   * Once the first token arrives the placeholder fills with
                   * text; once finalize fires `setIsProcessing(false)` clears
                   * this indicator. The gate keeps a single visible "thinking"
                   * affordance throughout the entire pre-answer phase.
                   */}
                  {isProcessing &&
                    !displayMessages.some(
                      (m) => m.role === 'system' && m.isStreaming,
                    ) && (
                    <div className="flex justify-start my-2.5 min-h-[24px] items-center">
                      <span className="natively-thinking-label text-ov-13">{t('Thinking')}</span>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                  {/* Scroll-headroom spacer — real flow content (not absolute),
                      height imperatively driven by reserveScrollHeadroomIfNeeded
                      while an interrupt is active, 0 otherwise. See
                      clientHeightAtInterruptRef's declaration for why this
                      exists: it gives the browser room to grow the panel into
                      during a code-block transition instead of clamping
                      scrollTop back toward the bottom on its own. */}
                  <div ref={scrollSpacerRef} aria-hidden="true" style={{ height: 0 }} />
                </motion.div>
              )}
              </motion.div>

              {/* Quick Actions - Minimal & Clean.
                  Split into an outer positioning-only wrapper + an inner row
                  that owns the actual flex layout and `overflow-x-hidden`
                  (present since the very first commit — see
                  d7101217 "contain horizontal scrolling to code blocks" —
                  load-bearing, not removable). The split matters because
                  `overflow-x: hidden` on an element whose `overflow-y` is
                  otherwise 'visible' makes the BROWSER coerce that y-axis to
                  'auto' per the CSS spec (you can't have one axis truly
                  visible while the other is clipped/scrollable) — so the
                  jump-to-latest pill's `bottom-full` (poking out ABOVE the
                  row) was being silently clipped by the inner row's own
                  auto-overflow box, even though every computed style on the
                  pill itself (opacity, visibility, background contrast) was
                  completely correct. Confirmed live: forcing the row's
                  overflow to 'visible' via devtools made the pill appear
                  instantly with no other changes. The outer wrapper here
                  carries no overflow of its own, so the pill (a direct child
                  of the OUTER div, sibling to the inner row) is never
                  clipped, while the inner row keeps its original horizontal
                  containment intact. */}
              <div className="relative">
                {/* Jump-to-latest pill — shown while auto-scroll is
                    suppressed (user scrolled up mid-stream) and the view
                    isn't already near the bottom. Anchored to THIS row
                    (always rendered, Answer button as its rightmost item)
                    rather than to the scroll container: the scroll container
                    only grows to scrollMaxH once content actually overflows,
                    so anchoring the pill there could visually land near the
                    top of a short conversation instead of pinned to the
                    panel's true bottom. `bottom-full` + `mb-2` floats it just
                    above this row's top edge — directly above the Answer
                    button — regardless of the row's or the chat history's
                    height, no scroll-content dependency and no magic pixel
                    offsets.

                    Sized and positioned to match ResizeToggle
                    (src/components/ui/ResizeToggle.tsx) at the user's
                    request, but NOT the same material or motion — see the
                    style/transition comments on the element below for the
                    current surface (overlay-icon-surface) and animation
                    (asymmetric spring-in / ease-out-exit) actually in use.
                    Unlike ResizeToggle this pill does NOT default to a
                    dimmed 0.72 opacity — that dimming exists there because
                    window-chrome controls should recede until interacted
                    with, but this pill only ever appears when there's
                    actually something to jump to, so staying fully visible
                    is the right call for what is effectively a lightweight
                    notification affordance. */}
                <AnimatePresence>
                  {showJumpToLatest && (
                    <motion.button
                      key="jump-to-latest"
                      type="button"
                      // Same "don't steal focus from the chat input" idiom
                      // ResizeToggle uses — see its onMouseDown comment.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={handleJumpToLatest}
                      aria-label={t('Jump to latest')}
                      title={t('Jump to latest')}
                      data-interface-theme={interfaceTheme}
                      // NOT overlay-resize-toggle-surface/appearance.shellStyle
                      // despite matching ResizeToggle everywhere else on this
                      // button (motion, size, gloss sheen): that surface is
                      // documented in index.css as "matches the shell/pill
                      // material" specifically FOR chrome that floats OUTSIDE
                      // the panel (ResizeToggle, TopPill's outer pill), where
                      // it contrasts against the transparent desktop behind
                      // it. This pill lives INSIDE the panel — same material
                      // as its own background renders it nearly invisible
                      // there (confirmed visually: shellStyle's background is
                      // within a few RGB points of the panel body it sits on,
                      // and default theme carries no box-shadow on that
                      // surface to compensate). overlay-icon-surface +
                      // appearance.iconStyle is index.css's own "embedded
                      // button" recipe (used by the X/remove-attachment
                      // buttons etc.) — deliberately a lighter tone so
                      // embedded controls pop against the panel body instead
                      // of blending into it.
                      //
                      // No inline border here (a previous version hardcoded
                      // one): every other .overlay-icon-surface consumer in
                      // this file (e.g. the X/remove-attachment button) is
                      // borderless and lets each theme's CSS own the edge
                      // treatment entirely — modern's rule sets a real
                      // `border` with !important, but liquid-glass's rule
                      // deliberately has NO border at all, relying purely on
                      // its box-shadow insets for the glass edge highlight
                      // (matching border-color:transparent on the sibling
                      // .overlay-resize-toggle-surface glass rule). A
                      // hardcoded inline border here would sit on top of the
                      // glass box-shadow and read as a generic flat outline
                      // instead of the intended glass look — dropping it
                      // lets default/liquid-glass/modern each fully own their
                      // own established per-theme styling, which is what
                      // "same style as default, liquid-glass-y in glass,
                      // modern-y in modern" actually means here.
                      className="absolute right-3 bottom-full mb-2 z-20 no-drag flex h-[28px] w-[28px] items-center justify-center overflow-hidden rounded-full overlay-icon-surface overlay-icon-surface-hover overlay-text-interactive"
                      // `position: 'absolute'` inline is NOT redundant with the
                      // `absolute` Tailwind class above — modern theme's own
                      // `[data-interface-theme="modern"] .overlay-icon-surface`
                      // rule (index.css) sets `position: relative` (needed for
                      // that rule's own ::before gloss pseudo-element, which
                      // every other .overlay-icon-surface consumer wants,
                      // since none of them are absolutely positioned floating
                      // chrome like this pill is). That selector is MORE
                      // specific than a bare `.absolute` utility class (two
                      // class-level selectors vs one) and isn't tagged
                      // !important, so in modern theme it silently won the
                      // cascade and knocked this button out of its intended
                      // floating position back into normal document flow —
                      // confirmed live: the pill rendered pinned to the row's
                      // LEFT edge instead of floating top-right in modern
                      // theme only (default/liquid-glass don't set `position`
                      // on this class at all, so they were unaffected). An
                      // inline style always wins over a non-!important class
                      // rule regardless of selector specificity, so this is
                      // the surgical fix — no change to the shared class used
                      // by every other embedded icon button in the app.
                      style={{ ...appearance.iconStyle, position: 'absolute' }}
                      // Asymmetric enter/exit, not the same curve reversed.
                      // Enter: this pill is a notification-style affordance
                      // (see the block comment above) that appears because
                      // the user just made a deliberate scroll-up gesture —
                      // it should feel like it rises up to meet them, so it
                      // slides up a few px (y: 6 -> 0) while it fades/scales
                      // in, using a spring (not the file's usual tween) for
                      // the same "alive" quality ResizeToggle's icon-swap
                      // reserves for its own state changes. Exit: the user
                      // scrolled back to the bottom themselves (or clicked
                      // it) — there's nothing left to communicate, so it
                      // should get out of the way fast. It settles down
                      // slightly (y: 0 -> 4, the mirror-opposite direction of
                      // the entrance) on the file's established strong
                      // ease-out curve at a shorter duration than the
                      // entrance, rather than reusing the entrance transition
                      // in reverse.
                      initial={
                        prefersReducedMotionRef.current
                          ? { opacity: 0 }
                          : { opacity: 0, scale: 0.9, y: 6 }
                      }
                      animate={
                        prefersReducedMotionRef.current
                          ? { opacity: 1, transition: { duration: 0.15, ease: [0.23, 1, 0.32, 1] } }
                          : {
                              opacity: 1,
                              scale: 1,
                              y: 0,
                              transition: { type: 'spring', duration: 0.4, bounce: 0.22 },
                            }
                      }
                      exit={
                        prefersReducedMotionRef.current
                          ? { opacity: 0, transition: { duration: 0.12, ease: [0.23, 1, 0.32, 1] } }
                          : {
                              opacity: 0,
                              scale: 0.95,
                              y: 4,
                              transition: { duration: 0.15, ease: [0.23, 1, 0.32, 1] },
                            }
                      }
                      whileHover={
                        prefersReducedMotionRef.current
                          ? undefined
                          : { scale: 1.06, transition: { duration: 0.15, ease: [0.23, 1, 0.32, 1] } }
                      }
                      whileTap={
                        prefersReducedMotionRef.current
                          ? undefined
                          : { scale: 0.92, transition: { duration: 0.1, ease: [0.23, 1, 0.32, 1] } }
                      }
                    >
                      {/* No manual gloss-sheen span here (an earlier version
                          copied ResizeToggle's jelly-gloss <span> wholesale).
                          Removed: the other overlay-icon-surface consumer in
                          this file (the X/remove-attachment button, ~line
                          8116) has no such decoration and relies entirely on
                          the shared CSS class for its per-theme look — modern
                          theme's own `.overlay-icon-surface::before` rule
                          already generates an equivalent gloss pseudo-element
                          purely in CSS, so a manual span duplicated it there,
                          and liquid-glass's box-shadow insets already supply
                          its own highlight. In DEFAULT theme specifically the
                          manual sheen had no CSS counterpart to duplicate, so
                          it just added an out-of-place glossy highlight none
                          of this theme's other flat embedded buttons have —
                          exactly the "mixed-in modern styling" this button
                          shouldn't have. Dropping it makes all three themes
                          consistent with how every other overlay-icon-surface
                          button in the app is styled: pure CSS-class-driven,
                          no bespoke JSX decoration layered on top. */}
                      <span
                        className="relative grid place-items-center"
                        style={{ transform: 'translate(-0.5px, -0.5px)' }}
                      >
                        {/* ArrowDown, not ChevronDown — this file already
                            uses a plain ChevronDown for an unrelated
                            expand/collapse accordion affordance (~line 8397),
                            so reusing it here for "jump to latest" would
                            collide with that established meaning. A caret
                            reads as "expand/more options"; a stemmed arrow
                            reads unambiguously as "scroll/jump to end" even
                            at this button's small (14px) render size, where
                            the previously-used double-chevron (ChevronsDown)
                            visually compressed into what looked like a single
                            plain arrow anyway — confirmed live via
                            screenshot. */}
                        <ArrowDown className="h-3.5 w-3.5" strokeWidth={2} />
                      </span>
                    </motion.button>
                  )}
                </AnimatePresence>
                {(() => {
                  const chipClass = `flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium border transition-all active:scale-95 duration-200 interaction-base interaction-press whitespace-nowrap shrink-0 ${quickActionClass}`;
                  const answerChipClass = (recording: boolean) =>
                    `flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium transition-all active:scale-95 duration-200 interaction-base interaction-press min-w-[74px] whitespace-nowrap shrink-0 ${
                      recording
                        ? 'bg-red-500/10 text-red-400 ring-1 ring-red-500/20'
                        : 'overlay-chip-surface overlay-text-interactive'
                    }`;
                  // A label drawn by CSS (::before + attr), for layout copies
                  // only: it takes exactly the width real text would, but it is
                  // not DOM text, so the copies never show up in textContent,
                  // text queries or text search.
                  const ghost = (text: string) => <span className="ov-ghost-label" data-label={text} />;
                  // Lavender: the hero's paper pill (hlg-*), icon and label in its slots.
                  const heroChipClass = 'hlg-sm hero-pill hero-hotkey interaction-base interaction-press shrink-0';
                  const heroIcon = (Icon: typeof Mic) => <Icon size={11} strokeWidth={2} />;
                  // From the shared list, so Settings › Overlay draws the same word.
                  const answerLabel = t(OVERLAY_BUTTONS.answer.label);
                  const answerContent = isLavenderTheme ? (
                    <span className="flex items-center gap-[5px]">
                      <Mic size={11} strokeWidth={2} /> {answerLabel}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5">
                      <Mic className="w-3 h-3 opacity-70" /> {answerLabel}
                    </span>
                  );
                  const stopContent = (
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-pulse" />
                      {t('Stop')}
                    </span>
                  );
                  // The voice chip is labelled Speak, not Answer (the owner,
                  // 2026-10-30: "Answer" sat beside "What to answer?"; you
                  // speak a question and Stop sends it). Speak over Ask for
                  // its width, close to Answer's. It is as wide as its wider
                  // label: invisible copies of both share one grid cell with
                  // the live label, so Speak ⇄ Stop never slides the rest of
                  // the row sideways.
                  const answerSizers = (
                    <>
                      <span className="ov-chip-sizer flex items-center gap-1.5" aria-hidden>
                        <span className="w-3 h-3 shrink-0" />
                        {ghost(answerLabel)}
                      </span>
                      <span className="ov-chip-sizer flex items-center gap-1.5" aria-hidden>
                        <span className="w-1.5 h-1.5 shrink-0" />
                        {ghost(t('Stop'))}
                      </span>
                    </>
                  );
                  // The row laid out on one line, invisible and inert: its
                  // width is what the collapsed panel needs (see the measuring
                  // effect). Same classes and icons as the real chips; spans,
                  // not buttons, and CSS-drawn labels.
                  const measureChip = (id: OverlayButtonId) => {
                    if (isLavenderTheme) {
                      const { Icon, label } = overlayButtonFace(id, t, overlayCustomButtons);
                      return (
                        <span key={id} className={`hlg-button hlg-lavender ${heroChipClass}${id === 'answer' ? ' min-w-[74px]' : ''}`}>
                          <span className="hlg-content">
                            {id === 'answer' ? (
                              <span className="hlg-label"><span className="ov-chip-stack">{answerSizers}</span></span>
                            ) : (
                              <>
                                <span className="hlg-icon">{heroIcon(Icon)}</span>
                                <span className="hlg-label">{ghost(label)}</span>
                              </>
                            )}
                          </span>
                        </span>
                      );
                    }
                    if (id === 'answer') {
                      return (
                        <span key={id} className={answerChipClass(false)} style={appearance.chipStyle}>
                          <span className="ov-chip-stack">{answerSizers}</span>
                        </span>
                      );
                    }
                    const { Icon, label } = overlayButtonFace(id, t, overlayCustomButtons);
                    return (
                      <span key={id} className={chipClass} style={appearance.chipStyle}>
                        <Icon className="w-3 h-3 opacity-70" />
                        {ghost(label)}
                      </span>
                    );
                  };
                  const onBuiltinChip: Record<Exclude<BuiltinOverlayButtonId, 'answer'>, () => void> = {
                    what_to_answer: () => void handleWhatToSay(),
                    clarify: () => void handleClarify(),
                    recap: () => void handleRecap(),
                    follow_up: () => void handleFollowUpQuestions(),
                    brainstorm: () => void handleBrainstorm(),
                    catch_me_up: () => void handleLiveHelper('catch_me_up'),
                    define: () => void handleLiveHelper('define'),
                    sound_smart: () => void handleLiveHelper('sound_smart'),
                  };
                  // The user's own buttons ask their prompt (handleCustomButton).
                  const onChip = (id: Exclude<OverlayButtonId, 'answer'>) =>
                    isBuiltinOverlayButtonId(id) ? onBuiltinChip[id] : () => void handleCustomButton(id);
                  const chip = (id: OverlayButtonId) => {
                    if (isLavenderTheme) {
                      if (id === 'answer') {
                        return (
                          <HeroGlassButton
                            key={id}
                            variant="lavender"
                            onClick={handleAnswerNow}
                            className={`${heroChipClass} min-w-[74px]${isManualRecording ? ' hero-recording' : ''}`}
                          >
                            <span className="ov-chip-stack">
                              {answerSizers}
                              <span className="flex justify-center">
                                <SwapText swapKey={isManualRecording ? 'stop' : 'answer'}>
                                  {isManualRecording ? stopContent : answerContent}
                                </SwapText>
                              </span>
                            </span>
                          </HeroGlassButton>
                        );
                      }
                      const { Icon, label } = overlayButtonFace(id, t, overlayCustomButtons);
                      return (
                        <HeroGlassButton key={id} variant="lavender" onClick={onChip(id)} className={heroChipClass} icon={heroIcon(Icon)} data-guide={id === 'what_to_answer' ? 'what-to-answer' : undefined}>
                          {label}
                        </HeroGlassButton>
                      );
                    }
                    if (id === 'answer') {
                      return (
                        <button
                          key={id}
                          onClick={handleAnswerNow}
                          className={answerChipClass(isManualRecording)}
                          style={isManualRecording ? undefined : appearance.chipStyle}
                        >
                          <span className="ov-chip-stack">
                            {answerSizers}
                            <span className="flex justify-center">
                              <SwapText swapKey={isManualRecording ? 'stop' : 'answer'}>
                                {isManualRecording ? stopContent : answerContent}
                              </SwapText>
                            </span>
                          </span>
                        </button>
                      );
                    }
                    const { Icon, label } = overlayButtonFace(id, t, overlayCustomButtons);
                    return (
                      <button key={id} onClick={onChip(id)} className={chipClass} style={appearance.chipStyle} data-guide={id === 'what_to_answer' ? 'what-to-answer' : undefined}>
                        <Icon className="w-3 h-3 opacity-70" /> {label}
                      </button>
                    );
                  };
                  return (
                    <>
                      <div
                        ref={quickRowRef}
                        className={`ov-chip-row ov-quickrow-pad flex flex-wrap justify-center px-4 items-center gap-1.5 pb-3 max-w-full overflow-visible ${rollingTranscript && showTranscript ? 'pt-1' : 'pt-3 is-bare'}`}
                      >
                        {/* One row: the five buttons picked in Settings ›
                            Overlay, in its order. */}
                        {overlayRow.map(chip)}
                      </div>
                      <div ref={rowMeasureRef} className="ov-row-measure flex flex-nowrap items-center gap-1.5 px-4" aria-hidden inert>
                        {overlayRow.map(measureChip)}
                      </div>
                    </>
                  );
                })()}
              </div>

              {/* Input Area */}
              <div className="p-3 pt-0">
                {/* Latent Context Preview (Attached Screenshot). It folds open
                    and closed with the card instead of jumping it. */}
                <ScreenshotTray
                  shots={attachedContext}
                  onRemove={(path) => {
                    setAttachedContext((prev) => prev.filter((shot) => shot.path !== path));
                    discardShots([path]);
                  }}
                  onClear={() => {
                    discardShots(attachedContext.map((shot) => shot.path));
                    setAttachedContext([]);
                  }}
                  overlayVisible={isExpanded}
                  requestHeightMotion={requestChromeHeightMotion}
                  surfaceClassName={subtleSurfaceClass}
                  surfaceStyle={appearance.subtleStyle}
                  iconStyle={appearance.iconStyle}
                  isLightTheme={isLightTheme}
                  t={t}
                />

                {/* data-stealth-engage marks this subtree as
                                    the ONLY clickable region that engages the
                                    CGEventTap. See the click-to-activate
                                    useEffect (~line 2840) for the opt-IN
                                    rationale — buttons elsewhere in the
                                    overlay no longer accidentally engage the
                                    tap and break inputs in Settings/Model
                                    Selector windows. */}
                <div
                  className="relative group"
                  data-stealth-engage="true"
                  onDragOver={(e) => {
                    // Issue #351: accept image files from Finder/Explorer.
                    if (![...e.dataTransfer.types].includes('Files')) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const files = imageFilesFromDrop(e.dataTransfer.files);
                    void Promise.all(
                      files.map(async (file) => {
                        try {
                          const result = await window.electronAPI.attachLocalImage?.(file);
                          if (result && !result.success) console.warn('[overlay] dropped image not attached:', result.error);
                        } catch (err) {
                          console.warn('[overlay] attachLocalImage failed:', err);
                        }
                      }),
                    );
                  }}
                >
                  <input
                    ref={textInputRef}
                    data-testid="overlay-chat-input"
                    type="text"
                    value={inputValue}
                    onChange={(e) => { setInputValue(e.target.value); setSkillPickerIndex(0); }}
                    onPaste={(e) => {
                      // Issue #351: Cmd/Ctrl+V with only an image on the
                      // clipboard attaches it like a screenshot; any text
                      // pastes natively (see overlayPasteAction).
                      const action = overlayPasteAction(e.clipboardData);
                      const attachClipboardImage = window.electronAPI.attachClipboardImage;
                      if (action.kind !== 'image' || !attachClipboardImage) return;
                      e.preventDefault();
                      void (async () => {
                        try {
                          const result = await attachClipboardImage();
                          if (result?.success) return;
                          // Windows: a file copied in Explorer is a file
                          // reference, not a picture, so readImage is empty.
                          const fromFiles = await Promise.all(
                            action.files.map((file) => window.electronAPI.attachLocalImage?.(file)),
                          );
                          if (!fromFiles.some((r) => r?.success)) {
                            console.warn('[overlay] pasted image not attached:', result?.error ?? 'no image on the clipboard');
                          }
                        } catch (err) {
                          console.warn('[overlay] attachClipboardImage failed:', err);
                        }
                      })();
                    }}
                    onKeyDown={(e) => {
                      // An IME (Japanese, Chinese, Korean) confirms its text with
                      // Return: that Return sent the question (2026-12-24).
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (filteredSkills.length > 0 && skillPickerQuery !== null) {
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setSkillPickerIndex((i) => Math.max(0, i - 1));
                          return;
                        }
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setSkillPickerIndex((i) => Math.min(filteredSkills.length - 1, i + 1));
                          return;
                        }
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setInputValue('');
                          return;
                        }
                        if (e.key === 'Tab' || (e.key === 'Enter' && !e.repeat)) {
                          e.preventDefault();
                          selectSkill(filteredSkills[clampedPickerIndex]);
                          return;
                        }
                      }
                      if (e.key !== 'Enter' || e.repeat) return;
                      // Cmd/Ctrl+Enter belongs to general:process-screenshots.
                      // Let it bubble to the window keydown handler instead of
                      // submitting — handleManualSubmit silently returns on an
                      // empty input, which is why the shortcut appeared dead.
                      if (e.metaKey || e.ctrlKey) return;
                      e.preventDefault();
                      handleManualSubmit();
                    }}
                    // Block native DOM focus on click — the panel becoming
                    // key window is exactly the signal coding-interview
                    // platforms watch for via window.onblur on the parent.
                    // mousedown listener (capture phase) already engaged
                    // the CGEventTap, so typing routes through that path.
                    onMouseDown={blockInputFocus}
                    readOnly={stealthTapActive}
                    // Engaged-session appearance. On macOS the input takes real
                    // DOM focus on click (the panel can hold key focus without
                    // activating), so it shows the aurora glow and the green
                    // ring only appears in the explicitly hotkey-engaged tap
                    // mode. Windows can never focus this input — doing so would
                    // steal the meeting app's foreground — so it would otherwise
                    // sit permanently unfocused-looking AND permanently green,
                    // since every click there engages the stealth hook. Drive
                    // the same aurora glow with a class instead, and drop the
                    // green, so both platforms look identical on click.
                    className={`w-full border rounded-xl pl-3 pr-10 py-2.5 text-ov-13 leading-relaxed ${inputClass} ${stealthTapActive && isWindows ? 'aurora-focus-active' : ''} ${stealthTapActive && !isWindows ? 'ring-2 ring-emerald-400/30 border-emerald-400/40 shadow-[0_0_12px_rgba(52,211,153,0.15)]' : ''}`}
                    style={appearance.inputStyle}
                  />

                  {/* Stealth-typing caret. While the hook is engaged the input
                      is readOnly and — on Windows — never DOM-focused, so the
                      OS paints no caret and the box reads as dead even though
                      keystrokes ARE arriving via StealthKeyboardManager. Mirror
                      the text invisibly to occupy the same width, then draw a
                      blinking pipe after it. Pointer-events:none so it can
                      never intercept the click that engages the tap.
                      No `appearance.inputStyle` here: that carries the input's
                      semi-transparent background, and this layer sits ON TOP
                      of the input, so it veiled the typed text for the whole
                      session — dim while engaged, full contrast the moment the
                      session ended (clicking another app). */}
                  {stealthTapActive && (
                    <div
                      ref={caretMirrorRef}
                      aria-hidden="true"
                      className="nat-caret-mirror pl-3 pr-10 py-2.5 text-ov-13 leading-relaxed"
                    >
                      <span className={`nat-caret-text ${stealthAllSelected ? 'nat-caret-selected' : ''}`}>{inputValue}</span>
                      <span className="nat-caret" />
                    </div>
                  )}

                  {/* Skill picker — portal so it escapes the overflow-hidden shell.
                      Always rendered: the layer holds it mounted for its close. */}
                  {createPortal(
                    <SkillPickerLayer
                      open={filteredSkills.length > 0 && skillPickerQuery !== null}
                      skills={filteredSkills}
                      selectedIndex={clampedPickerIndex}
                      anchorEl={textInputRef.current}
                      onSelect={selectSkill}
                    />,
                    document.body,
                  )}

                  {/* Custom Rich Placeholder */}
                  {!inputValue && (
                    <div className="absolute inset-x-3 top-1/2 -translate-y-1/2 min-w-0 overflow-hidden whitespace-nowrap pointer-events-none text-ov-13 overlay-text-muted">
                      <span className="overlay-input-placeholder-full inline-flex items-center gap-1.5">
                        <span>{t('Ask anything on screen or conversation, or')}</span>
                      <span className="flex items-center gap-1 opacity-80">
                        {(
                          shortcuts.selectiveScreenshot || [getModifierSymbol('cmd'), 'Shift', 'H']
                        ).map((key, i) => (
                          <React.Fragment key={i}>
                            {i > 0 && <span className="text-[10px]">+</span>}
                            <kbd
                              className="px-1.5 py-0.5 rounded border text-[10px] font-sans min-w-[20px] text-center overlay-control-surface overlay-text-secondary"
                              style={appearance.controlStyle}
                            >
                              {key}
                            </kbd>
                          </React.Fragment>
                        ))}
                      </span>
                      <span>{t('for selective screenshot')}</span>
                      </span>
                      <span className="overlay-input-placeholder-compact">{t('Ask anything…')}</span>
                    </div>
                  )}

                  {!inputValue && (
                    <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1 pointer-events-none opacity-20">
                      <span className="text-[10px]">↵</span>
                    </div>
                  )}
                </div>

                {/* Bottom Row. pointer-events-none on the ROW: it is a full-width,
                    30px box at z-[60], above the resize handles (z-50), so its
                    empty span shadowed the south handle's top and the corner. Only
                    its controls take the pointer. */}
                <div className="flex items-center justify-between mt-3 px-0.5 relative z-[60] pointer-events-none [&>*]:pointer-events-auto">
                  <div className="flex items-center gap-1.5">
                    <button
                      data-model-selector-toggle="true"
                      onClick={(e) => {
                        // Calculate position for detached window
                        if (!contentRef.current) return;
                        const contentRect = contentRef.current.getBoundingClientRect();
                        const buttonRect = e.currentTarget.getBoundingClientRect();
                        const GAP = 8;

                        const x = window.screenX + buttonRect.left;
                        const y = window.screenY + contentRect.bottom + GAP;

                        window.electronAPI.toggleModelSelector({ x, y, activate: false });
                      }}
                      className={isLavenderTheme
                        // The hero's model chip: a paper pill in the mono face.
                        ? 'hlg-button hlg-lavender hlg-sm hero-pill hero-mono shrink-0 interaction-base interaction-press'
                        : `
                                                flex items-center gap-1 pl-3 pr-1.5 h-7
                                                border rounded-[9px] transition-colors
                                                text-xs font-medium text-left shrink-0
                                                interaction-base interaction-press
                                                ${controlSurfaceClass}
                                            `}
                      style={isLavenderTheme ? { width: MODEL_SELECTOR_WIDTH } : { ...appearance.controlStyle, width: MODEL_SELECTOR_WIDTH }}
                    >
                      {isLavenderTheme && <span className="hlg-lens" aria-hidden="true" />}
                      <span className={isLavenderTheme ? 'hlg-content' : 'contents'}>
                      <ModelSelectorLabel>
                        {/* The model's own name only, in every style: no
                            provider, no prefix, no slug (modelChipName). */}
                        {modelChipName((() => {
                          const m = currentModel;
                          const codexCliName = getCodexCliModelDisplayName(m);
                          if (codexCliName) return codexCliName;
                          if (m.startsWith('ollama-')) return m.replace('ollama-', '');
                          // LiteLLM ids carry two prefixes — ours and the proxy's
                          // upstream — so the raw id reads `litellm/openai/gpt-4o`.
                          // This MUST sit above the displayName branch below:
                          // getCurrentModelDisplayName() returns currentModelId
                          // verbatim for LiteLLM, so that path would render the
                          // full id and this chip only shows its first 16 characters.
                          if (m.startsWith('litellm/')) return litellmModelLabel(m);
                          // 9Router stacks the same two prefixes — ours and the
                          // instance's upstream namespace — so a raw id reads
                          // `ninerouter/minimax/MiniMax-M3`. Same position rule as
                          // LiteLLM above: getCurrentModelDisplayName() returns
                          // currentModelId verbatim for a gateway, so below the
                          // displayName branch this chip renders the whole id.
                          if (m.startsWith('ninerouter/')) return gatewayModelLabel(m);
                          // AgentRouter: one prefix over a bare vendor id, so the
                          // raw id reads `agentrouter/claude-opus-5` and the 16-char
                          // chip would show only "agentrouter/clau". Same rule.
                          if (m.startsWith('agentrouter/')) return gatewayModelLabel(m);
                          // OpenCode: one prefix over a bare vendor id, so the raw
                          // id reads `opencode/claude-sonnet-5` and the 16-char chip
                          // would show only "opencode/claude". Same rule.
                          if (m.startsWith('opencode/')) return gatewayModelLabel(m);
                          // The managed route. LLMHelper.getCurrentModelDisplayName()
                          // returns the id verbatim for it, so the displayName branch
                          // below cannot name it and the chip fell through to `return m`
                          // and rendered a lowercase "natively" — the one label a trial
                          // user sees for the whole trial. 'Natively API' is what the
                          // model picker and every settings row already call it.
                          if (m === 'natively') return 'Natively API';
                          // For everything else, prefer the authoritative
                          // displayName from `getCurrentLlmConfig` (handles
                          // custom-provider UUIDs and any future model aliases
                          // without each consumer needing its own resolver).
                          // Falls back to the raw identifier if the IPC has
                          // not yet resolved.
                          if (currentModelDisplayName && currentModelDisplayName !== m) {
                            return currentModelDisplayName;
                          }
                          if (m === 'gemini-3.8-flash') return 'Gemini 3.8 Flash';
                          // Legacy ids, still valid and still selectable from
                          // persisted state — name them instead of showing the slug.
                          if (m === 'gemini-3.7-flash') return 'Gemini 3.7 Flash';
                          if (m === 'gemini-3.6-flash') return 'Gemini 3.6 Flash';
                          if (m === 'gemini-3.1-flash-lite') return 'Gemini 3.1 Flash Lite';
                          if (m === 'gemini-3.1-pro-preview') return 'Gemini 3.1 Pro';
                          if (m === 'qwen/qwen3.8-27b') return 'Groq Qwen 3.8';
                          if (m === 'qwen/qwen3.6-27b') return 'Groq Qwen 3.6';
                          if (m === 'openai/gpt-oss-120b') return 'Groq GPT-OSS 120B';
                          if (m === 'openai/gpt-oss-20b') return 'Groq GPT-OSS 20B';
                          if (m === 'gpt-5.4') return 'GPT 5.4';
                          if (m === 'claude-sonnet-4-6') return 'Sonnet 4.6';
                          // Retired 2026-09-10; DeepSeek serves it as deepseek-flash (V4.1).
                          if (m === 'deepseek-v4-flash') return 'DeepSeek V4.1 Flash';
                          return m;
                        })())}
                      </ModelSelectorLabel>
                      {isLavenderTheme ? (
                        <svg className="shrink-0" width="8" height="8" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M3 4l2 2 2-2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/></svg>
                      ) : (
                        <ChevronDown size={12} className="shrink-0 transition-transform" />
                      )}
                      </span>
                    </button>

                    <div className="relative">
                      <button
                        data-settings-toggle="true"
                        onClick={(e) => {
                          if (isSettingsOpen) {
                            // If open, just close it (toggle will handle logic but we can be explicit or just toggle)
                            // Actually toggle-settings-window handles hiding if visible, so logic is same.
                            window.electronAPI.toggleSettingsWindow();
                            return;
                          }

                          if (!contentRef.current) return;

                          const contentRect = contentRef.current.getBoundingClientRect();
                          const buttonRect = e.currentTarget.getBoundingClientRect();
                          const POPUP_WIDTH = 270; // Matches SettingsWindowHelper actual width
                          const GAP = 8; // Same gap as between TopPill and main body (gap-2 = 8px)

                          // X: Left-aligned relative to the Settings Button
                          const x = window.screenX + buttonRect.left;

                          // Y: Below the main content + gap
                          const y = window.screenY + contentRect.bottom + GAP;

                          window.electronAPI.toggleSettingsWindow({ x, y });
                        }}
                        data-state={isSettingsOpen ? 'open' : undefined}
                        className="w-7 h-7 rounded-[9px] flex items-center justify-center interaction-base interaction-press overlay-bare-icon"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* No Notes button in any style (the owner, 2026-10-30): the
                        notepad is reached from Settings › Overlay, so the row keeps
                        settings and click-through only. */}
                    {/* Mouse Passthrough Toggle. Opens into a pill with the
                        exit hotkey when turned on — once click-through is on
                        this button can no longer be clicked, so the hotkey is
                        the only way back (ClickThroughToggle). */}
                    <div className="relative">
                      <ClickThroughToggle
                        on={isMousePassthrough}
                        onToggle={() => requestMousePassthrough(!isMousePassthrough)}
                        keys={shortcuts.toggleMousePassthrough || [getModifierSymbol('cmd'), 'Shift', 'B']}
                        exitLabel={t('to exit')}
                        ariaLabel={t('Toggle Mouse Passthrough')}
                      />
                    </div>
                  </div>

                  {isLavenderTheme ? (
                    // The hero's send bead (its SEND_STYLE and arrow glyph).
                    <HeroGlassButton
                      variant="lavender"
                      onClick={handleManualSubmit}
                      disabled={!inputValue.trim()}
                      className="hlg-sm hero-send interaction-base interaction-press"
                      aria-label={t('Send')}
                    >
                      <svg width="10" height="10" viewBox="0 0 11 11" fill="none" aria-hidden="true"><path d="M2.5 5.5H8.5M6 3l2.5 2.5L6 8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/></svg>
                    </HeroGlassButton>
                  ) : (
                    <button
                      onClick={handleManualSubmit}
                      disabled={!inputValue.trim()}
                      className={`
                                      w-7 h-7 rounded-full flex items-center justify-center
                                      interaction-base interaction-press
                                      ${
                                        inputValue.trim()
                                          ? 'bg-[#007AFF] text-white shadow-lg shadow-blue-500/20 hover:bg-[#0071E3]'
                                          : 'overlay-icon-surface overlay-text-muted cursor-not-allowed'
                                      }
                                  `}
                      style={inputValue.trim() ? undefined : appearance.iconStyle}
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Resize handles. EAST-side only — see handleResizePointerDown
                  for why a west-side handle cannot be made artifact-free.
                  Double-click any of them to return to automatic sizing.
                  No `title` on any of them: Chromium draws a title as a native
                  OS tooltip window (macOS and Windows alike) that sits outside
                  this window's content protection, so it shows up in a screen
                  share. */}
              <div
                data-resize-handle="e"
                className="resize-handle resize-handle-e absolute top-4 bottom-4 right-0 z-50 w-4 no-drag touch-none"
                onPointerDown={(e) => handleResizePointerDown('e', e)}
                onDoubleClick={handleResizeReset}
                // The strip covers the right 16px of the message list and is a
                // SIBLING of the scroll container, so a wheel over it would
                // otherwise do nothing at all. Forward it by hand.
                onWheel={(e) => {
                  // Detach before scrolling: the forwarded scrollBy is not a
                  // wheel event on the container, so its listener never sees it.
                  handleWheelIntent(e.deltaY, e.deltaX);
                  scrollContainerRef.current?.scrollBy({ top: e.deltaY });
                }}
              />
              <div
                data-resize-handle="s"
                className="resize-handle resize-handle-s absolute bottom-0 left-8 right-8 z-50 h-4 no-drag touch-none"
                onPointerDown={(e) => handleResizePointerDown('s', e)}
                onDoubleClick={handleResizeReset}
              />
            </motion.div>
            {/* SE corner handle — OUTSIDE the card, which is overflow-hidden with a
                24px radius: inside it the rounded corner clipped hit-testing, so
                the outermost ~7px of the corner (exactly where a corner drag is
                aimed) was dead, and the send button sits 12px from both edges.
                Sitting above the card's stacking context it would cover that
                button, so it is clipped to an L of 12px strips along the two
                edges — the card's padding, which nothing else uses. */}
            <div
              data-resize-handle="se"
              className="resize-handle resize-handle-se absolute bottom-0 right-0 z-50 h-9 w-9 no-drag touch-none"
              style={{
                clipPath:
                  'polygon(100% 0, 100% 100%, 0 100%, 0 calc(100% - 12px), calc(100% - 12px) calc(100% - 12px), calc(100% - 12px) 0)',
              }}
              onPointerDown={(e) => handleResizePointerDown('se', e)}
              onDoubleClick={handleResizeReset}
            />
          </motion.div>
      {/* end always-mounted shell */}
    </div>
    </>
  );
};

export default NativelyInterface;
