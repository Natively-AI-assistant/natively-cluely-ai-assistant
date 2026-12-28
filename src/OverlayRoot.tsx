/**
 * Renderer root for the meeting overlay (2026-12-29).
 *
 * It mounted `App`, which is the launcher: Settings, the managers, the meeting page and the
 * notes window with it, 87 MB for a page that needs 47, held from the start of the app until
 * it quits, because the overlay is made a second after the launcher and kept. App's hooks ran
 * here as well: a second card scheduler that nobody saw wrote its state over the launcher's in
 * the storage both share, and every licence, key and trial read was made twice.
 *
 * What the overlay uses of all that is here, and nothing else.
 */
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ErrorBoundary from './components/ErrorBoundary';
import HindsightStatusBanner from './components/HindsightStatusBanner';
import { ToastProvider, ToastViewport } from './components/ui/toast';
import { useAnalyticsSession } from './hooks/useAnalyticsSession';
import { useInterfaceTheme } from './hooks/useInterfaceTheme';
import { useOverlayOpacity } from './hooks/useOverlayOpacity';
import { analytics } from './lib/analytics/analytics.service';
import { useDiagramRenderHost } from './lib/diagram/diagramRuntime';
import { markJustLoaded } from './lib/justLoaded';

// Asked for while this module is still evaluating, so the interface is not held back to the first render.
const loadNativelyInterface = () => import('./components/NativelyInterface');
const NativelyInterface = React.lazy(loadNativelyInterface);
markJustLoaded(document.documentElement, window.electronAPI?.onSessionReset);
void loadNativelyInterface().catch(() => { /* surfaced by the lazy boundary on render */ });

const queryClient = new QueryClient();

// The pill's Stop is ended in main (it used to round-trip through this renderer, so a busy or
// reloading overlay delayed or dropped it); main then tells this window the meeting ended.
const handleMeetingEnded = () => {
  console.log('[OverlayRoot] meeting ended from the pill');
  analytics.trackMeetingEnded();
};

const OverlayRoot: React.FC = () => {
  // The main process has no DOM and asks this window or the launcher to draw a diagram for the Phone Mirror.
  useDiagramRenderHost();
  useAnalyticsSession('overlay');
  const opacity = useOverlayOpacity();
  const theme = useInterfaceTheme();

  return (
    <ErrorBoundary context="Overlay">
      <div className="w-full h-full relative overflow-hidden bg-transparent">
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <div
              style={{
                ['--overlay-opacity' as '--overlay-opacity']: String(opacity),
                transition: 'background-color 75ms ease, border-color 75ms ease, box-shadow 75ms ease',
              } as React.CSSProperties}
            >
              <HindsightStatusBanner />
              {/* fallback={null}: the window is transparent, so anything painted while the chunk loads would flash. */}
              <React.Suspense fallback={null}>
                <NativelyInterface onMeetingEnded={handleMeetingEnded} overlayOpacity={opacity} interfaceTheme={theme} />
              </React.Suspense>
            </div>
            <ToastViewport />
          </ToastProvider>
        </QueryClientProvider>
      </div>
    </ErrorBoundary>
  );
};

export default OverlayRoot;
