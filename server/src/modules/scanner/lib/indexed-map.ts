type Deriver<V> = (value: V) => unknown;

/**
 * A Map that also finds its entries by values derived from them, such as a file's id or content
 * hash, without walking every entry. `first` answers exactly what a walk in the Map's own order
 * would find first, so it can replace such a walk without changing which entry wins a tie.
 *
 * Derived values are read when an entry is set. Replace an entry to change them; mutating one of
 * those fields in place leaves the index pointing at the old value.
 */
export class IndexedMap<K extends string | number | bigint, V, I extends string> extends Map<K, V> {
  private readonly derivers: ReadonlyArray<readonly [I, Deriver<V>]>;
  /** Per derived value, the one key that has it, or every key when several share it. */
  private readonly indexes = new Map<I, Map<unknown, K | K[]>>();
  /** Insertion order of each key, as the Map itself orders them: a replaced key keeps its place. */
  private readonly positions = new Map<K, number>();
  private nextPosition = 0;

  constructor(derivers: Record<I, Deriver<V>>, entries: Iterable<readonly [K, V]> = []) {
    super();
    this.derivers = Object.entries(derivers) as Array<[I, Deriver<V>]>;
    for (const [name] of this.derivers) this.indexes.set(name, new Map());
    for (const [key, value] of entries) this.set(key, value);
  }

  override set(key: K, value: V): this {
    if (super.has(key)) this.unindex(key, super.get(key) as V);
    else this.positions.set(key, this.nextPosition++);
    super.set(key, value);
    for (const [name, derive] of this.derivers) {
      const derived = derive(value);
      if (derived === null || derived === undefined) continue;
      const index = this.indexes.get(name)!;
      const held = index.get(derived);
      if (held === undefined) index.set(derived, key);
      else if (Array.isArray(held)) held.push(key);
      else index.set(derived, [held, key]);
    }
    return this;
  }

  override delete(key: K): boolean {
    if (!super.has(key)) return false;
    this.unindex(key, super.get(key) as V);
    this.positions.delete(key);
    return super.delete(key);
  }

  override clear(): void {
    super.clear();
    for (const index of this.indexes.values()) index.clear();
    this.positions.clear();
  }

  /** The earliest entry, in this Map's order, whose `index` value equals `derived` and that `accept` takes. */
  first(index: I, derived: unknown, accept: (key: K, value: V) => boolean = () => true): [K, V] | undefined {
    const held = this.indexes.get(index)?.get(derived);
    if (held === undefined) return undefined;
    const keys = Array.isArray(held) ? held : [held];
    let found: [K, V] | undefined;
    let foundAt = Infinity;
    for (const key of keys) {
      const at = this.positions.get(key)!;
      if (at >= foundAt) continue;
      const value = super.get(key) as V;
      if (accept(key, value)) {
        found = [key, value];
        foundAt = at;
      }
    }
    return found;
  }

  private unindex(key: K, value: V): void {
    for (const [name, derive] of this.derivers) {
      const derived = derive(value);
      if (derived === null || derived === undefined) continue;
      const index = this.indexes.get(name)!;
      const held = index.get(derived);
      if (held === key) {
        index.delete(derived);
      } else if (Array.isArray(held)) {
        const at = held.indexOf(key);
        if (at !== -1) held.splice(at, 1);
        if (held.length === 1) index.set(derived, held[0]);
      }
    }
  }
}
