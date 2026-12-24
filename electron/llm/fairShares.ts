/**
 * Max-min ("water filling") share of `budget` across `wants`: visiting the
 * smallest want first, each claimant takes at most an equal share of what is
 * left, so whatever a small claimant does not need flows to the larger ones. A
 * small claimant can never be starved by a large one, and nothing is wasted.
 */
export function maxMinShares(wants: readonly number[], budget: number): number[] {
  const shares = new Array<number>(wants.length).fill(0);
  let remaining = Math.max(0, budget);
  let unallocated = wants.length;
  const smallestFirst = wants.map((_, index) => index).sort((a, b) => wants[a] - wants[b]);
  for (const index of smallestFirst) {
    const share = Math.floor(remaining / unallocated);
    const taken = Math.min(Math.max(0, wants[index]), share);
    shares[index] = taken;
    remaining -= taken;
    unallocated -= 1;
  }
  return shares;
}
