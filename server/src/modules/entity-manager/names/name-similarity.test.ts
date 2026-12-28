import { findSimilarPairs, trigrams } from './name-similarity';

function alikeness(a: string, b: string): number {
  const left = trigrams(a);
  const right = trigrams(b);
  const shared = [...left].filter((run) => right.has(run)).length;
  return shared / (left.size + right.size - shared);
}

function compareAll(texts: string[], threshold: number): string[] {
  const pairs: string[] = [];
  for (let second = 0; second < texts.length; second++) {
    for (let first = 0; first < second; first++) {
      if (alikeness(texts[first]!, texts[second]!) >= threshold) pairs.push(`${first}:${second}`);
    }
  }
  return pairs.sort();
}

const FIRST = ['Katherine', 'Catherine', 'Kathryn', 'Stephen', 'Steven', 'Stefan', 'Brandon', 'Ursula'];
const LAST = ['Blackwood', 'Blackwoods', 'King', 'Kingsley', 'Sanderson', 'Sandersen', 'Le Guin', 'Guin'];
const PEOPLE = FIRST.flatMap((first) => LAST.map((last) => `${first} ${last}`));

describe('trigrams', () => {
  it('pads every word with two spaces before and one after, as pg_trgm does', () => {
    expect([...trigrams('Cat!')]).toEqual(['  c', ' ca', 'cat', 'at ']);
  });

  it('has nothing for a text without letters or digits', () => {
    expect(trigrams(' -- ').size).toBe(0);
  });
});

describe('findSimilarPairs', () => {
  it.each([0.5, 0.72, 0.8])('finds exactly the pairs a full comparison finds at %s', async (threshold) => {
    const found = await findSimilarPairs(PEOPLE, threshold);

    expect(found.map(([a, b]) => `${a}:${b}`).sort()).toEqual(compareAll(PEOPLE, threshold));
    expect(found.length).toBeGreaterThan(0);
  });

  it('reports each pair once, the earlier position first, with how alike they are', async () => {
    await expect(findSimilarPairs(['Epic Fantasy', 'Poetry', 'epic fantasy'], 0.72)).resolves.toEqual([[0, 2, 1]]);
  });

  it('pairs nothing with a text that has no letters', async () => {
    await expect(findSimilarPairs(['--', '--'], 0.1)).resolves.toEqual([]);
  });

  it('lets other requests run in between on a long list', async () => {
    let ran = false;
    setImmediate(() => {
      ran = true;
    });

    await findSimilarPairs(
      Array.from({ length: 1200 }, (_, index) => `name${index}`),
      0.99,
    );

    expect(ran).toBe(true);
  });
});
