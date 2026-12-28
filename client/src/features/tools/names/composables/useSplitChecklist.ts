import { computed, ref } from 'vue'
import type { EntityType, NameId, NameRow, NameSplitGroup } from '@bookorbit/types'
import { canSplit, keptNames, suggestPieces, type SplitPiece } from '../lib/pieces'
import type { PickedState } from './usePicked'

export interface SplitEntry {
  row: NameRow
  ticked: boolean
  pieces: SplitPiece[]
}

/** The checklist of names to split: every one starts ticked, with the names found in it filled in. */
export function useSplitChecklist(kind: EntityType, rows: readonly NameRow[]) {
  const entries = ref<SplitEntry[]>(rows.map((row) => ({ row, ticked: true, pieces: suggestPieces(row, kind) })))

  const ticked = computed(() => entries.value.filter((entry) => entry.ticked))
  const state = computed<PickedState>(() => (ticked.value.length === 0 ? 'none' : ticked.value.length === entries.value.length ? 'all' : 'some'))
  const splits = computed<NameSplitGroup[]>(() => ticked.value.map(({ row, pieces }) => ({ id: Number(row.id), names: keptNames(pieces) })))
  const ready = computed(() => ticked.value.length > 0 && ticked.value.every(({ row, pieces }) => canSplit(row, pieces)))

  function change(id: NameId, next: (entry: SplitEntry) => Partial<SplitEntry>): void {
    entries.value = entries.value.map((entry) => (entry.row.id === id ? { ...entry, ...next(entry) } : entry))
  }

  const toggle = (id: NameId): void => change(id, (entry) => ({ ticked: !entry.ticked }))

  function toggleAll(): void {
    const on = state.value !== 'all'
    entries.value = entries.value.map((entry) => ({ ...entry, ticked: on }))
  }

  const setPieces = (id: NameId, pieces: SplitPiece[]): void => change(id, () => ({ pieces }))

  const togglePiece = (id: NameId, key: number): void =>
    change(id, ({ pieces }) => ({ pieces: pieces.map((piece) => (piece.key === key ? { ...piece, out: !piece.out } : piece)) }))

  return { entries, ticked, state, splits, ready, toggle, toggleAll, setPieces, togglePiece }
}
