import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { KeepAlive, defineComponent, h, resolveDynamicComponent } from 'vue'
import { RouterView } from 'vue-router'
import { Permission, type NameRow } from '@bookorbit/types'
import { i18n } from '@/i18n'
import * as names from '../../api/names'
import NamesView from './NamesView.vue'

const granted = vi.hoisted(() => new Set<string>())
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (name: string) => granted.has(name) }) }))
vi.mock('../../api/names', async (original) => {
  const actual = await original<typeof names>()
  return { ...Object.fromEntries(Object.keys(actual).map((key) => [key, vi.fn<() => unknown>()])), NamesError: actual.NamesError }
})
const api = vi.mocked(names)
const t = i18n.global.t
enableAutoUnmount(afterEach)

const counts = { all: 120, same: 4, similar: 3, several: 0, empty: 2 }
const row = (id: number, name: string, bookCount: number, states: NameRow['states'] = []): NameRow => ({ id, name, bookCount, states })
const ROWS = [row(1, 'Fiction', 257), row(2, 'Horror', 82, ['same']), row(3, 'horror', 1, ['same'])]
const body = () => new DOMWrapper(document.body)
const button = (label: string) =>
  body()
    .findAll('button')
    .find((entry) => entry.text() === label || entry.attributes('aria-label') === label)

async function openPage(address: string) {
  const Other = defineComponent({ render: () => h('p', 'other tool') })
  const page = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/tools/name-cleanup', name: 'tools-name-cleanup', component: NamesView },
      { path: '/other', name: 'other', component: Other },
      { path: '/genres/:id', name: 'genre-detail', component: page },
      { path: '/authors/:id', name: 'author-detail', component: page },
      { path: '/book/:id', name: 'book-detail', component: page },
    ],
  })
  await router.push(address)
  const Host = defineComponent({
    render: () =>
      h(RouterView, null, { default: ({ Component }: { Component: unknown }) => h(KeepAlive, [h(resolveDynamicComponent(Component) as never)]) }),
  })
  const wrapper = mount(Host, { attachTo: document.body, global: { plugins: [i18n, router] } })
  await flushPromises()
  return { wrapper, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  granted.clear()
  for (const permission of [Permission.ManageLibraries, Permission.LibraryEditMetadata]) granted.add(permission)
  api.fetchNamesSummary.mockResolvedValue({
    kinds: { author: 610, genre: 120, tag: 62, narrator: 60, series: 194, publisher: 231, language: 9 },
    merges: 12,
    keptApart: 1,
    blockedGenres: null,
  })
  api.fetchNames.mockResolvedValue({ items: ROWS, total: 120, page: 1, pageSize: 50, counts, checkedAt: '' })
  api.fetchSameNames.mockResolvedValue({ groups: [{ names: [ROWS[1]!, ROWS[2]!], bookCount: 83 }], total: 1, counts, checkedAt: '' })
  api.fetchNameRules.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50, rememberMerges: true })
  api.fetchNameDetail.mockResolvedValue({ ...ROWS[1]!, similar: [], books: [], suggestedSortName: null })
  api.previewNameMerge.mockResolvedValue({ books: 83, booksChanged: 1, namesGone: 1, files: 0, existing: null })
})

describe('NamesView', () => {
  it('shows the kind and search the address asks for, with every kind and filter counted', async () => {
    await openPage('/tools/name-cleanup?type=genre&q=hor')
    expect(api.fetchNames).toHaveBeenCalledWith('genre', expect.objectContaining({ search: 'hor', filter: 'all' }), expect.anything())
    expect(body().findAll('tbody tr')).toHaveLength(3)
    expect(document.body.textContent).toContain('610')
    expect(document.body.textContent).toContain(t('tools.names.states.same'))
  })

  it('keeps the filter in the address, so going back works', async () => {
    const { router } = await openPage('/tools/name-cleanup?type=genre')
    await body()
      .findAll('button[aria-pressed]')
      .find((entry) => entry.text().startsWith(t('tools.names.filters.same')))!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ type: 'genre', filter: 'same' })
    expect(api.fetchSameNames).toHaveBeenCalled()
    router.back()
    await flushPromises()
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ type: 'genre' })
  })

  it('merges every ticked group from the checklist and offers to take it back', async () => {
    api.mergeNames.mockResolvedValue({ groups: 1, namesGone: 1, booksChanged: 1, kept: [ROWS[1]!], undoId: 'u', skipped: 0 } as never)
    await openPage('/tools/name-cleanup?type=genre&filter=same')
    await body()
      .findAll('button')
      .find((entry) => entry.text() === t('tools.names.same.merge', { count: 1 }))!
      .trigger('click')
    await flushPromises()
    expect(api.mergeNames).toHaveBeenCalledWith('genre', { groups: [{ ids: [2, 3], keepId: 2 }], updateFiles: false })
    expect(document.body.textContent).toContain(t('tools.names.notice.mergedInto', { name: 'Horror' }))
    expect(button(t('common.undo'))).toBeDefined()
  })

  it('merges ticked names in one dialog and reaches past the page for a deletion', async () => {
    api.previewNameDelete.mockResolvedValue({ names: 120, booksChanged: 90, files: 0 })
    await openPage('/tools/name-cleanup?type=genre')
    await body()
      .find(`[aria-label="${t('tools.names.selection.togglePage')}"]`)
      .trigger('click')
    await flushPromises()
    await button(t('tools.names.selection.pickAll', { count: 120 }))!.trigger('click')
    await button(t('tools.names.actions.delete'))!.trigger('click')
    await flushPromises()
    expect(api.previewNameDelete).toHaveBeenCalledWith('genre', { match: { filter: 'all' } }, expect.anything())
    expect(body().find('[role="dialog"]').text()).toContain(t('tools.names.delete.title.genre', { count: 120 }))
    expect(api.deleteNames).not.toHaveBeenCalled()
  })

  describe('with several names in one', () => {
    const long = (id: number, second: string): NameRow => ({
      ...row(id, `Fiction / ${second}`, 1, ['several']),
      pieces: ['Fiction', second],
      separators: ['/'],
    })
    const LONG = [long(5, 'Crime'), long(6, 'Horror')]
    const tickPage = () =>
      body()
        .find(`[aria-label="${t('tools.names.selection.togglePage')}"]`)
        .trigger('click')

    beforeEach(() => {
      api.fetchNames.mockResolvedValue({ items: LONG, total: 2, page: 1, pageSize: 50, counts, checkedAt: '' })
      api.previewNameSplit.mockResolvedValue({ names: [], booksChanged: 2, files: 0, book: null })
      api.splitNames.mockResolvedValue({ splits: 2, names: [], booksChanged: 2, skipped: 0, undoId: 'u' })
    })

    it('splits the ticked ones from a checklist instead of offering to merge them', async () => {
      await openPage('/tools/name-cleanup?type=genre&filter=several')
      await tickPage()
      expect(button(t('tools.names.actions.mergeNow'))).toBeUndefined()
      await button(t('tools.names.selection.split', { count: 2 }))!.trigger('click')
      await flushPromises()
      await body()
        .find('[role="dialog"]')
        .findAll('button')
        .find((entry) => entry.text() === t('tools.names.selection.split', { count: 2 }))!
        .trigger('click')
      await flushPromises()
      expect(api.splitNames).toHaveBeenCalledWith('genre', {
        splits: [
          { id: 5, names: ['Fiction', 'Crime'] },
          { id: 6, names: ['Fiction', 'Horror'] },
        ],
        updateFiles: false,
        remember: true,
      })
      expect(document.body.textContent).toContain(t('tools.names.notice.splitMany', { count: 2 }))
      expect(button(t('common.undo'))).toBeDefined()
    })

    it('fetches the ones on other pages when all of them are picked', async () => {
      api.fetchNames.mockResolvedValue({ items: LONG, total: 300, page: 1, pageSize: 50, counts, checkedAt: '' })
      await openPage('/tools/name-cleanup?type=genre&filter=several')
      await tickPage()
      await button(t('tools.names.selection.pickAll', { count: 300 }))!.trigger('click')
      await button(t('tools.names.selection.split', { count: 200 }))!.trigger('click')
      await flushPromises()
      expect(api.fetchNames).toHaveBeenLastCalledWith('genre', expect.objectContaining({ filter: 'several', page: 1, pageSize: 200 }))
      expect(document.body.textContent).toContain(t('tools.names.split.firstOnes', { shown: '2', total: '300' }))
    })
  })

  it('opens a name beside the list and closes it when the name is gone', async () => {
    const { router } = await openPage('/tools/name-cleanup?type=genre')
    await body().find('[data-name-id="2"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ type: 'genre', open: '2' })
    expect(api.fetchNameDetail).toHaveBeenCalledWith('genre', 2, expect.anything())

    api.fetchNameDetail.mockRejectedValue(new names.NamesError(404, null))
    await body().find('[data-name-id="3"]').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ type: 'genre' })
  })

  it('renames in the row', async () => {
    api.renameName.mockResolvedValue({ groups: 0, namesGone: 0, booksChanged: 257, kept: [ROWS[0]!], undoId: null, skipped: 0 } as never)
    await openPage('/tools/name-cleanup?type=genre')
    await button(t('tools.names.renameName', { name: 'Fiction' }))!.trigger('click')
    const field = body().find('tbody input[type="text"]')
    await field.setValue('Novels')
    await flushPromises()
    await body().find('tbody form').trigger('submit')
    await flushPromises()
    expect(api.renameName).toHaveBeenCalledWith('genre', 1, 'Novels', false)
    expect(body().find('tbody input[type="text"]').exists()).toBe(false)
  })

  it('offers a retry when the list cannot be loaded', async () => {
    api.fetchNames.mockRejectedValueOnce(new names.NamesError(500, null))
    await openPage('/tools/name-cleanup?type=genre')
    expect(document.body.textContent).toContain(t('tools.names.loadFailed'))
    await button(t('common.retry'))!.trigger('click')
    await flushPromises()
    expect(body().findAll('tbody tr')).toHaveLength(3)
  })

  it('takes its dialogs along when another tool is opened, and keeps its place for the way back', async () => {
    const { router } = await openPage('/tools/name-cleanup?type=genre&page=2')
    await button(t('tools.names.renameName', { name: 'Fiction' }))!.trigger('click')
    await router.push('/other')
    await flushPromises()
    expect(body().find('[role="dialog"]').exists()).toBe(false)
    await router.push('/tools/name-cleanup')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ type: 'genre', page: '2' })
    expect(body().find('tbody input[type="text"]').exists()).toBe(false)
  })

  it('does not ask for remembered merges on behalf of a user who may not see them', async () => {
    granted.delete(Permission.ManageLibraries)
    await openPage('/tools/name-cleanup?type=genre')
    expect(api.fetchNameRules).not.toHaveBeenCalled()
  })
})
