import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { Permission, type BookRequestUploadPlan } from '@bookorbit/types'
import { reactive } from 'vue'
import { toast } from 'vue-sonner'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

import { api } from '@/lib/api'
import { dropOf, folderEntry } from '@/lib/__tests__/helpers/epub-folder'
import { PackagedEpub, PackagedEpubError } from '@/lib/packaged-epub'
import RequestDetailPanel from '../components/RequestDetailPanel.vue'
import { useRequestUpload } from '../composables/useRequestUpload'

const route = reactive({ params: { id: '7' }, query: {} })

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<() => void>(), error: vi.fn<() => void>() } }))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRouter: () => ({}),
  useRoute: () => route,
}))
vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: () => ({ user: { value: { id: 1, permissions: [Permission.ManageBookRequests] } } }),
}))
vi.mock('../composables/useBookRequestProgress', () => ({
  useBookRequestProgress: () => ({
    progressByRequest: { value: {} },
    onRequestsChanged: vi.fn<() => void>(),
    pruneSettledProgress: vi.fn<() => void>(),
  }),
}))

const PLAN: BookRequestUploadPlan = { status: 'choose', rootName: null, units: [], selectedUnitIndex: null, files: [], maxFileSizeBytes: 1024 }
const READING = 'Reading the files...'
const uploads = useRequestUpload(() => true)
let wrapper: VueWrapper
let pack: MockInstance<PackagedEpub['pack']>

function requestRow(id: number) {
  return {
    id,
    userId: 2,
    title: `Book ${id}`,
    authors: [],
    mediaKind: 'ebook',
    status: 'approved',
    targetLibraryId: 3,
    targetFolderId: 5,
    targetLibraryName: 'Books',
    targetBookId: null,
    subscribers: [],
    preferredFormats: [],
  }
}

function pickedNames(id: number): string[] {
  return uploads.stateFor(id)?.picked.map(({ path }) => path) ?? []
}

function drop(...dropped: Parameters<typeof dropOf>) {
  const transfer = { ...dropOf(...dropped), types: ['Files'] }
  return wrapper.get('div.relative.min-h-0.flex-1').trigger('drop', { dataTransfer: transfer })
}

beforeEach(async () => {
  route.params.id = '7'
  vi.mocked(toast.error).mockClear()
  pack = vi.spyOn(PackagedEpub.prototype, 'pack').mockReset()
  vi.mocked(api).mockImplementation(async (url) => {
    if (url === '/api/v1/libraries') return Response.json([{ id: 3, name: 'Books', folders: [{ id: 5 }] }])
    if (String(url).endsWith('/upload/plan')) return Response.json(PLAN)
    const id = /^\/api\/v1\/book-requests\/(\d+)$/.exec(String(url))?.[1]
    return Response.json(id ? requestRow(Number(id)) : {})
  })
  wrapper = shallowMount(RequestDetailPanel, {
    global: { renderStubDefaultSlot: true, stubs: { RouterLink: true, Button: false, Primitive: false } },
  })
  await flushPromises()
})

afterEach(() => {
  uploads.clear(7)
  uploads.clear(8)
  pack.mockRestore()
  wrapper.unmount()
})

describe('dropping an EPUB folder on a request', () => {
  it('stages it as one book, and says it is being read meanwhile', async () => {
    let finish!: (file: File) => void
    pack.mockReturnValue(new Promise<File>((resolve) => (finish = resolve)))

    await drop(folderEntry('Dune.epub'))
    expect(wrapper.text()).toContain(READING)
    expect(pickedNames(7)).toEqual([])

    finish(new File(['book'], 'Dune.epub'))
    await flushPromises()
    expect(wrapper.text()).not.toContain(READING)
    expect(pickedNames(7)).toEqual(['Dune.epub'])
  })

  it('keeps the files with the request they were dropped on when the drawer steps to another', async () => {
    let finish!: (file: File) => void
    pack.mockReturnValue(new Promise<File>((resolve) => (finish = resolve)))
    await drop(folderEntry('Dune.epub'))

    route.params.id = '8'
    await flushPromises()
    expect(wrapper.text()).toContain('Book 8')
    expect(wrapper.text()).not.toContain(READING)

    finish(new File(['book'], 'Dune.epub'))
    await flushPromises()
    expect(pickedNames(7)).toEqual(['Dune.epub'])
    expect(pickedNames(8)).toEqual([])
  })

  it('adds to files staged while it was being read instead of replacing them', async () => {
    let finish!: (file: File) => void
    pack.mockReturnValue(new Promise<File>((resolve) => (finish = resolve)))
    await drop(folderEntry('Dune.epub'))
    await drop(new File(['book'], 'Emma.epub'))
    await flushPromises()
    expect(pickedNames(7)).toEqual(['Emma.epub'])

    finish(new File(['book'], 'Dune.epub'))
    await flushPromises()
    expect(pickedNames(7)).toEqual(['Emma.epub', 'Dune.epub'])
  })

  it('names a folder that could not be read', async () => {
    pack.mockRejectedValue(new PackagedEpubError('unreadable'))

    await drop(folderEntry('Dune.epub'))
    await flushPromises()

    expect(toast.error).toHaveBeenCalledExactlyOnceWith('The browser could not read Dune.epub')
    expect(pickedNames(7)).toEqual([])
    expect(wrapper.text()).not.toContain(READING)
  })
})
