// src/components/overlay/proStandDownCopy.mjs
//
// The overlay banner for what going without Pro switched off (2026-12-02;
// main: electron/services/proStandDownNotice.ts). A Pro mode answers as General
// without Pro, and a trial's end deletes the résumé and job description added
// in it. Both used to happen without a word: the 3★ review of 2 Dec read it as
// "supplementary docs/resume are ignored".
//
// Three cases:
//   - a Pro pack's Pro paused because the AI, speech-to-text or both left
//     Natively API: the mode comes back when both are on it again, so the
//     banner points at that setting (AI Providers, or Audio for speech-to-text),
//     never at a plan the user already paid for;
//   - a Pro mode is off: answers use General; plans;
//   - only trial data went: what was deleted; plans.
// Every string is a whole t() key, the mode name filled in after.
//
// Pure. The same on macOS and Windows.

/** @param {string} s */
const same = (s) => s;

/**
 * @param {{ resume: boolean, jd: boolean }} removed
 * @param {(s: string) => string} t
 */
function removedSentence(removed, t) {
  if (removed.resume && removed.jd) return t('The résumé and job description from your trial were deleted when it ended.');
  if (removed.resume) return t('The résumé from your trial was deleted when it ended.');
  if (removed.jd) return t('The job description from your trial was deleted when it ended.');
  return '';
}

/**
 * @param {{ modeName: string | null, pack: 'ai' | 'stt' | 'both' | null, removedResume: boolean, removedJd: boolean } | null | undefined} notice
 * @param {(s: string) => string} [t]
 * @returns {{ title: string, message: string, action: string, tab: 'plans' | 'ai-providers' | 'audio' } | null}
 */
export function proStandDownCopy(notice, t = same) {
  if (!notice) return null;
  const removed = { resume: notice.removedResume === true, jd: notice.removedJd === true };
  const mode = typeof notice.modeName === 'string' ? notice.modeName.trim() : '';
  if (mode && notice.pack === 'stt') {
    return {
      title: t('{{mode}} is paused').replace('{{mode}}', mode),
      message: t("Your pack's Pro works while speech-to-text uses Natively API. Switch it back and this mode comes back on."),
      action: t('Audio'),
      tab: 'audio',
    };
  }
  if (mode && (notice.pack === 'ai' || notice.pack === 'both')) {
    return {
      title: t('{{mode}} is paused').replace('{{mode}}', mode),
      message: notice.pack === 'ai'
        ? t("Your pack's Pro works while the AI uses Natively API. Switch it back and this mode comes back on.")
        : t("Your pack's Pro works while the AI and speech-to-text both use Natively API. Switch them back and this mode comes back on."),
      action: t('AI Providers'),
      tab: 'ai-providers',
    };
  }
  if (mode) {
    const lead = t("Modes need Pro. Until then, answers use General and don't read this mode's files or your résumé.");
    const gone = removedSentence(removed, t);
    return {
      title: t('{{mode}} is off').replace('{{mode}}', mode),
      message: gone ? `${lead} ${gone}` : lead,
      action: t('See plans'),
      tab: 'plans',
    };
  }
  const gone = removedSentence(removed, t);
  if (!gone) return null;
  return {
    title: removed.resume && removed.jd
      ? t('Your résumé and job description were removed')
      : removed.resume ? t('Your résumé was removed') : t('Your job description was removed'),
    message: `${gone} ${removed.resume && removed.jd
      ? t('Answers no longer use them. With Pro you can add them again.')
      : t('Answers no longer use it. With Pro you can add it again.')}`,
    action: t('See plans'),
    tab: 'plans',
  };
}
