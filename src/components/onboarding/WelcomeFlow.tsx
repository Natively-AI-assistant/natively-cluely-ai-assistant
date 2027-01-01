// src/components/onboarding/WelcomeFlow.tsx
//
// The first-launch welcome and shortcut tour as ONE surface: a frame, a left
// column that swaps between the welcome and the tour, and a single MeetingDemo
// on the right that never remounts. Before this, WelcomeScreen and ShortcutTour
// each rendered their own frame and plate, so Get started faded the whole
// window out, slid a new plate in for 700ms and restarted the call video.
//
// Emil: spatial consistency — the thing that does not change (the plate, the
// call) should not move; only what changes should. transitions.dev #08 for the
// left column, #04 / #22 inside MeetingDemo.

import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'framer-motion';
import { useT } from '../../i18n';
import { WELCOME_IN_MS, useWelcomeTheme, WelcomeFrame, MeetingDemo, Keycaps, useCascade, ScaledColumn } from './welcomeShared';
import { WelcomeLeft } from './WelcomeScreen';
import { TourLeft, useShortcutTour } from './ShortcutTour';
import { fillText } from './i18nText';
import { UNSEEN } from './cardUnseen';
import { whenDrawn } from '../../lib/whenDrawn';

interface Props {
  /** Called when the tour ends (finished or skipped). */
  onDone: () => void;
  /** Drawn at rest under the splash before it is shown (App.tsx): counts as no showing. */
  drawOnly?: boolean;
}

type Step = 'welcome' | 'tour';
type Tour = ReturnType<typeof useShortcutTour>;

const Steps: React.FC<{ step: Step; tour: Tour; onGetStarted: () => void; onDone: () => void }> = ({ step, tour, onGetStarted, onDone }) => {
  const { stage } = useCascade();
  return (
    <AnimatePresence mode="popLayout" custom={1}>
      <motion.div
        key={step}
        custom={1}
        variants={stage}
        // Here, not on AnimatePresence: there it also stops everything inside, and
        // the welcome has an entrance of its own (useRise).
        initial={step === 'welcome' ? false : 'enter'}
        animate="center"
        exit="exit"
        className="h-full w-full flex"
      >
        {step === 'welcome'
          ? <WelcomeLeft onGetStarted={onGetStarted} />
          : <TourLeft tour={tour} onDone={onDone} />}
      </motion.div>
    </AnimatePresence>
  );
};

const nothing = () => {};
/** The welcome has come in and stands. */
const UNSEEN_CHANGE_AT_MS = WELCOME_IN_MS + 300;
/** The change with everything that comes in one after another in it (useCascade). */
const CHANGE_MS = 800;
/** Two frames missed: something was still being built. */
const STOOD_MS = 45;
const MOST_PLAYS = 3;

const ChangeOnce: React.FC<{ tour: Tour; onPlayed: (stood: boolean) => void }> = ({ tour, onPlayed }) => {
  const [step, setStep] = useState<Step>('welcome');
  useEffect(() => {
    if (step === 'welcome') return whenDrawn(() => setStep('tour'));
    let raf = 0, last = 0, stood = false;
    const until = performance.now() + CHANGE_MS;
    const frame = (now: number) => {
      stood ||= last > 0 && now - last > STOOD_MS;
      last = now;
      if (now < until) raf = requestAnimationFrame(frame); else onPlayed(stood);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  return (
    <MotionConfig skipAnimations={step === 'welcome'}>
      <Steps step={step} tour={tour} onGetStarted={nothing} onDone={nothing} />
    </MotionConfig>
  );
};

/**
 * The change to the tour, played too faint to be seen while the welcome is read. The first
 * time on a computer the graphics process builds what its blurs are drawn with, a program
 * for each size and direction: 350 ms in which nothing moved, right after Get started. It
 * is played again as long as that held it up, because the sizes that fell in there are missing.
 */
const StepChangeUnseen: React.FC<{ tour: Tour }> = ({ tour }) => {
  const reduced = useReducedMotion() ?? false; // no blur then, a plain fade
  const [play, setPlay] = useState(0);
  useEffect(() => {
    if (reduced) return;
    const t = setTimeout(() => setPlay(1), UNSEEN_CHANGE_AT_MS);
    return () => clearTimeout(t);
  }, [reduced]);
  if (play < 1 || play > MOST_PLAYS) return null;
  return (
    <div className="absolute inset-0" aria-hidden="true" inert style={{ opacity: UNSEEN, willChange: 'opacity' }}>
      <ChangeOnce key={play} tour={tour} onPlayed={(stood) => setPlay(stood ? play + 1 : MOST_PLAYS + 1)} />
    </div>
  );
};

export const WelcomeFlow: React.FC<Props> = ({ onDone, drawOnly = false }) => {
  const t = useWelcomeTheme();
  const tr = useT();
  const [step, setStep] = useState<Step>('welcome');
  const tour = useShortcutTour(step === 'tour');

  // Funnel: where a new user is in getting started. The stage's name and what
  // happened to it, nothing else; nothing is sent while Usage statistics is off.
  const stageEvent = (name: 'welcome' | 'tour', action: 'shown' | 'completed') => {
    window.electronAPI?.funnelTrack?.('onboarding_stage', { stage: name, action })?.catch?.(() => {});
  };
  useEffect(() => {
    if (!drawOnly) stageEvent('welcome', 'shown');
    // Once per showing of the flow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const startTour = () => {
    stageEvent('welcome', 'completed');
    stageEvent('tour', 'shown');
    setStep('tour');
  };
  const finishTour = () => {
    stageEvent('tour', 'completed');
    onDone();
  };

  return (
    <WelcomeFrame t={t}>
      <ScaledColumn>
        {/* The welcome only ever moves forward, into the tour. popLayout, not
            wait: the welcome leaves (150ms) while the tour comes in behind it
            (from 80ms), so the column is never empty. The tour's regions then
            arrive one after another (useCascade), travelling forward. */}
        <Steps step={step} tour={tour} onGetStarted={startTour} onDone={finishTour} />
        {step === 'welcome' && !drawOnly && <StepChangeUnseen tour={tour} />}
      </ScaledColumn>

      <MeetingDemo
        t={t}
        live={{ hidden: tour.hidden, answerKey: tour.answerKey, shotKey: tour.shotKey, placeholderKeys: tour.placeholderKeys }}
        hiddenHint={<span className="inline-flex items-center gap-2 whitespace-nowrap">{fillText(tr('Overlay hidden. Press {keys} to bring it back.'), { keys: <Keycaps t={t} keys={tour.toggleKeys} /> })}</span>}
        badge={tour.badge ? <Keycaps t={t} keys={tour.badge} onDark /> : undefined}
      />
    </WelcomeFrame>
  );
};
