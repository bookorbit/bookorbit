import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import type { EntityType, NameId, NameMergeGroup, NameMergePreview, NameRow, SameNameGroups } from '@bookorbit/types'
import { previewNameMerge } from '../../api/names'
import type { PickedState } from './usePicked'

export interface CheckedGroup {
  key: string
  keep: NameRow
  rest: NameRow[]
  bookCount: number
  ticked: boolean
}

const keyOf = (names: readonly NameRow[]): string => JSON.stringify(names.map((row) => row.id).sort())

/** The checklist of same names: every group starts ticked, with the name to keep already picked. */
export function useSameNameGroups(kind: Readonly<Ref<EntityType | null>>, data: Readonly<Ref<SameNameGroups | null>>) {
  const unticked = shallowRef(new Set<string>())
  const kept = shallowRef(new Map<string, NameId>())
  const preview = shallowRef<NameMergePreview | null>(null)
  const updateFiles = ref(true)
  let running: AbortController | null = null

  const groups = computed<CheckedGroup[]>(() =>
    (data.value?.groups ?? []).map(({ names, bookCount }) => {
      const key = keyOf(names)
      const keep = names.find((row) => row.id === kept.value.get(key)) ?? names[0]!
      return { key, keep, rest: names.filter((row) => row !== keep), bookCount, ticked: !unticked.value.has(key) }
    }),
  )
  const ticked = computed(() => groups.value.filter((group) => group.ticked))
  const state = computed<PickedState>(() => (ticked.value.length === 0 ? 'none' : ticked.value.length === groups.value.length ? 'all' : 'some'))
  const requests = computed<NameMergeGroup[]>(() =>
    ticked.value.map(({ keep, rest }) => ({ ids: [keep.id, ...rest.map((row) => row.id)], keepId: keep.id })),
  )

  function toggle(key: string): void {
    const next = new Set(unticked.value)
    if (!next.delete(key)) next.add(key)
    unticked.value = next
  }

  function toggleAll(): void {
    unticked.value = state.value === 'all' ? new Set(groups.value.map((group) => group.key)) : new Set()
  }

  /** The next name of the group becomes the one that stays. */
  function swap(key: string): void {
    const names = data.value?.groups.find((group) => keyOf(group.names) === key)?.names
    if (!names) return
    const at = names.findIndex((row) => row.id === (kept.value.get(key) ?? names[0]!.id))
    kept.value = new Map(kept.value).set(key, names[(at + 1) % names.length]!.id)
  }

  async function loadPreview(): Promise<void> {
    running?.abort()
    const current = new AbortController()
    running = current
    if (!kind.value || requests.value.length === 0) {
      preview.value = null
      return
    }
    try {
      const next = await previewNameMerge(kind.value, requests.value, current.signal)
      if (running === current) preview.value = next
    } catch {
      if (running === current) preview.value = null
    }
  }

  watch(kind, () => {
    unticked.value = new Set()
    kept.value = new Map()
    preview.value = null
  })
  watch(requests, () => void loadPreview(), { immediate: true })
  onScopeDispose(() => running?.abort())

  return { groups, ticked, state, requests, preview, updateFiles, toggle, toggleAll, swap }
}
