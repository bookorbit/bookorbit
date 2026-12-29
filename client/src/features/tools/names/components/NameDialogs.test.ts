import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { Component } from 'vue'
import type { NameMergePreview } from '@bookorbit/types'
import { i18n } from '@/i18n'
import * as names from '../../api/names'
import DeleteNamesDialog from './DeleteNamesDialog.vue'
import MergeNamesDialog from './MergeNamesDialog.vue'
import NameInlineRename from './NameInlineRename.vue'
import NameRuleDialog from './NameRuleDialog.vue'
import SplitNameDialog from './SplitNameDialog.vue'
import SplitNamesDialog from './SplitNamesDialog.vue'

vi.mock('../../api/names', () => ({
  fetchNames: vi.fn<() => unknown>(),
  previewNameDelete: vi.fn<() => unknown>(),
  previewNameMerge: vi.fn<() => unknown>(),
  previewNameSplit: vi.fn<() => unknown>(),
}))
const api = vi.mocked(names)
const t = i18n.global.t
enableAutoUnmount(afterEach)

const body = () => new DOMWrapper(document.body)
const button = (label: string) =>
  body()
    .findAll('button')
    .find((entry) => entry.text() === label || entry.attributes('aria-label') === label)
const switchOf = (label: string) =>
  body()
    .findAll('[role="switch"]')
    .find(
      (entry) =>
        entry.attributes('aria-label') === label ||
        entry.element.closest('label')?.textContent?.includes(label) ||
        entry.element.parentElement?.textContent?.includes(label),
    )
const text = () => document.body.textContent ?? ''

async function open(component: Component, props: Record<string, unknown>) {
  const wrapper = mount(component, { attachTo: document.body, props: { phone: false, busy: false, ...props }, global: { plugins: [i18n] } })
  await vi.advanceTimersByTimeAsync(0)
  return wrapper
}

const merge = (part: Partial<NameMergePreview> = {}): NameMergePreview => ({
  books: 14,
  booksChanged: 2,
  namesGone: 1,
  files: 3,
  existing: null,
  ...part,
})
const row = (id: number, name: string, bookCount: number, extra = {}) => ({ id, name, bookCount, states: [], ...extra })

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn<() => void>()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  api.fetchNames.mockResolvedValue({ items: [] } as unknown as Awaited<ReturnType<typeof api.fetchNames>>)
  api.previewNameMerge.mockResolvedValue(merge())
})
afterEach(() => vi.useRealTimers())

async function settle() {
  await vi.advanceTimersByTimeAsync(400)
  await flushPromises()
}

describe('MergeNamesDialog', () => {
  const two = [row(1, 'King, Stephen', 12), row(2, 'Stephen King', 2)]

  it('suggests the well written name and merges into it', async () => {
    const wrapper = await open(MergeNamesDialog, { kind: 'author', names: two, remember: true })
    await settle()

    expect((body().find('input[type="radio"]').element as HTMLInputElement).checked).toBe(true)
    await button(t('tools.names.merge.title.author', { count: 2 }))!.trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([
      [
        { ids: [2, 1], keepId: 2 },
        { updateFiles: true, remember: true },
      ],
    ])
  })

  it('takes a name typed by hand and warns when another name has it', async () => {
    api.previewNameMerge.mockResolvedValue(merge({ books: 20, existing: { id: 7, name: 'Stephen E. King', bookCount: 6 } }))
    const wrapper = await open(MergeNamesDialog, { kind: 'author', names: two, remember: false })
    await body().find('input[type="text"]').setValue('Stephen E. King')
    await settle()

    expect(api.previewNameMerge).toHaveBeenLastCalledWith(
      'author',
      [{ ids: [2, 1], keepId: 2, finalName: 'Stephen E. King' }],
      expect.any(AbortSignal),
    )
    await button(t('tools.names.merge.into', { name: 'Stephen E. King' }))!.trigger('click')
    expect(wrapper.emitted('confirm')![0]).toEqual([
      { ids: [2, 1], keepId: 2, finalName: 'Stephen E. King' },
      { updateFiles: true, remember: false },
    ])
  })

  it('says which spelling stays when the typed one is written better', async () => {
    api.previewNameMerge.mockResolvedValue(merge({ existing: { id: 7, name: 'thriller', bookCount: 6 } }))
    await open(MergeNamesDialog, { kind: 'genre', names: [row(1, 'Thrillers', 2), row(2, 'Thriller Books', 2)], remember: true })
    await body().find('input[type="text"]').setValue('Thriller')
    await settle()
    expect(button(t('tools.names.merge.into', { name: 'Thriller' }))).toBeDefined()
  })

  it('needs another name to join when it is opened with one', async () => {
    const wrapper = await open(MergeNamesDialog, { kind: 'author', names: [two[0]!], remember: true })
    await body().find('input[type="text"]').setValue('Nobody')
    await settle()

    const confirm = button(t('tools.names.actions.mergeNow'))!
    expect(confirm.attributes('disabled')).toBeDefined()
    expect(text()).toContain(t('tools.names.merge.unknownName'))

    api.previewNameMerge.mockResolvedValue(merge({ existing: { id: 2, name: 'Stephen King', bookCount: 2 } }))
    await body().find('input[type="text"]').setValue('Stephen King')
    await settle()
    await button(t('tools.names.merge.into', { name: 'Stephen King' }))!.trigger('click')
    expect(wrapper.emitted('confirm')![0]![0]).toEqual({ ids: [1], keepId: 1, finalName: 'Stephen King' })
  })

  it('says nothing about remembering to a user whose merges are not remembered', async () => {
    const wrapper = await open(MergeNamesDialog, { kind: 'author', names: two, remember: null })
    await settle()
    expect(text()).not.toContain(t('tools.names.rememberIt'))
    await button(t('tools.names.merge.title.author', { count: 2 }))!.trigger('click')
    expect(wrapper.emitted('confirm')![0]![1]).toEqual({ updateFiles: true, remember: false })
  })

  it('leaves the book files out where none would change', async () => {
    api.previewNameMerge.mockResolvedValue(merge({ files: 0 }))
    const wrapper = await open(MergeNamesDialog, { kind: 'author', names: two, remember: true })
    await settle()
    expect(text()).not.toContain(t('tools.names.updateFiles'))
    await button(t('tools.names.merge.title.author', { count: 2 }))!.trigger('click')
    expect(wrapper.emitted('confirm')![0]![1]).toMatchObject({ updateFiles: false })
  })
})

describe('SplitNameDialog', () => {
  const several = row(5, 'Neil Gaiman and Terry Pratchett', 1, { pieces: ['Neil Gaiman', 'Terry Pratchett'], separators: [' and '] })

  beforeEach(() => {
    api.previewNameSplit.mockResolvedValue({
      booksChanged: 1,
      files: 1,
      book: null,
      names: [
        { name: 'Neil Gaiman', existing: { id: 8, name: 'Neil Gaiman', bookCount: 4 } },
        { name: 'Terry Pratchett', existing: null },
      ],
    } as unknown as Awaited<ReturnType<typeof api.previewNameSplit>>)
  })

  it('fills in the names it found, and says which are new', async () => {
    const wrapper = await open(SplitNameDialog, { kind: 'author', row: several, remember: true })
    await settle()

    expect(
      body()
        .findAll('input[type="text"]')
        .map((entry) => (entry.element as HTMLInputElement).value),
    ).toEqual(['Neil Gaiman', 'Terry Pratchett'])
    expect(text()).toContain(t('tools.names.bookCount', { count: 4 }))
    expect(text()).toContain(t('tools.names.split.new'))
    await button(t('tools.names.split.confirm', { count: 2 }))!.trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([[['Neil Gaiman', 'Terry Pratchett'], { updateFiles: true, remember: true }]])
  })

  it('does not split a name into itself or into one', async () => {
    await open(SplitNameDialog, { kind: 'author', row: several, remember: true })
    const [first, second] = body().findAll('input[type="text"]')
    await second!.setValue(' Neil Gaiman ')
    await settle()
    expect(button(t('tools.names.split.confirm', { count: 1 }))!.attributes('disabled')).toBeDefined()
    await second!.setValue('neil gaiman AND terry pratchett')
    await first!.setValue('Neil')
    await settle()
    expect(button(t('tools.names.split.confirm', { count: 2 }))!.attributes('disabled')).toBeDefined()
  })

  it('leaves "General" out, shortens the name to what is left and can put it back', async () => {
    const general = row(6, 'Fiction / General', 4, { pieces: ['Fiction', 'General'], separators: ['/'] })
    const wrapper = await open(SplitNameDialog, { kind: 'genre', row: general, remember: null })
    await settle()

    expect(api.previewNameSplit).toHaveBeenLastCalledWith('genre', [{ id: 6, names: ['Fiction'] }], expect.anything())
    expect(text()).toContain(t('tools.names.split.shorten', { name: 'Fiction' }))
    await button(t('tools.names.split.addBack', { name: 'General' }))!.trigger('click')
    await settle()
    await button(t('tools.names.split.confirm', { count: 2 }))!.trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([[['Fiction', 'General'], { updateFiles: true, remember: false }]])
  })
})

describe('SplitNamesDialog', () => {
  const rows = [
    row(1, 'Fiction / Crime / General', 2, { pieces: ['Fiction', 'Crime', 'General'], separators: ['/', '/'] }),
    row(2, 'Langdon; Robert', 1, { pieces: ['Langdon', 'Robert'], separators: [';'] }),
    row(3, 'Fiction / Epic, Fiction', 1, { pieces: ['Fiction', 'Epic, Fiction'], separators: ['/'] }),
  ]
  const props = { kind: 'genre', rows, total: 3, remember: true }
  const confirm = (count: number) => button(t('tools.names.selection.split', { count }))!
  const tick = (name: string) => body().find(`[aria-label="${t('tools.names.select', { name })}"]`)
  const chip = (name: string) =>
    body()
      .findAll('button[aria-pressed]')
      .filter((entry) => entry.text().startsWith(name))

  beforeEach(() => {
    api.previewNameSplit.mockImplementation((_kind, splits) =>
      Promise.resolve({
        names: [...new Set(splits.flatMap((split) => split.names))].map((name) => ({
          name,
          existing: name === 'Fiction' ? { id: 9, name, bookCount: 80 } : null,
        })),
        booksChanged: splits.length,
        files: 2,
        book: null,
      }),
    )
  })

  it('starts with every name ticked, "General" left out and the new names counted', async () => {
    const wrapper = await open(SplitNamesDialog, props)
    await settle()

    expect(chip('General')[0]!.attributes('aria-pressed')).toBe('false')
    expect(text()).toContain(t('tools.names.split.leadMany.genre', { count: 5, fresh: 4, books: 3 }))
    await confirm(3).trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([
      [
        [
          { id: 1, names: ['Fiction', 'Crime'] },
          { id: 2, names: ['Langdon', 'Robert'] },
          { id: 3, names: ['Fiction', 'Epic, Fiction'] },
        ],
        { updateFiles: true, remember: true },
      ],
    ])
  })

  it('leaves unticked names alone, takes left out pieces off and keeps the last one', async () => {
    const wrapper = await open(SplitNamesDialog, props)
    await settle()

    await tick('Langdon; Robert').setValue(false)
    await chip('Epic')[0]!.trigger('click')
    expect(chip('Fiction')[1]!.attributes('disabled')).toBeDefined()
    await settle()
    await confirm(2).trigger('click')
    expect(wrapper.emitted('confirm')![0]![0]).toEqual([
      { id: 1, names: ['Fiction', 'Crime'] },
      { id: 3, names: ['Fiction'] },
    ])
  })

  it('takes a correction, but not one that keeps the long name', async () => {
    const wrapper = await open(SplitNamesDialog, props)
    await settle()

    await button(t('tools.names.split.correct', { name: rows[2]!.name }))!.trigger('click')
    const field = body().findAll('input[type="text"]')[1]!
    await field.setValue(rows[2]!.name)
    expect(button(t('tools.names.split.done'))!.attributes('disabled')).toBeDefined()
    expect(confirm(3).attributes('disabled')).toBeDefined()
    await field.setValue('Epic')
    await field.trigger('keydown', { key: 'Enter' })
    expect(body().find('input[type="text"]').exists()).toBe(false)
    await settle()
    await confirm(3).trigger('click')
    expect(wrapper.emitted('confirm')![0]![0]).toContainEqual({ id: 3, names: ['Fiction', 'Epic'] })
  })

  it('has nothing to do once nothing is ticked, and says when the list was cut short', async () => {
    await open(SplitNamesDialog, { ...props, total: 1534 })
    await settle()

    expect(text()).toContain(t('tools.names.split.firstOnes', { shown: '3', total: '1,534' }))
    await body()
      .find(`[aria-label="${t('tools.names.split.toggleAll')}"]`)
      .setValue(false)
    expect(confirm(0).attributes('disabled')).toBeDefined()
  })
})

describe('DeleteNamesDialog', () => {
  it('blocks a deleted genre too unless that is switched off, and only for those who may', async () => {
    api.previewNameDelete.mockResolvedValue({ names: 1, booksChanged: 8, files: 2 })
    const props = { kind: 'genre', selection: { ids: [3] }, count: 1, name: 'Audiobook', bookCount: 8 }
    const wrapper = await open(DeleteNamesDialog, { ...props, canBlock: true })
    await settle()
    await button(t('tools.names.delete.confirmBlock'))!.trigger('click')
    expect(wrapper.emitted('confirm')![0]).toEqual([{ ids: [3], updateFiles: true, block: true }])

    await switchOf(t('tools.names.delete.block', { count: 1 }))!.trigger('click')
    await button(t('tools.names.actions.delete'))!.trigger('click')
    expect(wrapper.emitted('confirm')![1]).toEqual([{ ids: [3], updateFiles: true }])
    wrapper.unmount()

    await open(DeleteNamesDialog, { ...props, canBlock: false })
    await settle()
    expect(button(t('tools.names.delete.confirmBlock'))).toBeUndefined()
  })

  it('waits for the server to count before it can delete a selection', async () => {
    let answer!: (value: { names: number; booksChanged: number; files: number }) => void
    api.previewNameDelete.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const wrapper = await open(DeleteNamesDialog, { kind: 'tag', selection: { match: { filter: 'all' } }, count: 62, canBlock: true })
    const confirm = () => button(t('tools.names.delete.confirmCount', { count: 62 }))!
    expect(confirm().attributes('disabled')).toBeDefined()
    answer({ names: 62, booksChanged: 40, files: 0 })
    await settle()
    await confirm().trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([[{ match: { filter: 'all' }, updateFiles: false }]])
  })
})

describe('NameInlineRename', () => {
  const props = { kind: 'genre', row: row(4, 'thriller', 6) }

  it('says that a name in use turns the rename into a merge, and saves that only once it was shown', async () => {
    let answer!: (value: NameMergePreview) => void
    api.previewNameMerge.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const wrapper = await open(NameInlineRename, props)
    await wrapper.find('input').setValue('Thriller')
    await wrapper.find('form').trigger('submit')
    answer(merge({ books: 80, files: 4, existing: { id: 9, name: 'Thriller', bookCount: 79 } }))
    await settle()

    expect(wrapper.emitted('save')).toBeUndefined()
    expect(wrapper.find('button[type="submit"]').text()).toBe(t('tools.names.actions.mergeNow'))
    await wrapper.find('form').trigger('submit')
    expect(wrapper.emitted('save')).toEqual([['Thriller', true]])
  })

  it('saves a free name at once, and not one that did not change', async () => {
    api.previewNameMerge.mockResolvedValue(merge({ files: 0 }))
    const wrapper = await open(NameInlineRename, props)
    await wrapper.find('form').trigger('submit')
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined()
    await wrapper.find('input').setValue('Crime')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect(wrapper.emitted('save')).toEqual([['Crime', false]])
  })

  it('is left with Escape', async () => {
    const wrapper = await open(NameInlineRename, props)
    await wrapper.find('input').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })
})

describe('NameRuleDialog', () => {
  it('needs a name that becomes another one', async () => {
    const wrapper = await open(NameRuleDialog, { rule: null })
    const save = () => button(t('common.save'))!
    const fields = () => body().findAll('input[type="text"]')
    await fields()[0]!.setValue('Tolkien')
    await fields()[1]!.setValue('Tolkien')
    expect(save().attributes('disabled')).toBeDefined()
    await fields()[1]!.setValue('J.R.R. Tolkien')
    await save().trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([[{ id: null, kind: 'author', from: 'Tolkien', to: ['J.R.R. Tolkien'] }]])
  })

  it('keeps one name for a kind that a book has only one of', async () => {
    const wrapper = await open(NameRuleDialog, { rule: null })
    await button(t('tools.names.addName'))!.trigger('click')
    expect(body().findAll('input[type="text"]')).toHaveLength(3)
    await body().find('select').setValue('publisher')
    expect(body().findAll('input[type="text"]')).toHaveLength(2)
    expect(button(t('tools.names.addName'))).toBeUndefined()
    expect(wrapper.emitted('confirm')).toBeUndefined()
  })
})
