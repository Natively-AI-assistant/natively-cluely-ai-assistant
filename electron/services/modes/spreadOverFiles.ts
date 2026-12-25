/**
 * The order in which found pieces take the places of a prompt, when they come from several files.
 *
 * The best piece of every file goes first, for at most half of the places, so that a large file cannot crowd
 * out a small one. The other places go in turn to the piece that ranks next and to the second piece of a file
 * (best files first): the first piece of a small file is often not the one that holds the fact.
 *
 * Every file used to get two places whatever it had. With eight files these were all sixteen, so "How do I
 * clean the filter of the Aqualine?" got two of the five parts of the section about it and fourteen pieces
 * about other machines (2026-12-25). And the first piece of one more file takes no turn: with more than twelve
 * files, "Which of the candidates have worked with Kubernetes?" got two pieces of some and none of others,
 * 72 of 96 candidates (2026-12-26).
 *
 * `ranked` is best first; what is returned holds the same items, each once.
 */
export function spreadOverFiles<T>(ranked: readonly T[], fileOf: (item: T) => string, places: number): T[] {
    const best: T[] = [];
    const seconds: Array<{ item: T; at: number }> = [];
    const seen = new Map<string, { count: number; at: number }>();
    const rest: T[] = [];
    ranked.forEach((item, at) => {
        const file = seen.get(fileOf(item)) ?? { count: 0, at };
        seen.set(fileOf(item), file);
        file.count += 1;
        if (file.count === 1 && best.length < Math.ceil(places / 2)) { best.push(item); return; }
        if (file.count === 2) seconds.push({ item, at: file.at });
        rest.push(item);
    });
    seconds.sort((a, b) => a.at - b.at);
    const out = new Set(best);
    const shown = new Set(best.map(fileOf));
    for (let i = 0, j = 0; i < rest.length;) {
        while (i < rest.length && out.has(rest[i])) i += 1;
        if (i < rest.length) {
            const file = fileOf(rest[i]);
            out.add(rest[i]);
            if (!shown.has(file)) { shown.add(file); continue; }
        }
        while (j < seconds.length && out.has(seconds[j].item)) j += 1;
        if (j < seconds.length) out.add(seconds[j].item);
    }
    return [...out];
}
