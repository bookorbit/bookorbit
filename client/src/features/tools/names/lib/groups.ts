import { NAMES_MAX_GROUP_SIZE, compareForKeeping, type EntityType, type LookAlikePair, type NameId, type SimilarName } from '@bookorbit/types'

export interface MergeName {
  id: NameId
  name: string
  bookCount: number
}

/** The name to keep comes first, the way the server orders the names of a group. */
export function inKeepingOrder<T extends MergeName>(names: readonly T[], kind: EntityType): T[] {
  return [...names].sort((a, b) => compareForKeeping(a, b, kind))
}

export const pairKey = (pair: LookAlikePair): string => JSON.stringify([pair.name.id, pair.other.id])

/** Ticked pairs that share a name are one merge: A with B and B with C makes A, B and C one name. */
export function clusterPairs(pairs: readonly LookAlikePair[], kind: EntityType): MergeName[][] {
  const clusters: Map<NameId, MergeName>[] = []
  for (const { name, other } of pairs) {
    const touching = clusters.filter((cluster) => cluster.has(name.id) || cluster.has(other.id))
    const joined = new Map<NameId, MergeName>([
      [name.id, name],
      [other.id, other],
    ])
    for (const cluster of touching) {
      for (const [id, entry] of cluster) joined.set(id, entry)
      clusters.splice(clusters.indexOf(cluster), 1)
    }
    clusters.push(joined)
  }
  return clusters.map((cluster) => inKeepingOrder([...cluster.values()], kind))
}

/** Every pair among the names of a group, for keeping all of them apart. */
export function pairsOf(names: readonly MergeName[]): { a: NameId; b: NameId }[] {
  return names.flatMap((first, index) => names.slice(index + 1).map((second) => ({ a: first.id, b: second.id })))
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))
}

export const canMergeCount = (count: number): boolean => count > 1 && count <= NAMES_MAX_GROUP_SIZE

export const toMergeName = ({ id, name, bookCount }: MergeName | SimilarName): MergeName => ({ id, name, bookCount })
