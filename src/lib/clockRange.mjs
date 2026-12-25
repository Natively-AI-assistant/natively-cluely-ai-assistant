// Clock times as the launcher writes them: "2:25 pm", "2:00 – 3:00 pm". One place for the calendar card, Settings and
// the calendar link of a meeting: past midnight Intl writes both dates in full ("12/25/2026, 11:30 pm – 12/26/2026,
// 12:30 am"), which did not fit any of the three (2026-12-26).
const clockFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

/** @param {Date} date */
export const clockTime = (date) => clockFormat.format(date).toLowerCase();

/** @param {Date} start @param {Date | null} end */
export const clockRange = (start, end) => {
  if (!end || !(end > start)) return clockTime(start);
  if (start.toDateString() !== end.toDateString()) return `${clockTime(start)} – ${clockTime(end)}`;
  return clockFormat.formatRange(start, end).toLowerCase();
};
