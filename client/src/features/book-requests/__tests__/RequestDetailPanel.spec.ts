import { flushPromises, shallowMount } from '@vue/test-utils'
import { Permission } from '@bookorbit/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { api } from '@/lib/api'
import RequestDetailPanel from '../components/RequestDetailPanel.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRouter: () => ({}),
  useRoute: () => ({ params: { id: '7' } }),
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

it('keeps the saved library and folder when the approver switches back from a visible library', async () => {
  const destination = { targetLibraryId: 42, targetFolderId: 71 }
  const request = {
    id: 7,
    userId: 2,
    title: 'Dune',
    authors: [],
    mediaKind: 'ebook',
    status: 'pending',
    targetLibraryName: null,
    targetBookId: null,
    subscribers: [],
    preferredFormats: [],
    ...destination,
  }
  vi.mocked(api).mockImplementation(async (url) => {
    if (url === '/api/v1/libraries') return Response.json([{ id: 3, name: 'Books', folders: [{ id: 5 }] }])
    if (url === '/api/v1/book-requests/7') return Response.json(request)
    if (url === '/api/v1/admin/book-requests/7/approve') return Response.json({ ...request, status: 'approved' })
    return Response.json({})
  })

  const wrapper = shallowMount(RequestDetailPanel, {
    global: { renderStubDefaultSlot: true, stubs: { RouterLink: true, Button: false, Primitive: false } },
  })
  onTestFinished(() => wrapper.unmount())
  await flushPromises()

  const library = wrapper.get<HTMLSelectElement>('#request-target-library')
  expect(library.element.value).toBe('42')
  expect(library.element.selectedOptions[0]?.textContent?.trim()).toBeTruthy()
  await library.setValue('3')
  await library.setValue('42')
  await wrapper.get('button[aria-keyshortcuts="a"]').trigger('click')
  await flushPromises()

  const approval = vi.mocked(api).mock.calls.find(([url]) => url === '/api/v1/admin/book-requests/7/approve')
  expect(JSON.parse(String(approval?.[1]?.body))).toEqual(destination)
})
