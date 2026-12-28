import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser, BookDetail, BookDetailFile, CoverMedium } from '@bookorbit/types'
import { toast } from 'vue-sonner'
import { api } from '@/lib/api'
import EditMetadataTab from '../EditMetadataTab.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: ref('en') }),
}))

vi.mock('vue-sonner', () => ({
  toast: { success: vi.fn<() => void>(), info: vi.fn<() => void>(), warning: vi.fn<() => void>(), error: vi.fn<() => void>() },
}))

vi.mock('@/lib/api', () => ({
  api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  setOnAuthFailure: vi.fn<(callback: () => void) => void>(),
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => true }),
}))

const reminderUser = ref<AuthUser>({ id: 7, settings: {} } as AuthUser)
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: reminderUser }) }))

const panel = {
  hasPending: ref(false),
  pendingMedia: ref<(CoverMedium | null)[]>([]),
  busy: ref(false),
  confirm: vi.fn<(media?: (CoverMedium | null)[]) => Promise<boolean>>(),
  setUrl: vi.fn<(url: string) => void>(),
  reset: vi.fn<() => void>(),
}

const CoverEditorPanelStub = defineComponent({
  name: 'CoverEditorPanel',
  props: ['book', 'lockedFields', 'disabled'],
  emits: ['coverChanged', 'toggleLock'],
  setup(_props, { expose }) {
    expose(panel)
    return {}
  },
  template: '<div data-test="cover-panel" />',
})

const MetadataSearchDrawerStub = defineComponent({
  name: 'MetadataSearchDrawer',
  props: ['book', 'lockedFields'],
  emits: ['close', 'apply'],
  template: '<div data-test="search-drawer" />',
})

function makeBook(overrides: Partial<BookDetail> = {}): BookDetail {
  return {
    id: 7,
    libraryId: 1,
    libraryName: 'Library',
    addedAt: '2024-01-01T00:00:00.000Z',
    updatedAt: null,
    status: 'present',
    title: 'Dune',
    subtitle: null,
    description: null,
    isbn10: null,
    isbn13: null,
    publisher: null,
    publishedDate: null,
    publishedYear: null,
    language: null,
    pageCount: null,
    seriesName: null,
    seriesIndex: null,
    seriesMemberships: [],
    rating: null,
    personalNote: null,
    personalNoteUpdatedAt: null,
    communityRatings: [],
    coverSource: 'extracted',
    coverMedia: ['ebook', 'audio'],
    covers: { ebook: null, audio: null },
    coverVersion: 'v',
    hardcoverEditionId: null,
    providerIds: {},
    authors: [],
    narrators: [],
    genres: [],
    tags: [],
    files: [],
    folderPath: '/books/Dune',
    lastWrittenAt: null,
    metadataScore: null,
    readStatus: null,
    audioMetadata: null,
    formatPriority: [],
    comicMetadata: null,
    customMetadata: [],
    lockedFields: [],
    collections: [],
    ...overrides,
  } as unknown as BookDetail
}

function makeFile(id: number, format: string, role: string): BookDetailFile {
  return {
    id,
    format,
    role,
    sizeBytes: 1,
    absolutePath: `/books/Dune/Dune.${format}`,
    createdAt: '2024-01-01T00:00:00.000Z',
    filename: `Dune.${format}`,
    durationSeconds: null,
  }
}

const IsbnCandidatesPopoverStub = defineComponent({
  name: 'IsbnCandidatesPopover',
  props: { bookId: Number, isbn13: String, isbn10: String, disabled: Boolean },
  emits: ['select'],
  template: '<div />',
})

function json(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as Response
}

function patchCalls() {
  return vi.mocked(api).mock.calls.filter(([, init]) => init?.method === 'PATCH')
}

function mountTab(book: BookDetail) {
  return mount(EditMetadataTab, {
    props: { book },
    global: {
      stubs: {
        CoverEditorPanel: CoverEditorPanelStub,
        MetadataSearchDrawer: MetadataSearchDrawerStub,
        MetadataSourceCard: true,
        MetadataFieldLabel: { props: ['field'], template: '<div :data-field="field"><slot name="action" /><slot /></div>' },
        IsbnCandidatesPopover: IsbnCandidatesPopoverStub,
        RichDescriptionEditor: true,
        SeriesMembershipEditor: true,
        ChipInput: true,
        InputWithSuggestions: true,
        WriteAndRenameResultPanel: true,
        Tooltip: { template: '<div><slot /></div>' },
        TooltipTrigger: { template: '<div><slot /></div>' },
        TooltipContent: { template: '<div><slot /></div>' },
      },
    },
  })
}

function saveButton(wrapper: ReturnType<typeof mountTab>) {
  return wrapper.findAll('button').find((button) => button.text().includes('common.save'))!
}

describe('EditMetadataTab cover tiles', () => {
  let savedBook: BookDetail

  beforeEach(() => {
    reminderUser.value = { id: 7, settings: {} } as AuthUser
    panel.hasPending.value = false
    panel.pendingMedia.value = []
    panel.busy.value = false
    panel.confirm.mockReset()
    panel.confirm.mockResolvedValue(true)
    panel.setUrl.mockReset()
    panel.reset.mockReset()
    savedBook = makeBook()
    vi.mocked(api).mockReset()
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') return json({ book: savedBook, write: null, libraryAutoWriteEnabled: false })
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
  })

  it('opens a popover listing only empty fields without opening metadata search', async () => {
    const wrapper = mountTab(makeBook({ publisher: 'Ace', publishedYear: 1965 }))
    document.body.append(wrapper.element)
    await flushPromises()

    const badge = wrapper.get('[aria-label="metadataReminders.missingCount"]')
    await badge.trigger('click')
    await flushPromises()

    const popover = document.querySelector('[data-slot="popover-content"]')!
    expect(popover).not.toBeNull()
    expect(Array.from(popover.querySelectorAll('li'), (item) => item.textContent)).toEqual([
      'metadataReminders.fields.language.label',
      'metadataReminders.fields.pageCount.label',
      'metadataReminders.fields.isbn.label',
      'metadataReminders.fields.genres.label',
      'metadataReminders.fields.tags.label',
      'metadataReminders.fields.description.label',
    ])
    expect(badge.attributes('aria-expanded')).toBe('true')
    expect(wrapper.findComponent(MetadataSearchDrawerStub).exists()).toBe(false)
    expect(vi.mocked(api).mock.calls.some(([url]) => String(url).includes('/metadata-fetch/stream'))).toBe(false)

    await wrapper.setProps({ book: makeBook({ publisher: 'Ace', publishedYear: 1965, language: 'en' }) })
    await flushPromises()
    expect(popover.textContent).not.toContain('metadataReminders.fields.language.label')
    wrapper.unmount()
  })

  it('enables Save when the only change is an unsaved cover', async () => {
    const wrapper = mountTab(makeBook())
    await flushPromises()
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()

    panel.hasPending.value = true
    panel.pendingMedia.value = ['audio']
    await flushPromises()

    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined()
  })

  it('warns when the save could not rename because another copy uses the folder', async () => {
    vi.mocked(toast.warning).mockClear()
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') {
        return json({
          book: savedBook,
          write: null,
          libraryAutoWriteEnabled: false,
          rename: { status: 'skipped', code: 'target_folder_has_copy', durationMs: 1 },
        })
      }
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
    const wrapper = mountTab(makeBook())
    await flushPromises()
    await wrapper.get('[data-field="isbn13"] input').setValue('9780306406157')
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(toast.warning).toHaveBeenCalledWith('book.detail.writeRename.copyInFolder', { duration: 10_000 })
  })

  it('applies preview ISBNs to the editor and saves them only after Save', async () => {
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (String(url).includes('/refresh-metadata?preview=true')) {
        return json({
          metadata: { isbn10: '0306406152', isbn13: '9780306406157' },
          diagnostics: { candidateProviders: ['google'], enabledUnreferencedProviders: [] },
        })
      }
      if (init?.method === 'PATCH') return json({ book: savedBook, write: null, libraryAutoWriteEnabled: false })
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
    const wrapper = mountTab(makeBook())
    await flushPromises()
    const autoFillButton = wrapper.findAll('button').find((button) => button.text().includes('book.detail.editMetadata.autoFill'))!
    await autoFillButton.trigger('click')
    await flushPromises()
    expect(patchCalls()).toHaveLength(0)
    expect((wrapper.get('[data-field="isbn10"] input').element as HTMLInputElement).value).toBe('0306406152')
    expect((wrapper.get('[data-field="isbn13"] input').element as HTMLInputElement).value).toBe('9780306406157')
    await saveButton(wrapper).trigger('click')
    await flushPromises()
    const body = JSON.parse(patchCalls()[0]![1]!.body as string)
    expect(body.metadata).toMatchObject({ isbn10: '0306406152', isbn13: '9780306406157' })
  })

  it('offers the series kind menu and keeps each kind through an auto-filled series', async () => {
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (String(url).includes('/refresh-metadata?preview=true')) {
        return json({
          metadata: {
            seriesName: 'Harbor of Lanterns',
            seriesIndex: '88',
            seriesMemberships: [
              { seriesName: 'Harbor of Lanterns', seriesIndex: '88' },
              { seriesName: 'Lantern Tales', seriesIndex: '1' },
            ],
          },
          diagnostics: { candidateProviders: ['google'], enabledUnreferencedProviders: [] },
        })
      }
      if (init?.method === 'PATCH') return json({ book: savedBook, write: null, libraryAutoWriteEnabled: false })
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
    const wrapper = mountTab(
      makeBook({
        seriesName: 'Harbor of Lanterns',
        seriesIndex: '87',
        seriesMemberships: [
          {
            seriesId: 3,
            seriesName: 'Harbor of Lanterns',
            seriesIndex: '87',
            unit: 'chapter',
            volumeIndex: null,
            displayOrder: 0,
            expectedBookCount: null,
          },
        ],
      }),
    )
    await flushPromises()

    expect(wrapper.findComponent({ name: 'SeriesMembershipEditor' }).props('unitEditable')).toBe(true)

    const autoFillButton = wrapper.findAll('button').find((button) => button.text().includes('book.detail.editMetadata.autoFill'))!
    await autoFillButton.trigger('click')
    await flushPromises()
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    const body = JSON.parse(patchCalls()[0]![1]!.body as string)
    expect(body.metadata.seriesMemberships).toEqual([
      { seriesName: 'Harbor of Lanterns', seriesIndex: '88', expectedBookCount: null, unit: 'chapter' },
      { seriesName: 'Lantern Tales', seriesIndex: '1', expectedBookCount: null, unit: null },
    ])
  })

  it('fills both ISBN fields from a printed ISBN and saves them only after Save', async () => {
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') return json({ book: savedBook, write: null, libraryAutoWriteEnabled: false })
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
    const wrapper = mountTab(makeBook({ isbn13: '9781635766264' }))
    await flushPromises()

    const picker = wrapper.getComponent(IsbnCandidatesPopoverStub)
    expect(picker.props()).toMatchObject({ bookId: 7, isbn13: '9781635766264' })
    picker.vm.$emit('select', { isbn13: '9780306406157', isbn10: '0306406152', edition: 'ebook', context: '' })
    await flushPromises()

    expect(patchCalls()).toHaveLength(0)
    expect((wrapper.get('[data-field="isbn13"] input').element as HTMLInputElement).value).toBe('9780306406157')
    expect((wrapper.get('[data-field="isbn10"] input').element as HTMLInputElement).value).toBe('0306406152')
    await saveButton(wrapper).trigger('click')
    await flushPromises()
    expect(JSON.parse(patchCalls()[0]![1]!.body as string).metadata).toMatchObject({ isbn10: '0306406152', isbn13: '9780306406157' })
  })

  it('leaves a locked ISBN field alone when a printed ISBN is chosen', async () => {
    vi.mocked(api).mockImplementation(async () => json([]))
    const wrapper = mountTab(makeBook({ isbn10: '1635766265', lockedFields: ['isbn10'] }))
    await flushPromises()

    wrapper.getComponent(IsbnCandidatesPopoverStub).vm.$emit('select', { isbn13: '9780306406157', isbn10: '0306406152', edition: null, context: '' })
    await flushPromises()

    expect((wrapper.get('[data-field="isbn13"] input').element as HTMLInputElement).value).toBe('9780306406157')
    expect((wrapper.get('[data-field="isbn10"] input').element as HTMLInputElement).value).toBe('1635766265')
  })

  it('renders a moved external provider only through its compatibility ID field', async () => {
    vi.mocked(api).mockImplementation(async (url) => {
      if (String(url).includes('/metadata-fetch/providers')) {
        return json([{ key: 'lubimyczytac', label: 'LubimyCzytac', identifiable: true, source: 'external' }])
      }
      return json({})
    })
    const wrapper = mountTab(makeBook({ providerIds: { lubimyczytac: '5212514/nie-zapomnij-nakarmic' } }))
    await flushPromises()

    expect(wrapper.get<HTMLInputElement>('#provider-id-lubimyczytacId').element.value).toBe('5212514/nie-zapomnij-nakarmic')
    expect(wrapper.find('#provider-id-external-lubimyczytac').exists()).toBe(false)
    expect(wrapper.text()).toContain('1/1')
  })

  // Issue #1624: identifiers pasted from Amazon carry hyphens and invisible characters.
  it('saves pasted identifiers cleaned instead of truncated', async () => {
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') return json({ book: savedBook, write: null, libraryAutoWriteEnabled: false })
      if (String(url).includes('/metadata-fetch/providers')) return json([{ key: 'amazon' }, { key: 'google' }, { key: 'audible' }])
      return json({})
    })
    const wrapper = mountTab(makeBook())
    await flushPromises()

    const isbn13 = wrapper.get<HTMLInputElement>('[data-field="isbn13"] input')
    const isbn10 = wrapper.get<HTMLInputElement>('[data-field="isbn10"] input')
    expect(isbn13.attributes('maxlength')).toBeUndefined()
    expect(isbn10.attributes('maxlength')).toBeUndefined()

    await isbn13.setValue('978-3426226223')
    await isbn10.setValue('\u200B0-8044-2957-x')
    await wrapper.get('#provider-id-amazonId').setValue('\u200BB00X47ZVXM')
    await wrapper.get('#provider-id-audibleId').setValue(' b002v0qk4c ')
    await wrapper.get('#provider-id-googleBooksId').setValue('zyTC-Al_FPjgYC\u200E')

    expect(isbn13.element.value).toBe('9783426226223')
    expect(isbn10.element.value).toBe('080442957X')

    await saveButton(wrapper).trigger('click')
    await flushPromises()
    const body = JSON.parse(patchCalls()[0]![1]!.body as string)
    expect(body.metadata).toMatchObject({
      isbn13: '9783426226223',
      isbn10: '080442957X',
      amazonId: 'B00X47ZVXM',
      audibleId: 'B002V0QK4C',
      googleBooksId: 'zyTC-Al_FPjgYC',
    })
  })

  it('warns when auto-fill used saved results for a provider that was unavailable', async () => {
    vi.mocked(toast.warning).mockClear()
    vi.mocked(api).mockImplementation(async (url) => {
      if (String(url).includes('/refresh-metadata?preview=true')) {
        return json({
          metadata: { isbn13: '9780306406157' },
          diagnostics: {
            candidateProviders: ['google'],
            enabledUnreferencedProviders: [],
            cacheServedProviders: [
              { provider: 'google', source: 'fallback', stale: true, cachedAt: '2026-10-01T00:00:00.000Z' },
              { provider: 'amazon', source: 'cache', stale: false, cachedAt: '2026-10-02T00:00:00.000Z' },
            ],
          },
        })
      }
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
    const wrapper = mountTab(makeBook())
    await flushPromises()
    await wrapper.get('[aria-label="book.detail.editMetadata.autoFill"]').trigger('click')
    await flushPromises()

    expect(toast.warning).toHaveBeenCalledTimes(1)
    const [message] = vi.mocked(toast.warning).mock.calls[0]!
    expect(String(message)).toContain('Google Books')
    expect(String(message)).not.toContain('Amazon')
  })

  it.each(['isbn10', 'isbn13'] as const)('preserves the %s lock when applying preview ISBNs', async (lockedField) => {
    vi.mocked(api).mockImplementation(async (url) => {
      if (String(url).includes('/refresh-metadata?preview=true')) {
        return json({
          metadata: { isbn10: '0306406152', isbn13: '9780306406157' },
          diagnostics: { candidateProviders: ['google'], enabledUnreferencedProviders: [] },
        })
      }
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
    const wrapper = mountTab(makeBook({ lockedFields: [lockedField] }))
    await flushPromises()
    await wrapper.get('[aria-label="book.detail.editMetadata.autoFill"]').trigger('click')
    await flushPromises()
    expect((wrapper.get(`[data-field="${lockedField}"] input`).element as HTMLInputElement).value).toBe('')
    const unlockedField = lockedField === 'isbn10' ? 'isbn13' : 'isbn10'
    expect((wrapper.get(`[data-field="${unlockedField}"] input`).element as HTMLInputElement).value).toBe(
      unlockedField === 'isbn10' ? '0306406152' : '9780306406157',
    )
  })

  it('opens reminder preferences from the popover without leaving the unsaved book form', async () => {
    const wrapper = mountTab(makeBook())
    document.body.append(wrapper.element)
    await flushPromises()
    await wrapper.get('[data-field="title"] input').setValue('Unsaved title')
    await wrapper.get('[aria-label="metadataReminders.missingCount"]').trigger('click')
    await flushPromises()
    const customize = document.querySelector<HTMLButtonElement>('[data-slot="popover-content"] button')!
    customize.click()
    await flushPromises()
    const sheet = document.querySelector('[data-slot="sheet-content"]')!
    expect(sheet).not.toBeNull()
    expect(sheet.textContent).toContain('metadataReminders.title')
    expect(patchCalls()).toHaveLength(0)
    expect((wrapper.get('[data-field="title"] input').element as HTMLInputElement).value).toBe('Unsaved title')
    wrapper.unmount()
  })

  it('hides reminders when the only absent identifier is ISBN-10', async () => {
    const wrapper = mountTab(
      makeBook({
        isbn13: '9780593419113',
        publisher: 'Penguin',
        publishedDate: '2023-04-25',
        language: 'en',
        pageCount: 272,
        genres: ['Cooking'],
        tags: ['Food'],
        description: 'A cookbook',
      }),
    )
    await flushPromises()
    expect(wrapper.find('[aria-label="metadataReminders.missingCount"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('returns focus to the editor when preferences remove the badge that opened the sheet', async () => {
    reminderUser.value.settings.metadataReminderPreferences = { fields: ['isbn'] }
    const wrapper = mountTab(makeBook())
    document.body.append(wrapper.element)
    await flushPromises()
    await wrapper.get('[aria-label="metadataReminders.missingCount"]').trigger('click')
    await flushPromises()
    document.querySelector<HTMLButtonElement>('[data-slot="popover-content"] button')!.click()
    await flushPromises()
    document.querySelector<HTMLInputElement>('[data-slot="sheet-content"] input[value="isbn"]')!.click()
    await flushPromises()
    expect(wrapper.find('[aria-label="metadataReminders.missingCount"]').exists()).toBe(false)
    document.querySelector<HTMLButtonElement>('[data-slot="sheet-content"] [data-slot="sheet-footer"] button')!.click()
    await flushPromises()
    expect(document.activeElement?.getAttribute('tabindex')).toBe('-1')
    expect(wrapper.element.contains(document.activeElement)).toBe(true)
    wrapper.unmount()
  })

  it('does not save the form when a cover fails to save', async () => {
    const wrapper = mountTab(makeBook())
    await flushPromises()
    panel.hasPending.value = true
    panel.pendingMedia.value = ['ebook', 'audio']
    panel.confirm.mockResolvedValue(false)
    await flushPromises()

    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(panel.confirm).toHaveBeenCalledWith(['ebook', 'audio'])
    expect(patchCalls()).toHaveLength(0)
  })

  it('writes a cover whose slot the form unlocks only after the form save', async () => {
    const wrapper = mountTab(makeBook({ lockedFields: ['audioCover'] }))
    await flushPromises()
    wrapper.getComponent(CoverEditorPanelStub).vm.$emit('toggleLock', 'audioCover')
    panel.hasPending.value = true
    panel.pendingMedia.value = ['ebook', 'audio']
    savedBook = makeBook({ lockedFields: [] })
    await flushPromises()

    const order: string[] = []
    panel.confirm.mockImplementation(async (media) => {
      order.push(`covers:${(media ?? []).join(',')}`)
      return true
    })
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') {
        order.push('form')
        return json({ book: savedBook, write: null, libraryAutoWriteEnabled: false })
      }
      return json([])
    })

    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(order).toEqual(['covers:ebook', 'form', 'covers:audio'])
    expect(JSON.parse(String(patchCalls()[0]![1]!.body)).lockedFields).toEqual([])
  })

  it('writes a cover staged while its locked slot was opened here, then locks the slot again', async () => {
    const wrapper = mountTab(makeBook({ lockedFields: ['title', 'audioCover'] }))
    await flushPromises()
    const coverPanelStub = wrapper.getComponent(CoverEditorPanelStub)
    coverPanelStub.vm.$emit('toggleLock', 'audioCover')
    await flushPromises()
    panel.hasPending.value = true
    panel.pendingMedia.value = ['audio']
    coverPanelStub.vm.$emit('toggleLock', 'audioCover')
    await flushPromises()

    const order: string[] = []
    panel.confirm.mockImplementation(async (media) => {
      if (!media?.length) return true
      order.push(`covers:${media.join(',')}`)
      coverPanelStub.vm.$emit('coverChanged', 'audio')
      return true
    })
    const relockedBook = makeBook({ lockedFields: ['title', 'audioCover'] })
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method !== 'PATCH') return json([])
      const lockedFields = JSON.parse(String(init.body)).lockedFields
      if (String(url).endsWith('/metadata-locks')) {
        order.push(`locks:${lockedFields.join(',')}`)
        return json(relockedBook)
      }
      order.push(`form:${lockedFields.join(',')}`)
      return json({ book: makeBook({ lockedFields: ['title'] }), write: null, libraryAutoWriteEnabled: false })
    })

    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(order).toEqual(['form:title', 'covers:audio', 'locks:title,audioCover'])
    expect(wrapper.emitted('saved')!.at(-1)).toEqual([relockedBook])
    expect(wrapper.emitted('coverChanged')).toEqual([['audio']])
    expect(coverPanelStub.props('lockedFields')).toEqual(['title', 'audioCover'])
  })

  it('locks the slot again when the cover staged in it fails to save', async () => {
    const wrapper = mountTab(makeBook({ lockedFields: ['audioCover'] }))
    await flushPromises()
    const coverPanelStub = wrapper.getComponent(CoverEditorPanelStub)
    coverPanelStub.vm.$emit('toggleLock', 'audioCover')
    await flushPromises()
    panel.hasPending.value = true
    panel.pendingMedia.value = ['audio']
    coverPanelStub.vm.$emit('toggleLock', 'audioCover')
    await flushPromises()
    panel.confirm.mockImplementation(async (media) => !media?.length)
    savedBook = makeBook({ lockedFields: [] })

    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(panel.confirm).toHaveBeenLastCalledWith(['audio'])
    expect(patchCalls().map(([url, init]) => [String(url).split('/').at(-1), JSON.parse(String(init!.body)).lockedFields])).toEqual([
      ['metadata-and-locks', []],
      ['metadata-locks', ['audioCover']],
    ])
  })

  it('clears the unsaved covers with the rest of the form', async () => {
    const wrapper = mountTab(makeBook())
    await flushPromises()
    panel.hasPending.value = true
    await flushPromises()

    await wrapper.get('[aria-label="common.cancel"]').trigger('click')

    expect(panel.reset).toHaveBeenCalledTimes(1)
  })

  it('passes each tile lock from the form, and toggles the one a tile asks for', async () => {
    const wrapper = mountTab(makeBook({ lockedFields: ['cover'] }))
    await flushPromises()

    expect(wrapper.getComponent(CoverEditorPanelStub).props('lockedFields')).toEqual(['cover'])
    wrapper.getComponent(CoverEditorPanelStub).vm.$emit('toggleLock', 'audioCover')
    await flushPromises()

    expect(wrapper.getComponent(CoverEditorPanelStub).props('lockedFields')).toEqual(['cover', 'audioCover'])
  })

  it('checks the audiobook cover lock before applying a searched cover to a book without an ebook', async () => {
    const wrapper = mountTab(makeBook({ coverMedia: ['audio'], lockedFields: ['audioCover'] }))
    await flushPromises()
    await wrapper.get('[aria-label="common.search"]').trigger('click')

    wrapper.getComponent(MetadataSearchDrawerStub).vm.$emit('apply', { formPatch: {}, coverUrl: 'https://example.com/square.jpg' })
    await flushPromises()

    expect(panel.setUrl).not.toHaveBeenCalled()
  })

  it('applies a searched cover to the panel when its slot is unlocked', async () => {
    const wrapper = mountTab(makeBook({ lockedFields: ['audioCover'] }))
    await flushPromises()
    await wrapper.get('[aria-label="common.search"]').trigger('click')

    wrapper.getComponent(MetadataSearchDrawerStub).vm.$emit('apply', { formPatch: {}, coverUrl: 'https://example.com/portrait.jpg' })
    await flushPromises()

    expect(panel.setUrl).toHaveBeenCalledWith('https://example.com/portrait.jpg', 'ebook')
  })

  it('stages each searched cover on its own tile, skipping a locked one', async () => {
    const wrapper = mountTab(makeBook({ coverMedia: ['ebook', 'audio'], lockedFields: ['cover'] }))
    await flushPromises()
    await wrapper.get('[aria-label="common.search"]').trigger('click')

    wrapper
      .getComponent(MetadataSearchDrawerStub)
      .vm.$emit('apply', { formPatch: {}, coverUrl: 'https://example.com/portrait.jpg', audioCoverUrl: 'https://example.com/square.jpg' })
    await flushPromises()

    expect(panel.setUrl).toHaveBeenCalledTimes(1)
    expect(panel.setUrl).toHaveBeenCalledWith('https://example.com/square.jpg', 'audio')
  })

  it('reports a cover change with its medium', async () => {
    const wrapper = mountTab(makeBook())
    await flushPromises()

    wrapper.getComponent(CoverEditorPanelStub).vm.$emit('coverChanged', 'audio')

    expect(wrapper.emitted('coverChanged')).toEqual([['audio']])
  })
})

describe('EditMetadataTab comic details', () => {
  const issueNumberInput = '[data-field="comicIssueNumber"] input'
  const volumeInput = '[data-field="comicVolumeName"] input'
  let savedBook: BookDetail

  beforeEach(() => {
    panel.hasPending.value = false
    panel.pendingMedia.value = []
    panel.busy.value = false
    panel.confirm.mockResolvedValue(true)
    savedBook = makeBook()
    vi.mocked(api).mockReset()
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') return json({ book: savedBook, write: null, libraryAutoWriteEnabled: false })
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
  })

  it.each(['pdf', 'epub'])('loads and clears existing comic metadata on a %s', async (format) => {
    const files = [makeFile(1, format, 'primary')]
    const wrapper = mountTab(makeBook({ files, comicMetadata: { issueNumber: '7', volumeName: 'Signal City', pencillers: ['Mara Chen'] } }))
    await flushPromises()
    const issueNumber = wrapper.get<HTMLInputElement>(issueNumberInput)
    const volume = wrapper.get<HTMLInputElement>(volumeInput)
    expect(issueNumber.element.value).toBe('7')
    expect(volume.element.value).toBe('Signal City')
    const pencillers = wrapper.get('[data-field="comicPencillers"]').getComponent({ name: 'ChipInput' })
    expect(pencillers.props('modelValue')).toEqual(['Mara Chen'])

    await issueNumber.setValue('')
    await volume.setValue('')
    pencillers.vm.$emit('update:modelValue', [])
    await flushPromises()
    expect(wrapper.find(issueNumberInput).exists()).toBe(true)

    savedBook = makeBook({ files, comicMetadata: { pencillers: [] } })
    await saveButton(wrapper).trigger('click')
    await flushPromises()
    expect(patchCalls()).toHaveLength(1)
    const body = JSON.parse(patchCalls()[0]![1]!.body as string)
    expect(body.metadata).toEqual({ comicMetadata: { issueNumber: null, volumeName: null, pencillers: [] } })
    await wrapper.setProps({ book: savedBook })
    expect(wrapper.find(issueNumberInput).exists()).toBe(false)
  })

  it('shows staged provider metadata before save and hides it after resetting the draft', async () => {
    const wrapper = mountTab(makeBook({ files: [makeFile(1, 'pdf', 'primary')] }))
    await flushPromises()
    expect(wrapper.find(issueNumberInput).exists()).toBe(false)
    await wrapper.get('[aria-label="common.search"]').trigger('click')
    const drawer = wrapper.getComponent(MetadataSearchDrawerStub)
    drawer.vm.$emit('apply', { formPatch: { comicMetadata: { pencillers: ['Mara Chen'] } } })
    drawer.vm.$emit('close')
    await flushPromises()
    expect(wrapper.get('[data-field="comicPencillers"]').getComponent({ name: 'ChipInput' }).props('modelValue')).toEqual(['Mara Chen'])
    expect(patchCalls()).toHaveLength(0)

    await wrapper.get('[aria-label="common.cancel"]').trigger('click')
    expect(wrapper.find(issueNumberInput).exists()).toBe(false)
  })

  it('shows comic details for a comic archive with no stored metadata', async () => {
    const wrapper = mountTab(makeBook({ files: [makeFile(1, 'cbz', 'primary')] }))
    await flushPromises()
    expect(wrapper.get<HTMLInputElement>(issueNumberInput).element.value).toBe('')
  })

  it('hides empty comic metadata on an EPUB even if a row was previously saved', async () => {
    const wrapper = mountTab(makeBook({ files: [makeFile(1, 'epub', 'primary')], comicMetadata: { issueNumber: '', pencillers: [] } }))
    await flushPromises()
    expect(wrapper.find(issueNumberInput).exists()).toBe(false)
  })
})

describe('EditMetadataTab audiobook fields', () => {
  const AUDIO_FIELDS = ['narrators', 'durationSeconds', 'abridged']

  function renderedAudioFields(wrapper: ReturnType<typeof mountTab>) {
    return AUDIO_FIELDS.filter((field) => wrapper.find(`[data-field="${field}"]`).exists())
  }

  beforeEach(() => {
    vi.mocked(api).mockReset()
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') return json({ book: makeBook(), write: null, libraryAutoWriteEnabled: false })
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
  })

  // Issue #2073: a folder holding both an ebook and an audiobook hid the narrator field.
  it('shows the audiobook fields when the audiobook is not the primary file', async () => {
    const wrapper = mountTab(
      makeBook({
        files: [makeFile(1, 'epub', 'primary'), makeFile(2, 'm4b', 'content')],
        audioMetadata: { narrators: [{ id: 3, name: 'Scott Brick' }], durationSeconds: 3600, abridged: false, chapters: null },
      } as Partial<BookDetail>),
    )
    await flushPromises()

    expect(renderedAudioFields(wrapper)).toEqual(AUDIO_FIELDS)
  })

  it('saves narrators edited on a book whose primary file is an ebook', async () => {
    const wrapper = mountTab(makeBook({ files: [makeFile(1, 'epub', 'primary'), makeFile(2, 'm4b', 'content')] } as Partial<BookDetail>))
    await flushPromises()

    wrapper.get('[data-field="narrators"]').getComponent({ name: 'ChipInput' }).vm.$emit('update:modelValue', ['Simon Vance'])
    await flushPromises()
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    const body = JSON.parse(patchCalls()[0]![1]!.body as string)
    expect(body.metadata.audioMetadata).toEqual({ narrators: ['Simon Vance'] })
  })

  it('shows the audiobook fields for an audiobook-only book', async () => {
    const wrapper = mountTab(makeBook({ files: [makeFile(1, 'm4b', 'primary')] } as Partial<BookDetail>))
    await flushPromises()

    expect(renderedAudioFields(wrapper)).toEqual(AUDIO_FIELDS)
  })

  it('hides the audiobook fields for an ebook-only book', async () => {
    const wrapper = mountTab(makeBook({ files: [makeFile(1, 'epub', 'primary')] } as Partial<BookDetail>))
    await flushPromises()

    expect(renderedAudioFields(wrapper)).toEqual([])
  })
})

describe('EditMetadataTab edition fields', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset()
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') return json({ book: makeBook(), write: null, libraryAutoWriteEnabled: false })
      if (String(url).includes('/metadata-fetch/providers')) return json([])
      return json({})
    })
  })

  function fieldOrder(wrapper: ReturnType<typeof mountTab>): string[] {
    return wrapper.findAll('[data-field]').map((node) => node.attributes('data-field')!)
  }

  it('puts Edition name under Publisher and First published on its own row after Year and Page Count', async () => {
    const wrapper = mountTab(makeBook())
    await flushPromises()

    const order = fieldOrder(wrapper)
    expect(order[order.indexOf('publisher') + 1]).toBe('editionName')
    expect(order.slice(order.indexOf('pageCount') - 1, order.indexOf('pageCount') + 2)).toEqual([
      'publishedYear',
      'pageCount',
      'originalPublishedYear',
    ])
    expect(wrapper.get('[data-field="originalPublishedYear"]').classes()).toContain('col-span-2')
    expect(wrapper.get('[data-field="editionName"] input').attributes('placeholder')).toBe('book.detail.editMetadata.editionNamePlaceholder')
  })

  it('saves a first published year without clearing the published date', async () => {
    const wrapper = mountTab(makeBook({ publishedDate: '2019-05-01', publishedYear: 2019, editionName: null, originalPublishedYear: null }))
    await flushPromises()

    await wrapper.get('[data-field="originalPublishedYear"] input').setValue('1965')
    await wrapper.get('[data-field="editionName"] input').setValue('Full Cast')
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    const body = JSON.parse(patchCalls()[0]![1]!.body as string)
    expect(body.metadata).toEqual({ editionName: 'Full Cast', originalPublishedYear: 1965 })
  })

  it('saves a first published year from before year 1000 and lets the box take one', async () => {
    const wrapper = mountTab(makeBook({ originalPublishedYear: null }))
    await flushPromises()

    const input = wrapper.get<HTMLInputElement>('[data-field="originalPublishedYear"] input')
    expect(input.attributes('min')).toBe('1')
    expect(input.attributes('max')).toBe('2200')

    await input.setValue('200')
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(JSON.parse(patchCalls()[0]![1]!.body as string).metadata).toEqual({ originalPublishedYear: 200 })
  })

  it('shows one issue date for a magazine issue in place of a day and a year, and saves only that', async () => {
    const issue = {
      date: '1930-12-01',
      precision: 'month',
      endDate: null,
      number: '57',
      numberEnd: null,
      volume: null,
      label: null,
      special: false,
    } as const
    const wrapper = mountTab(makeBook({ publishedDate: '1930-12-01', publishedYear: 1930, issue }))
    await flushPromises()

    // Under the year's lock, which is what keeps a scan from changing an issue's date.
    let input = wrapper.get<HTMLInputElement>('[data-field="publishedYear"] input')
    expect(wrapper.findAll('[data-field="publishedYear"] input')).toHaveLength(1)
    expect(fieldOrder(wrapper)).not.toContain('publishedDate')
    expect(input.element.value).toBe('December 1930')

    await input.setValue('not a date')
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined()
    await wrapper.get('[aria-label="common.cancel"]').trigger('click')
    input = wrapper.get<HTMLInputElement>('[data-field="publishedYear"] input')
    expect(input.element.value).toBe('December 1930')

    await input.setValue('Mar 12, 1927')
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    const body = JSON.parse(patchCalls()[0]![1]!.body as string)
    expect(body.metadata).toEqual({ issueDate: { date: '1927-03-12', precision: 'day', endDate: null } })
  })

  it('clears the first published year when the box is emptied', async () => {
    const wrapper = mountTab(makeBook({ originalPublishedYear: 1965 }))
    await flushPromises()

    await wrapper.get('[data-field="originalPublishedYear"] input').setValue('')
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(JSON.parse(patchCalls()[0]![1]!.body as string).metadata).toEqual({ originalPublishedYear: null })
  })
})
