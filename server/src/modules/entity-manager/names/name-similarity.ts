/**
 * How alike two names are written, counted the way `pg_trgm` counts it: every word, padded with two
 * spaces before and one after, is cut into runs of three characters, and two names are as alike as
 * the share of runs they have in common.
 *
 * Comparing every name with every other would take minutes for a large library. Two names that are
 * alike enough must share one of their rarest runs, so only names that do are compared.
 */
export function trigrams(text: string): Set<string> {
  const result = new Set<string>();
  for (const word of text
    .normalize('NFC')
    .toLowerCase()
    .match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []) {
    const padded = `  ${word} `;
    for (let index = 0; index + 3 <= padded.length; index++) result.add(padded.slice(index, index + 3));
  }
  return result;
}

const PAUSE_EVERY = 500;
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Pairs of positions in `texts`, the smaller first, with how alike they are. Lets other requests in between. */
export async function findSimilarPairs(texts: readonly string[], threshold: number): Promise<[number, number, number][]> {
  const frequency = new Map<string, number>();
  const sets = texts.map(trigrams);
  for (const set of sets) for (const run of set) frequency.set(run, (frequency.get(run) ?? 0) + 1);

  const holders = new Map<string, number[]>();
  const pairs: [number, number, number][] = [];
  for (let index = 0; index < sets.length; index++) {
    if (index > 0 && index % PAUSE_EVERY === 0) await pause();
    const own = sets[index]!;
    if (own.size === 0) continue;
    const rarestFirst = [...own].sort((a, b) => frequency.get(a)! - frequency.get(b)! || (a < b ? -1 : 1));
    const needed = rarestFirst.length - Math.ceil(threshold * rarestFirst.length) + 1;
    const compared = new Set<number>();
    for (const run of rarestFirst.slice(0, needed)) {
      const list = holders.get(run);
      if (!list) {
        holders.set(run, [index]);
        continue;
      }
      for (const other of list) {
        if (compared.has(other)) continue;
        compared.add(other);
        const score = similarity(own, sets[other]!);
        if (score >= threshold) pairs.push([other, index, score]);
      }
      list.push(index);
    }
  }
  return pairs;
}

function similarity(a: Set<string>, b: Set<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const run of small) if (large.has(run)) shared++;
  return shared / (a.size + b.size - shared);
}
