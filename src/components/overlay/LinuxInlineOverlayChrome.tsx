import { motion } from 'framer-motion';
import type { MotionValue } from 'framer-motion';
import TopPill from '../ui/TopPill';
import ResizeToggle from '../ui/ResizeToggle';
import type { OverlayAppearance } from '../../lib/overlayAppearance';
import { guideOn, useGuide, useGuideLit, useGuideStopLock } from '../guide/useGuide';

// Linux native Wayland only. Wayland clients cannot position their own
// windows, so the separate pill and resize-toggle windows used on macOS,
// Windows and Linux/X11 (OverlayAuxWindows.tsx) land wherever the compositor
// puts them. There the overlay draws both itself, in a row above the card, so
// the group always moves as one window. Same components, same actions: Stop is
// still ended in main (overlay-ui-action), expand/width call the overlay's own
// handlers directly. Rendered only when main says so (isOverlayAuxInline).

interface LinuxInlineOverlayChromeProps {
  /** Live panel width; the row matches the card so the toggle sits over its right edge. */
  shellWidth: MotionValue<number>;
  expanded: boolean;
  shellWide: boolean;
  hasContent: boolean;
  appearance: OverlayAppearance;
  interfaceTheme?: string;
  onToggleExpand: () => void;
  onToggleWidth: () => void;
}

export default function LinuxInlineOverlayChrome({
  shellWidth,
  expanded,
  shellWide,
  hasContent,
  appearance,
  interfaceTheme,
  onToggleExpand,
  onToggleWidth,
}: LinuxInlineOverlayChromeProps) {
  const guide = useGuide();
  const stopLock = useGuideStopLock();
  useGuideLit(guideOn(guide.state, 'stop') && !guide.justDone ? '[data-guide="overlay-stop"]' : null);
  const theme = interfaceTheme && interfaceTheme !== 'default' ? interfaceTheme : undefined;

  return (
    <motion.div
      data-linux-inline-chrome=""
      className="relative flex items-center justify-center max-w-full"
      style={{ width: shellWidth }}
    >
      <TopPill
        expanded={expanded}
        onToggle={onToggleExpand}
        onQuit={() => {
          window.electronAPI?.sendOverlayUiAction?.({ type: 'end-meeting' }).catch(() => {});
        }}
        appearance={appearance}
        onLogoClick={() => window.electronAPI?.setWindowMode?.('launcher')}
        interfaceTheme={interfaceTheme}
        stopLockSeconds={stopLock.seconds}
        stopLockLabel={stopLock.label}
      />
      {hasContent && (
        // ResizeToggle is position:fixed; the transform makes this 28px box its
        // containing block, so offsets 0/0 pin it here instead of to the window.
        <div
          className="absolute right-0 top-1/2 h-[28px] w-[28px] no-drag"
          style={{ transform: 'translateY(-50%)' }}
        >
          <ResizeToggle
            expanded={shellWide}
            onToggle={onToggleWidth}
            appearance={appearance}
            interfaceTheme={theme}
            topOffset={0}
            rightOffset={0}
          />
        </div>
      )}
    </motion.div>
  );
}
