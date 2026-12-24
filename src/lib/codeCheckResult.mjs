/**
 * Where the result of a finished code check goes ("Verify coding answers").
 *
 * It arrives seconds after its answer, when other questions and answers may
 * already stand under it. Until 2026-12-24 it went to the last card: the tests
 * of one answer put "verified" on the next one, and a correction took the next
 * one's place. It goes to its own card now, and nowhere when that card is gone
 * (a reset took it away).
 *
 * A correction replaces the card's text, so it waits until the card has
 * finished writing itself out: the end of the writing would put the old text
 * back over it.
 *
 * @template {{ id: string; role: string; isStreaming?: boolean }} M
 * @param {M[]} messages
 * @param {{ rowId: string; change: Partial<M> }[]} checks
 * @returns {{ due: { rowId: string; change: Partial<M> }[]; waiting: { rowId: string; change: Partial<M> }[] }}
 */
export function splitCodeChecks(messages, checks) {
  const due = [], waiting = [];
  for (const check of checks) {
    const row = messages.find((m) => m.id === check.rowId);
    if (!row || row.role !== 'system') continue;
    (row.isStreaming && 'text' in check.change ? waiting : due).push(check);
  }
  return { due, waiting };
}

/**
 * The messages with each result on its card.
 *
 * @template {{ id: string }} M
 * @param {M[]} messages
 * @param {{ rowId: string; change: Partial<M> }[]} due
 * @returns {M[]}
 */
export function withCodeChecks(messages, due) {
  const changes = new Map(due.map((c) => [c.rowId, c.change]));
  return messages.some((m) => changes.has(m.id))
    ? messages.map((m) => (changes.has(m.id) ? { ...m, ...changes.get(m.id) } : m))
    : messages;
}
