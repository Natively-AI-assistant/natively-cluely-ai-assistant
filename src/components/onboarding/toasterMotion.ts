// src/components/onboarding/toasterMotion.ts
//
// The launcher toasters' entrance, in one place (moved unchanged from the
// browser-extension and demo-video cards on 2026-12-22; the server notice card
// uses it too). The genie pours a card out whole, so with motion on the column
// has no entrance of its own (initial={false}): a stagger on top would bring
// the content in twice. With reduced motion there is no genie, and the column
// arrives tier by tier as a plain fade, no movement:
//
//   <motion.div variants={TOASTER_STAGGER} initial={reduced ? 'hidden' : false} animate="show">
//     <motion.div variants={reduced ? TOASTER_ITEM_REDUCED : TOASTER_ITEM}>…
//
// No platform input.

// One curve for every eased property on the cards: movement lands early, then drifts.
export const TOASTER_EASE_FM = [0.23, 1, 0.32, 1] as const;

export const TOASTER_STAGGER = { hidden: {}, show: { transition: { staggerChildren: 0.04, delayChildren: 0.3 } } };
export const TOASTER_ITEM = {
  hidden: { opacity: 0, y: 12, filter: 'blur(3px)' },
  show:   { opacity: 1, y: 0,  filter: 'blur(0px)', transition: { duration: 0.5, ease: TOASTER_EASE_FM as any } },
};
export const TOASTER_ITEM_REDUCED = {
  hidden: { opacity: 0 },
  show:   { opacity: 1, transition: { duration: 0.3 } },
};
