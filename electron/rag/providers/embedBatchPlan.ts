// electron/rag/providers/embedBatchPlan.ts
//
// How many texts of a batch the search model may read in one run.
//
// The model's working memory is texts x (longest text)^2: every text is padded
// to the longest, and each attention layer compares every token with every
// other. The batch limits (maxBatchSize, 16 for the built-in model) count texts
// only; they were measured on 512-token chunks, and rows of a wide table are
// several times that. Running out of memory inside ONNX Runtime ends the app.

/** The largest run the batch limits were measured with: 16 texts of 512 tokens. */
const MAX_RUN = 16 * 512 * 512;

/** The sizes of consecutive groups to run one after another; a text that is too long by itself runs alone. */
export function planEmbedGroups(tokenCounts: readonly number[], maxRun: number = MAX_RUN): number[] {
  const groups: number[] = [];
  let size = 0;
  let longest = 0;
  for (const tokens of tokenCounts) {
    const next = Math.max(longest, tokens);
    if (size > 0 && (size + 1) * next * next > maxRun) {
      groups.push(size);
      size = 0;
      longest = 0;
    }
    size += 1;
    longest = Math.max(longest, tokens);
  }
  if (size > 0) groups.push(size);
  return groups;
}
