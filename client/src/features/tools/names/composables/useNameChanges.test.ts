import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { toast } from 'vue-sonner'
import type { NameChangeResult, NameMergeGroup, NameSplitResult } from '@bookorbit/types'
import { i18n } from '@/i18n'
import * as names from '../../api/names'
import { useNameChanges } from './useNameChanges'

vi.mock('vue-sonner', () => ({ toast: { error: vi.fn<(message: string) => void>() } }))
vi.mock('../../api/names', async (original) => {
  const actual = await original<typeof names>()
  return { ...Object.fromEntries(Object.keys(actual).map((key) => [key, vi.fn<() => unknown>()])), NamesError: actual.NamesError }
})

const api = vi.mocked(names)
const t = i18n.global.t
const refresh = vi.fn<() => Promise<void>>()

function setup() {
  let changes!: ReturnType<typeof useNameChanges>
  const Host = defineComponent({
    setup() {
      changes = useNameChanges(refresh)
      return () => h('div')
    },
  })
  mount(Host, { global: { plugins: [i18n] } })
  return changes
}

const result = (part: Partial<NameChangeResult> = {}): NameChangeResult => ({
  groups: 1,
  namesGone: 1,
  booksChanged: 3,
  kept: [{ id: 1, name: 'Stephen King' }],
  undoId: 'undo-1',
  skipped: 0,
  ...part,
})
const group = (id: number): NameMergeGroup => ({ ids: [id, id + 1000], keepId: id })

describe('useNameChanges', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    refresh.mockResolvedValue()
  })

  it('says which name one merge ended in, and takes it back', async () => {
    api.mergeNames.mockResolvedValue(result())
    api.undoNameChanges.mockResolvedValue({ restored: 1, booksChanged: 3, skipped: 0 })
    const changes = setup()

    expect(await changes.merge('author', [group(1)], { updateFiles: true, remember: false })).toBe(true)
    expect(api.mergeNames).toHaveBeenCalledWith('author', { groups: [group(1)], updateFiles: true, remember: false })
    expect(changes.notice.value!.title).toBe(t('tools.names.notice.mergedInto', { name: 'Stephen King' }))
    expect(refresh).toHaveBeenCalledTimes(1)

    await changes.notice.value!.undo!()
    expect(api.undoNameChanges).toHaveBeenCalledWith(['undo-1'])
    expect(changes.notice.value!.title).toBe(t('tools.names.notice.undone'))
    expect(changes.notice.value!.undo).toBeNull()
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('sends many groups in parts and undoes them together', async () => {
    api.mergeNames
      .mockResolvedValueOnce(result({ groups: 50, namesGone: 50, undoId: 'a' }))
      .mockResolvedValueOnce(result({ groups: 10, namesGone: 11, undoId: 'b', skipped: 1 }))
    api.undoNameChanges.mockResolvedValue({ restored: 61, booksChanged: 6, skipped: 0 })
    const changes = setup()

    await changes.merge(
      'genre',
      Array.from({ length: 61 }, (_, index) => group(index + 1)),
    )

    expect(api.mergeNames.mock.calls.map(([, request]) => request.groups.length)).toEqual([50, 11])
    expect(changes.notice.value!.title).toBe(t('tools.names.notice.merged', { count: 60 }))
    expect(changes.notice.value!.detail).toEqual([
      t('tools.names.notice.mergeDetail', { names: 61, books: 6 }),
      t('tools.names.notice.skipped', { count: 1 }),
    ])
    await changes.notice.value!.undo!()
    expect(api.undoNameChanges).toHaveBeenCalledWith(['a', 'b'])
  })

  it('still offers the way back for the part that went through', async () => {
    api.mergeNames.mockResolvedValueOnce(result({ groups: 50, undoId: 'a' })).mockRejectedValueOnce(new names.NamesError(500, null))
    const changes = setup()

    const done = await changes.merge(
      'genre',
      Array.from({ length: 51 }, (_, index) => group(index + 1)),
    )

    expect(done).toBe(false)
    expect(toast.error).toHaveBeenCalledWith(t('tools.names.errors.unknown'))
    expect(changes.notice.value!.undo).not.toBeNull()
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  describe('split', () => {
    const splitResult = (part: Partial<NameSplitResult> = {}): NameSplitResult => ({
      splits: 1,
      names: [
        { id: 1, name: 'Fiction' },
        { id: 2, name: 'Crime' },
      ],
      booksChanged: 2,
      skipped: 0,
      undoId: 'undo-1',
      ...part,
    })
    const options = { updateFiles: true, remember: false }

    it('says what one name became, and takes it back', async () => {
      api.splitNames.mockResolvedValue(splitResult())
      api.undoNameChanges.mockResolvedValue({ restored: 1, booksChanged: 2, skipped: 0 })
      const changes = setup()

      await changes.split('genre', [{ id: 5, names: ['Fiction', 'Crime'] }], options)
      expect(api.splitNames).toHaveBeenCalledWith('genre', { splits: [{ id: 5, names: ['Fiction', 'Crime'] }], ...options })
      expect(changes.notice.value!.title).toBe(t('tools.names.notice.split', { count: 2 }))

      await changes.notice.value!.undo!()
      expect(api.undoNameChanges).toHaveBeenCalledWith(['undo-1'])
      expect(changes.notice.value!.title).toBe(t('tools.names.notice.splitUndone'))
    })

    it('calls a name that only got shorter renamed', async () => {
      api.splitNames.mockResolvedValue(splitResult({ names: [{ id: 1, name: 'Fiction' }] }))
      const changes = setup()

      await changes.split('genre', [{ id: 5, names: ['Fiction'] }], options)
      expect(changes.notice.value!.title).toBe(t('tools.names.notice.renamed', { name: 'Fiction' }))
    })

    it('sends a long list in parts and undoes them together', async () => {
      api.splitNames
        .mockResolvedValueOnce(splitResult({ splits: 50, undoId: 'a' }))
        .mockResolvedValueOnce(splitResult({ splits: 9, undoId: 'b', skipped: 1 }))
      api.undoNameChanges.mockResolvedValue({ restored: 59, booksChanged: 4, skipped: 0 })
      const changes = setup()

      await changes.split(
        'genre',
        Array.from({ length: 60 }, (_, index) => ({ id: index + 1, names: ['A', 'B'] })),
        options,
      )

      expect(api.splitNames.mock.calls.map(([, request]) => request.splits.length)).toEqual([50, 10])
      expect(changes.notice.value!.title).toBe(t('tools.names.notice.splitMany', { count: 59 }))
      expect(changes.notice.value!.detail).toEqual([
        t('tools.names.notice.booksUpdated', { count: 4 }),
        t('tools.names.notice.skipped', { count: 1 }),
      ])
      await changes.notice.value!.undo!()
      expect(api.undoNameChanges).toHaveBeenCalledWith(['a', 'b'])
    })
  })

  it('offers undo for a rename only when it merged', async () => {
    api.renameName.mockResolvedValueOnce(result({ undoId: null, namesGone: 0 })).mockResolvedValueOnce(result())
    const changes = setup()

    await changes.rename('author', 1, 'Stephen King', false)
    expect(changes.notice.value).toMatchObject({ title: t('tools.names.notice.renamed', { name: 'Stephen King' }), undo: null })
    await changes.rename('author', 2, 'Stephen King', false)
    expect(changes.notice.value!.undo).not.toBeNull()
  })

  it('explains a failure by its code and reports that it did not go through', async () => {
    api.createNameRule.mockRejectedValue(new names.NamesError(409, 'NAME_RULE_EXISTS'))
    const changes = setup()

    expect(await changes.saveRule({ id: null, kind: 'author', from: 'A', to: ['B'] })).toBe(false)
    expect(toast.error).toHaveBeenCalledWith(t('tools.names.errors.NAME_RULE_EXISTS'))
    expect(changes.notice.value).toBeNull()
    expect(changes.busy.value).toBe(false)
  })

  it('tells what was really remembered', async () => {
    api.createNameRule.mockResolvedValue({ id: 9, kind: 'author', from: 'A', to: ['C'] } as Awaited<ReturnType<typeof api.createNameRule>>)
    const changes = setup()

    await changes.saveRule({ id: null, kind: 'author', from: 'A', to: ['B'] })
    expect(changes.notice.value!.detail).toEqual([t('tools.names.notice.ruleDetail', { from: 'A', to: 'C' })])
  })

  it('puts a forgotten merge back with the date it had', async () => {
    api.deleteNameRule.mockResolvedValue()
    const changes = setup()

    await changes.forgetRule({ id: 9, kind: 'language', from: 'en-US', to: ['English'], createdAt: '2026-03-04T05:06:07.000Z' })
    expect(api.deleteNameRule).toHaveBeenCalledWith(9)

    await changes.notice.value!.undo!()
    expect(api.createNameRule).toHaveBeenCalledWith('language', 'en-US', ['English'], '2026-03-04T05:06:07.000Z')
    expect(changes.notice.value).toBeNull()
  })

  it('keeps every pair of a group apart, and matches each again on undo', async () => {
    api.keepNamesApart.mockResolvedValue()
    api.matchNamesAgain.mockResolvedValue()
    const changes = setup()

    await changes.keepApart('genre', [[1, 2, 3].map((id) => ({ id, name: `n${id}`, bookCount: 1 }))])
    expect(api.keepNamesApart).toHaveBeenCalledWith('genre', [
      { a: 1, b: 2 },
      { a: 1, b: 3 },
      { a: 2, b: 3 },
    ])
    await changes.notice.value!.undo!()
    expect(api.matchNamesAgain).toHaveBeenCalledTimes(3)
    expect(changes.notice.value).toBeNull()
  })

  it('does one thing at a time', async () => {
    let finish!: (value: NameChangeResult) => void
    api.renameName.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const changes = setup()

    const first = changes.rename('author', 1, 'A', false)
    expect(changes.busy.value).toBe(true)
    expect(await changes.rename('author', 1, 'B', false)).toBe(false)
    finish(result())
    expect(await first).toBe(true)
    expect(api.renameName).toHaveBeenCalledTimes(1)
  })
})
