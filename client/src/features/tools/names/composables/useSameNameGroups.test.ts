import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { EntityType, NameMergePreview, SameNameGroups } from '@bookorbit/types'
import { previewNameMerge } from '../../api/names'
import { useSameNameGroups } from './useSameNameGroups'

vi.mock('../../api/names', () => ({ previewNameMerge: vi.fn<() => Promise<unknown>>() }))

const row = (id: number, name: string) => ({ id, name, bookCount: id, states: [] })
const data = {
  groups: [
    { names: [row(1, 'Horror'), row(2, 'horror'), row(3, 'HORROR')], bookCount: 6 },
    { names: [row(4, 'Sci-Fi'), row(5, 'SciFi')], bookCount: 9 },
  ],
  total: 2,
} as unknown as SameNameGroups
const preview = (files: number) => ({ books: 1, booksChanged: 1, namesGone: 1, files, existing: null }) as NameMergePreview

describe('useSameNameGroups', () => {
  beforeEach(() => {
    vi.mocked(previewNameMerge).mockReset().mockResolvedValue(preview(5))
  })

  function setup() {
    const kind = ref<EntityType | null>('genre')
    const shown = ref<SameNameGroups | null>(data)
    const scope = effectScope()
    return { kind, shown, scope, same: scope.run(() => useSameNameGroups(kind, shown))! }
  }

  it('starts with every group ticked and the best written name kept', () => {
    const { same } = setup()
    expect(same.state.value).toBe('all')
    expect(same.requests.value).toEqual([
      { ids: [1, 2, 3], keepId: 1 },
      { ids: [4, 5], keepId: 4 },
    ])
  })

  it('goes round the names of a group, and keeps the choice when the list is loaded again', async () => {
    const { same, shown } = setup()
    const key = same.groups.value[0]!.key
    same.swap(key)
    expect(same.groups.value[0]!.keep.id).toBe(2)
    shown.value = { ...data, groups: data.groups.map((group) => ({ ...group, names: group.names.map((name) => ({ ...name })) })) }
    await nextTick()
    expect(same.groups.value[0]!.keep.id).toBe(2)
    same.swap(key)
    same.swap(key)
    expect(same.groups.value[0]!.keep.id).toBe(1)
  })

  it('leaves unticked groups out, and asks nothing when none is left', async () => {
    const { same } = setup()
    await flushPromises()
    expect(same.preview.value?.files).toBe(5)

    same.toggle(same.groups.value[0]!.key)
    expect(same.state.value).toBe('some')
    expect(same.requests.value).toEqual([{ ids: [4, 5], keepId: 4 }])
    await flushPromises()
    expect(previewNameMerge).toHaveBeenLastCalledWith('genre', [{ ids: [4, 5], keepId: 4 }], expect.any(AbortSignal))

    same.toggleAll()
    same.toggleAll()
    await flushPromises()
    expect(same.state.value).toBe('none')
    expect(same.preview.value).toBeNull()
  })

  it('drops an answer that comes after a newer question', async () => {
    const answers: ((value: NameMergePreview) => void)[] = []
    vi.mocked(previewNameMerge).mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    const { same } = setup()
    same.toggle(same.groups.value[0]!.key)
    await nextTick()
    answers[1]!(preview(2))
    answers[0]!(preview(5))
    await flushPromises()
    expect(same.preview.value?.files).toBe(2)
  })
})
