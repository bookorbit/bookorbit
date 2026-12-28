import { NAMES_MAX_SPLIT, isPersonKind, type EntityType, type NameRow } from '@bookorbit/types'

/** One of the names inside a name, as it is typed. */
export interface SplitPiece {
  key: number
  name: string
  /** Left out: no book gets it. */
  out: boolean
}

let lastKey = 0
export const toPiece = (name: string, out = false): SplitPiece => ({ key: ++lastKey, name, out })

const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

const isRepeat = (name: string, index: number, names: readonly string[]): boolean => names.findIndex((other) => sameText(other, name)) < index

/** "Fiction / General" says no more than "Fiction", and a genre called "General" says nothing at all. */
const saysNothing = (name: string, kind: EntityType): boolean => !isPersonKind(kind) && sameText(name, 'general')

export function suggestPieces(row: NameRow, kind: EntityType): SplitPiece[] {
  const names = (row.pieces ?? []).slice(0, NAMES_MAX_SPLIT)
  const onlyThat = names.every((name) => saysNothing(name, kind))
  return names.map((name, index) => toPiece(name, isRepeat(name, index, names) || (!onlyThat && saysNothing(name, kind))))
}

/** The names the books get, each once however it is written. */
export function keptNames(pieces: readonly SplitPiece[]): string[] {
  const names = pieces.filter((piece) => !piece.out && piece.name.trim()).map((piece) => piece.name.trim())
  return names.filter((name, index) => !isRepeat(name, index, names))
}

/** One name is enough only where the others were left out on purpose, or where the long name repeats it. */
export function canSplit(row: NameRow, pieces: readonly SplitPiece[]): boolean {
  const names = keptNames(pieces)
  if (names.some((name) => sameText(name, row.name))) return false
  const found = row.pieces ?? []
  const repeatsOne = found.length > 1 && found.every((name) => sameText(name, found[0]!))
  return names.length > 1 || (names.length === 1 && (repeatsOne || pieces.some((piece) => piece.out)))
}
