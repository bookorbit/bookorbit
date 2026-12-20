import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref, type Ref } from 'vue'
import { Permission, type BookRequestLibrarySetup, type BookRequestMediaKind } from '@bookorbit/types'

interface TestLibrary {
  id: number
  name: string
  folders: { id: number; path: string }[]
  allowedFormats?: string[]
  readOnly?: boolean
}

const state = vi.hoisted(
  () =>
    ({
      api: vi.fn<(url: string, options?: RequestInit) => Promise<unknown>>(),
      toastError: vi.fn<(message: string) => void>(),
      permissions: [] as string[],
      setups: [] as unknown[],
      saves: [] as unknown[],
      failSave: false,
      defaults: {} as Record<string, unknown>,
    }) as unknown as {
      api: ReturnType<typeof vi.fn>
      toastError: ReturnType<typeof vi.fn>
      permissions: string[]
      setups: BookRequestLibrarySetup[]
      saves: BookRequestLibrarySetup[][]
      failSave: boolean
      defaults: Record<string, unknown>
      libraries: Ref<TestLibrary[]>
    },
)

vi.mock('@/lib/api', () => ({ api: state.api }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<() => void>(), error: state.toastError } }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (permission: string) => state.permissions.includes(permission) }),
}))
vi.mock('@/features/library/composables/useLibraries', async () => {
  const { ref: make } = await import('vue')
  state.libraries = make([])
  return { useLibraries: () => ({ libraries: state.libraries, fetchLibraries: async () => {} }) }
})

import { i18n } from '@/i18n'
import { resetRequestPreferences } from '../composables/useRequestDestinationDefault'
import { useRequestForm, type RequestForm } from '../composables/useRequestForm'

const library = (id: number, name: string, extra: Partial<TestLibrary> = {}): TestLibrary => ({
  id,
  name,
  folders: [{ id: id * 10, path: `/${name}` }],
  ...extra,
})
const COOKBOOKS = library(1, 'Cookbooks')
const AUDIOBOOKS = library(2, 'Audiobooks')
const INTAKE = library(3, 'Intake')
const EBOOKS_ONLY = library(4, 'Reference', { allowedFormats: ['epub', 'pdf'] })

async function open(): Promise<RequestForm> {
  let form!: RequestForm
  mount(
    defineComponent({
      setup() {
        form = useRequestForm({ mediaKind: ref<BookRequestMediaKind>('ebook'), pairMode: ref(false) })
        return () => null
      },
    }),
  )
  await form.load()
  return form
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  resetRequestPreferences()
  state.toastError.mockClear()
  state.permissions = [Permission.BookRequestAccess]
  state.setups = []
  state.saves = []
  state.failSave = false
  state.defaults = {}
  state.libraries.value = [COOKBOOKS, AUDIOBOOKS, INTAKE, EBOOKS_ONLY]
  state.api.mockReset().mockImplementation(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/default-destinations')) return { ok: true, json: async () => state.defaults }
    if (options?.method !== 'PUT') return { ok: true, json: async () => ({ settings: { defaultLanguage: 'en', librarySetups: state.setups } }) }
    if (state.failSave) return { ok: false }
    state.setups = (JSON.parse(String(options.body)) as { settings: { librarySetups: BookRequestLibrarySetup[] } }).settings.librarySetups
    state.saves.push(state.setups)
    return { ok: true }
  })
})

describe('where a request starts', () => {
  it('uses the only library there is, with its setup', async () => {
    state.libraries.value = [AUDIOBOOKS, library(9, 'Archive', { readOnly: true })]
    state.setups = [{ libraryId: 2, media: 'both', preferredFormats: { audiobook: ['m4b'] } }]
    const form = await open()
    form.start({ choice: 'ebook' })
    expect(form.destination.value?.name).toBe('Audiobooks')
    expect(form.choice.value).toBe('pair')
    expect(form.preferredFormats.value.audiobook).toEqual(['m4b'])
  })

  it('uses the library a book was suggested from only when there is a setup for it', async () => {
    state.defaults = { audiobook: { libraryId: 3, libraryName: 'Intake', folderId: null } }
    state.setups = [{ libraryId: 1, media: 'ebook' }]
    const form = await open()
    form.start({ choice: 'audiobook', libraryId: 1 })
    expect([form.destination.value?.name, form.choice.value]).toEqual(['Cookbooks', 'ebook'])

    form.start({ choice: 'audiobook', libraryId: 2 })
    expect([form.destination.value?.name, form.choice.value]).toEqual(['Intake', 'audiobook'])
    expect(form.destination.value?.isDefault).toBe(true)
    expect(form.targetLibraryId.value).toBeNull()
  })

  it('keeps a format asked for by name, whatever the setup says', async () => {
    state.libraries.value = [COOKBOOKS, AUDIOBOOKS, EBOOKS_ONLY]
    state.setups = [
      { libraryId: 1, media: 'ebook' },
      { libraryId: 2, media: 'both' },
      { libraryId: 4, media: 'ebook', preferredFormats: { ebook: ['epub'] } },
    ]
    const form = await open()
    form.start({ choice: 'audiobook', libraryId: 1, choiceGiven: true })
    expect([form.destination.value?.name, form.choice.value]).toEqual(['Cookbooks', 'audiobook'])
    expect(form.offersRemember.value).toBe(false)
    form.start({ choice: 'audiobook', libraryId: 2, choiceGiven: true })
    expect([form.destination.value?.name, form.choice.value]).toEqual(['Audiobooks', 'pair'])
    form.start({ choice: 'audiobook', libraryId: 4, choiceGiven: true })
    expect([form.destination.value, form.choice.value]).toEqual([null, 'audiobook'])
  })

  it('applies a setup of the operator default, and asks when nothing names a library', async () => {
    state.defaults = { ebook: { libraryId: 3, libraryName: 'Intake', folderId: null } }
    state.setups = [{ libraryId: 3, media: 'both' }]
    const form = await open()
    form.start({ choice: 'ebook' })
    expect([form.targetLibraryId.value, form.choice.value]).toEqual([3, 'pair'])
    form.start({ choice: 'audiobook' })
    expect(form.destination.value).toBeNull()
  })

  it('ignores a setup for a library this person can no longer open', async () => {
    state.setups = [{ libraryId: 99, media: 'both' }]
    const form = await open()
    form.start({ choice: 'ebook', libraryId: 99 })
    expect([form.destination.value, form.choice.value]).toEqual([null, 'ebook'])
  })
})

describe('changing the library or the format', () => {
  it('brings a setup with the library, and leaves the format alone without one', async () => {
    state.setups = [{ libraryId: 2, media: 'both' }]
    const form = await open()
    form.start({ choice: 'ebook' })
    form.chooseLibrary(2)
    expect(form.choice.value).toBe('pair')
    form.chooseLibrary(1)
    expect(form.choice.value).toBe('pair')
    form.chooseFormat('audiobook')
    form.chooseLibrary(3)
    expect(form.choice.value).toBe('audiobook')
  })

  it('moves to the one medium a library lets in and refuses the others', async () => {
    const form = await open()
    form.start({ choice: 'pair' })
    form.chooseLibrary(4)
    expect([form.choice.value, form.onlyMedium.value]).toEqual(['ebook', 'ebook'])
    form.chooseFormat('audiobook')
    expect(form.choice.value).toBe('ebook')
    expect(form.offersRemember.value).toBe(false)
  })

  it('does not follow a setup its library has since stopped taking', async () => {
    state.setups = [{ libraryId: 4, media: 'audiobook' }]
    const form = await open()
    form.start({ choice: 'pair' })
    form.chooseLibrary(4)
    expect(form.choice.value).toBe('ebook')
  })

  it('keeps the audiobook of a pair with its e-book until it is sent elsewhere', async () => {
    const form = await open()
    form.start({ choice: 'pair' })
    form.chooseLibrary(1)
    expect(form.audioTargetLibraryId.value).toBe(1)
    form.chooseAudioLibrary(2)
    expect([form.targetLibraryId.value, form.audioTargetLibraryId.value, form.pairLanding.value?.kind]).toEqual([1, 2, 'apart'])
    form.chooseAudioLibrary(undefined)
    expect(form.audioTargetLibraryId.value).toBe(1)
  })

  it('sends the audiobook where the setup says, and beside its e-book once that library is gone', async () => {
    state.setups = [{ libraryId: 1, media: 'both', audiobookLibraryId: 2 }]
    const form = await open()
    form.start({ choice: 'ebook', libraryId: 1 })
    expect(form.audioTargetLibraryId.value).toBe(2)
    state.libraries.value = [COOKBOOKS, INTAKE]
    form.start({ choice: 'ebook', libraryId: 1 })
    expect(form.audioTargetLibraryId.value).toBe(1)
    expect(form.matchesSetup.value).toBe(true)
  })
})

describe('remembering a setup', () => {
  it('is offered only after a choice by hand, and saved only when asked', async () => {
    const form = await open()
    form.start({ choice: 'ebook' })
    expect(form.offersRemember.value).toBe(false)
    form.chooseLibrary(1)
    expect(form.offersRemember.value).toBe(true)
    expect(state.saves).toEqual([])
    await form.remember()
    expect(state.saves).toEqual([[{ libraryId: 1, media: 'ebook' }]])
    expect([form.justRemembered.value, form.offersRemember.value]).toEqual([true, false])
  })

  it('undoes back to what was there before', async () => {
    state.setups = [{ libraryId: 1, media: 'ebook' }]
    const form = await open()
    form.start({ choice: 'ebook', libraryId: 1 })
    form.chooseFormat('pair')
    await form.remember()
    expect(state.saves.at(-1)).toEqual([{ libraryId: 1, media: 'both' }])
    await form.undoRemember()
    expect(state.saves.at(-1)).toEqual([{ libraryId: 1, media: 'ebook' }])
    expect([form.justRemembered.value, form.choice.value]).toEqual([false, 'pair'])
  })

  it('keeps a setup saved somewhere else since this form opened', async () => {
    const form = await open()
    form.start({ choice: 'ebook' })
    form.chooseLibrary(1)
    state.setups = [{ libraryId: 2, media: 'both' }]
    await form.remember()
    expect(state.saves.at(-1)).toEqual([
      { libraryId: 2, media: 'both' },
      { libraryId: 1, media: 'ebook' },
    ])
  })

  it('forgets one library and keeps the rest', async () => {
    state.setups = [
      { libraryId: 1, media: 'ebook' },
      { libraryId: 2, media: 'both' },
    ]
    const form = await open()
    form.start({ choice: 'ebook', libraryId: 1 })
    await form.forget()
    expect(state.saves).toEqual([[{ libraryId: 2, media: 'both' }]])
    expect([form.savedSetup.value, form.offersRemember.value]).toEqual([null, false])
  })

  it('says so when saving fails, and goes back to offering it', async () => {
    const form = await open()
    form.start({ choice: 'ebook' })
    form.chooseLibrary(1)
    state.failSave = true
    await form.remember()
    await flushPromises()
    expect(state.toastError).toHaveBeenCalledWith('Could not save this setup')
    expect([form.justRemembered.value, form.offersRemember.value]).toEqual([false, true])
  })
})
