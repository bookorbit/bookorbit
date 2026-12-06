import { IndexedMap } from './indexed-map';

interface Entry {
  id: number;
  hash: string | null;
}

function byIdAndHash(entries: Array<[string, Entry]> = []) {
  return new IndexedMap<string, Entry, 'id' | 'hash'>({ id: (entry) => entry.id, hash: (entry) => entry.hash }, entries);
}

/** What the scanner did before the index: walk every entry in Map order and keep the first match. */
function walkFirst(map: Map<string, Entry>, field: 'id' | 'hash', value: unknown, accept: (key: string) => boolean = () => true) {
  for (const [key, entry] of map) {
    if (entry[field] === value && accept(key)) return [key, entry] as const;
  }
  return undefined;
}

describe('IndexedMap', () => {
  it('finds an entry by a derived value', () => {
    const map = byIdAndHash([
      ['/a', { id: 1, hash: 'h1' }],
      ['/b', { id: 2, hash: 'h2' }],
    ]);

    expect(map.first('id', 2)).toEqual(['/b', { id: 2, hash: 'h2' }]);
    expect(map.first('hash', 'h1')).toEqual(['/a', { id: 1, hash: 'h1' }]);
    expect(map.first('id', 3)).toBeUndefined();
  });

  it('answers the earliest of several matches in Map order, skipping ones the caller refuses', () => {
    const map = byIdAndHash([
      ['/a', { id: 1, hash: 'same' }],
      ['/b', { id: 2, hash: 'same' }],
      ['/c', { id: 3, hash: 'same' }],
    ]);

    expect(map.first('hash', 'same')?.[0]).toBe('/a');
    expect(map.first('hash', 'same', (key) => key !== '/a')?.[0]).toBe('/b');
    expect(map.first('hash', 'same', () => false)).toBeUndefined();
  });

  it('keeps a replaced key in its place, as a Map does, and indexes its new value', () => {
    const map = byIdAndHash([
      ['/a', { id: 1, hash: 'old' }],
      ['/b', { id: 2, hash: 'new' }],
    ]);

    map.set('/a', { id: 1, hash: 'new' });

    expect(map.first('hash', 'old')).toBeUndefined();
    expect(map.first('hash', 'new')?.[0]).toBe('/a');
    expect([...map.keys()]).toEqual(['/a', '/b']);
  });

  it('moves a key deleted and set again to the end, as a Map does', () => {
    const map = byIdAndHash([
      ['/a', { id: 1, hash: 'same' }],
      ['/b', { id: 2, hash: 'same' }],
    ]);

    map.delete('/a');
    map.set('/a', { id: 1, hash: 'same' });

    expect(map.first('hash', 'same')?.[0]).toBe('/b');
    expect([...map.keys()]).toEqual(['/b', '/a']);
  });

  it('forgets deleted and cleared entries', () => {
    const map = byIdAndHash([
      ['/a', { id: 1, hash: 'h1' }],
      ['/b', { id: 2, hash: 'h2' }],
    ]);

    expect(map.delete('/a')).toBe(true);
    expect(map.delete('/a')).toBe(false);
    expect(map.first('id', 1)).toBeUndefined();

    map.clear();
    expect(map.size).toBe(0);
    expect(map.first('id', 2)).toBeUndefined();
    map.set('/c', { id: 3, hash: 'h3' });
    expect(map.first('id', 3)?.[0]).toBe('/c');
  });

  it('does not index a value that derives null', () => {
    const map = byIdAndHash([['/a', { id: 1, hash: null }]]);

    expect(map.first('hash', null)).toBeUndefined();
    expect(map.first('id', 1)?.[0]).toBe('/a');
  });

  it('takes the last value for a repeated key at construction, like new Map()', () => {
    const entries: Array<[string, Entry]> = [
      ['/a', { id: 1, hash: 'first' }],
      ['/b', { id: 2, hash: 'x' }],
      ['/a', { id: 3, hash: 'second' }],
    ];
    const map = byIdAndHash(entries);
    const plain = new Map(entries);

    expect([...map.entries()]).toEqual([...plain.entries()]);
    expect(map.first('id', 1)).toBeUndefined();
    expect(map.first('id', 3)?.[0]).toBe('/a');
  });

  it('agrees with a walk of every entry across a long run of random changes', () => {
    let seed = 2349;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const map = byIdAndHash();
    const plain = new Map<string, Entry>();

    for (let step = 0; step < 20_000; step++) {
      const key = `/file-${random(60)}`;
      if (random(4) === 0) {
        expect(map.delete(key)).toBe(plain.delete(key));
      } else {
        const entry = { id: random(40), hash: random(5) === 0 ? null : `h${random(25)}` };
        map.set(key, entry);
        plain.set(key, entry);
      }

      const probeHash = `h${random(25)}`;
      const probeId = random(40);
      const excluded = `/file-${random(60)}`;
      expect(map.first('hash', probeHash, (k) => k !== excluded)).toEqual(walkFirst(plain, 'hash', probeHash, (k) => k !== excluded));
      expect(map.first('id', probeId)).toEqual(walkFirst(plain, 'id', probeId));
    }
    expect([...map.entries()]).toEqual([...plain.entries()]);
  });
});
