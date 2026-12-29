import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission, type Library } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { dropOf, folderEntry } from '@/lib/__tests__/helpers/epub-folder'
import { formatBytes } from '@/lib/formatting'
import { PackagedEpub } from '@/lib/packaged-epub'
import BookUploadModal from '../BookUploadModal.vue'
import { makeLibrary as makeLibraryFixture } from '../../test/fixtures'
import type { FileUploadItem } from '../../composables/useBookUpload'

const libraries = ref<Library[]>([])
const loaded = ref(true)
const loading = ref(false)
const error = ref<string | null>(null)
const fetchLibraries = vi.fn<() => Promise<void>>()
const startUpload = vi.fn<(...args: unknown[]) => Promise<void>>()
const startDockUpload = vi.fn<(libraryId: number) => Promise<void>>()
const applyAllowedFormats = vi.fn<(formats: readonly string[]) => void>()
const files = ref<FileUploadItem[]>([])
const addFiles = vi.fn<(files: File[]) => void>()
const { dockTargetsMock, permissions } = vi.hoisted(() => ({
  dockTargetsMock: vi.fn<() => Promise<{ dockId: number; libraryId: number; libraryName: string; allowedFormats: string[] }[]>>(),
  permissions: { dockAccess: false },
}))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 12 }) }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) =>
      permission === Permission.LibraryUpload || (permission === Permission.BookDockAccess && permissions.dockAccess),
    isSuperuser: ref(false),
  }),
}))
vi.mock('@/features/book-dock/api/book-dock.api', () => ({ fetchDockUploadTargets: dockTargetsMock }))
vi.mock('../../composables/useLibraries', () => ({
  useLibraries: () => ({ libraries, loaded, loading, error, fetchLibraries, refreshLibraries: vi.fn<() => Promise<void>>() }),
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn<(to: unknown) => void>() }) }))
vi.mock('@/features/settings/composables/useAppInfo', () => ({ useAppInfo: () => ({ maxUploadSizeMb: ref(500) }) }))
vi.mock('../../composables/useLibraryUploadEvents', () => ({ emitLibraryUploadCompleted: vi.fn<(event: unknown) => void>() }))
vi.mock('../../composables/useBookUpload', () => ({
  SUPPORTED_FORMATS: ['epub'],
  SUPPORTED_FORMATS_ACCEPT: '.epub',
  useBookUpload: () => ({
    files,
    pendingCount: computed(() => files.value.filter((file) => file.status === 'pending').length),
    isUploading: ref(false),
    doneCount: ref(0),
    errorCount: ref(0),
    uploadedBookIds: ref([]),
    addFiles,
    removeFile: vi.fn<(id: string) => void>(),
    retryFile: vi.fn<(id: string) => void>(),
    reset: vi.fn<() => void>(),
    applyAllowedFormats,
    startUpload,
    startDockUpload,
  }),
}))
let wrapper: VueWrapper
function makeLibrary(overrides?: Partial<Library>) {
  return makeLibraryFixture({ accessLevel: 'editor', ...overrides })
}

function mountUpload(libraryId?: number) {
  wrapper = mount(BookUploadModal, { props: { libraryId }, global: { stubs: { Teleport: true } } })
  return wrapper
}
function uploadButton() {
  return wrapper.findAll('button').find((button) => button.text().startsWith('Upload ('))!
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  libraries.value = [makeLibrary()]
  loaded.value = true
  loading.value = false
  error.value = null
  fetchLibraries.mockReset().mockResolvedValue(undefined)
  startUpload.mockReset().mockResolvedValue(undefined)
  startDockUpload.mockReset().mockResolvedValue(undefined)
  dockTargetsMock.mockReset().mockResolvedValue([{ dockId: 7, libraryId: 3, libraryName: 'Main Library', allowedFormats: [] }])
  permissions.dockAccess = false
  localStorage.clear()
  files.value = [{ id: 'book', file: new File(['book'], 'book.epub'), status: 'pending', progress: 0, resumeKey: 'book-key' }]
})
afterEach(() => wrapper?.unmount())

describe('BookUploadModal destination', () => {
  it('enables upload to the sole library without any selection and sends its folder', async () => {
    mountUpload()
    await flushPromises()
    expect(wrapper.find('select').exists()).toBe(false)
    expect(wrapper.text()).toContain('Upload to Main Library')
    expect(uploadButton().attributes('disabled')).toBeUndefined()
    expect(startUpload).not.toHaveBeenCalled()
    await uploadButton().trigger('click')
    expect(startUpload).toHaveBeenCalledExactlyOnceWith(3, 30)
  })

  it('waits for a delayed successful library load before enabling upload', async () => {
    libraries.value = []
    loaded.value = false
    loading.value = true
    let finish!: () => void
    fetchLibraries.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    mountUpload()
    expect(uploadButton().attributes('disabled')).toBeDefined()
    libraries.value = [makeLibrary()]
    loaded.value = true
    loading.value = false
    finish()
    await flushPromises()
    expect(uploadButton().attributes('disabled')).toBeUndefined()
    expect(wrapper.find('select').exists()).toBe(false)
  })

  it('requires a choice with multiple libraries and resets the folder when changing library', async () => {
    libraries.value.push(makeLibrary({ id: 4, name: 'Comics', folders: [{ id: 40, path: '/comics', createdAt: '2026-01-01' }] }))
    mountUpload()
    await flushPromises()
    expect(uploadButton().attributes('disabled')).toBeDefined()
    await wrapper.get('select').setValue('4')
    expect(wrapper.text()).toContain('Upload to Comics')
    await uploadButton().trigger('click')
    expect(startUpload).toHaveBeenLastCalledWith(4, 40)
    await wrapper.get('select').setValue('3')
    await uploadButton().trigger('click')
    expect(startUpload).toHaveBeenLastCalledWith(3, 30)
  })

  it('offers Editor and Owner libraries in the picker and omits Viewer libraries', async () => {
    libraries.value.push(makeLibrary({ id: 4, name: 'Comics', accessLevel: 'owner' }), makeLibrary({ id: 5, name: 'Archive', accessLevel: 'viewer' }))
    mountUpload()
    await flushPromises()

    const picker = wrapper.get('select')
    expect(picker.findAll('option').map((option) => option.element.value)).toEqual(['', '3', '4'])
    await picker.setValue('3')
    await uploadButton().trigger('click')
    expect(startUpload).toHaveBeenCalledExactlyOnceWith(3, 30)
  })

  it('blocks a scoped upload when the selected library changes from Editor to Viewer', async () => {
    mountUpload(3)
    await flushPromises()
    expect(uploadButton().attributes('disabled')).toBeUndefined()

    libraries.value = [makeLibrary({ accessLevel: 'viewer' })]
    await flushPromises()
    expect(uploadButton().attributes('disabled')).toBeDefined()
    await uploadButton().trigger('click')
    expect(startUpload).not.toHaveBeenCalled()
  })

  it('keeps multiple folders selectable in a sole library', async () => {
    libraries.value[0]!.folders.push({ ...libraries.value[0]!.folders[0]!, id: 31, path: '/books/second' })
    mountUpload()
    await flushPromises()
    expect(wrapper.findAll('select')).toHaveLength(1)
    await wrapper.get('select').setValue('31')
    await uploadButton().trigger('click')
    expect(startUpload).toHaveBeenCalledExactlyOnceWith(3, 31)
  })

  it('preserves a caller-scoped library even when it is not first', async () => {
    libraries.value.push(makeLibrary({ id: 4, name: 'Comics' }))
    mountUpload(4)
    await flushPromises()
    expect(wrapper.find('select').exists()).toBe(false)
    expect(wrapper.text()).toContain('Comics')
    await uploadButton().trigger('click')
    expect(startUpload).toHaveBeenCalledExactlyOnceWith(4, 30)
  })

  it.each(['empty', 'folderless', 'failed', 'unavailable'])('keeps upload disabled for a %s destination', async (scenario) => {
    if (scenario === 'empty') libraries.value = []
    if (scenario === 'folderless') libraries.value = [makeLibrary({ folders: [] })]
    if (scenario === 'failed') error.value = 'HTTP 503'
    mountUpload(scenario === 'unavailable' ? 99 : undefined)
    await flushPromises()
    expect(uploadButton().attributes('disabled')).toBeDefined()
    await uploadButton().trigger('click')
    expect(startUpload).not.toHaveBeenCalled()
    expect(wrapper.find('[role="status"], [role="alert"]').exists()).toBe(true)
  })

  it('disables upload if the selected folder is removed during a refresh', async () => {
    mountUpload()
    await flushPromises()
    libraries.value = [makeLibrary({ folders: [] })]
    await flushPromises()
    expect(uploadButton().attributes('disabled')).toBeDefined()
    expect(startUpload).not.toHaveBeenCalled()
  })
})

describe('BookUploadModal library dock (D23)', () => {
  function dockButton() {
    return wrapper.findAll('button').find((button) => button.text().startsWith('Send 1 to Main Library dock'))
  }

  it('offers no choice to someone without dock access, and does not ask for docks', async () => {
    mountUpload(3)
    await flushPromises()

    expect(dockTargetsMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="library-upload-mode"]').exists()).toBe(false)
    await uploadButton().trigger('click')
    expect(startUpload).toHaveBeenCalledOnce()
  })

  it('sends files to the library dock for review by default and remembers it', async () => {
    permissions.dockAccess = true
    mountUpload(3)
    await flushPromises()

    expect(wrapper.find('[data-testid="library-upload-mode"]').exists()).toBe(true)
    await dockButton()!.trigger('click')

    expect(startDockUpload).toHaveBeenCalledExactlyOnceWith(3)
    expect(startUpload).not.toHaveBeenCalled()
    expect(localStorage.getItem('bookorbit:library-upload-mode:12:3')).toBe('review')
  })

  it('opens on the last choice for that library and files straight in with it', async () => {
    permissions.dockAccess = true
    localStorage.setItem('bookorbit:library-upload-mode:12:3', 'now')
    mountUpload(3)
    await flushPromises()

    expect((wrapper.get('[data-testid="library-upload-mode-now"]').element as HTMLInputElement).checked).toBe(true)
    await uploadButton().trigger('click')

    expect(startUpload).toHaveBeenCalledExactlyOnceWith(3, 30)
    expect(startDockUpload).not.toHaveBeenCalled()
  })

  it('offers no choice for a library whose dock is off', async () => {
    permissions.dockAccess = true
    dockTargetsMock.mockResolvedValue([])
    mountUpload(3)
    await flushPromises()

    expect(wrapper.find('[data-testid="library-upload-mode"]').exists()).toBe(false)
  })

  it('holds back formats the chosen library does not take', async () => {
    libraries.value = [makeLibrary({ allowedFormats: ['epub'] })]
    mountUpload(3)
    await flushPromises()

    expect(applyAllowedFormats).toHaveBeenLastCalledWith(['epub'])
  })
})

describe('BookUploadModal with an EPUB folder', () => {
  const folderItem = (packed?: File): FileUploadItem => ({
    id: 'folder',
    file: PackagedEpub.fromFolder(folderEntry('Dune.epub')),
    packed,
    status: packed ? 'done' : 'pending',
    progress: 0,
    resumeKey: 'folder-key',
  })

  it('takes a dropped folder as a book', async () => {
    addFiles.mockClear()
    files.value = []
    mountUpload(3)
    await flushPromises()

    await wrapper.get('.border-dashed').trigger('drop', { dataTransfer: dropOf(folderEntry('Dune.epub')) })

    expect(addFiles.mock.calls[0]![0].map((file) => [file.name, file instanceof PackagedEpub])).toEqual([['Dune.epub', true]])
  })

  it('shows no size, and no total, until the folder is packed', async () => {
    files.value = [{ ...files.value[0]!, file: new File([new Uint8Array(2048)], 'Emma.epub') }, folderItem()]
    mountUpload(3)
    await flushPromises()

    expect(wrapper.text()).toContain('Dune.epub')
    expect(wrapper.text().split(formatBytes(2048))).toHaveLength(2)
    expect(wrapper.text()).not.toContain(formatBytes(0))

    files.value = [files.value[0]!, folderItem(new File([new Uint8Array(1024)], 'Dune.epub'))]
    await flushPromises()

    expect(wrapper.text()).toContain(formatBytes(1024))
    expect(wrapper.text()).toContain(formatBytes(3072))
  })
})
