import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookCard, BookFileRef, ReadAloudAppInfo, ServerFeature, StoryGuidesAppInfo } from '@bookorbit/types'

import BookCreateMenuItems from '../BookCreateMenuItems.vue'
import { useStoryGuideBuildRequest } from '@/features/story-guide/composables/useStoryGuideBuildRequest'
import { useReadAloudMenuRequest } from '@/features/read-aloud/composables/useReadAloudMenuRequest'

const mocks = vi.hoisted(() => ({
  permissions: new Set<string>(),
  demo: false,
  features: [] as string[],
}))

const appInfo = vi.hoisted(() => ({ storyGuides: null as unknown, readAloud: null as unknown }))

vi.mock('@/features/auth/composables/usePermissions', async () => {
  const { computed } = await import('vue')
  return {
    usePermissions: () => ({
      hasPermission: (name: string) => mocks.permissions.has(name),
      isDemoRestrictedAccount: computed(() => mocks.demo),
      isSuperuser: computed(() => false),
    }),
  }
})

vi.mock('@/features/settings/composables/useAppInfo', async () => {
  const { computed } = await import('vue')
  return {
    useAppInfo: () => ({
      supportsFeature: (feature: ServerFeature) => mocks.features.includes(feature),
      storyGuides: computed(() => appInfo.storyGuides as StoryGuidesAppInfo | null),
      readAloud: computed(() => appInfo.readAloud as ReadAloudAppInfo | null),
    }),
  }
})

vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({
    libraries: ref([
      { id: 1, accessLevel: 'editor', readOnly: false },
      { id: 2, accessLevel: 'editor', readOnly: true },
    ]),
  }),
}))

const stubs = {
  DropdownMenuSub: { template: '<div data-testid="create-sub"><slot /></div>' },
  DropdownMenuSubTrigger: { template: '<div><slot /></div>' },
  DropdownMenuSubContent: { template: '<div><slot /></div>' },
  DropdownMenuItem: { emits: ['click'], template: '<button type="button" role="menuitem" @click="$emit(\'click\', $event)"><slot /></button>' },
}

let nextId = 1
function file(format: string): BookFileRef {
  return { id: nextId++, format, role: 'content', sizeBytes: 1_000 }
}

type MenuBook = Pick<BookCard, 'id' | 'title' | 'status' | 'libraryId' | 'files'>
const EPUB_ONLY: MenuBook = { id: 7, title: 'Dune', status: 'present', libraryId: 1, files: [file('epub')] }
const EPUB_AND_AUDIO: MenuBook = { ...EPUB_ONLY, files: [file('epub'), file('m4b')] }

function mountItems(book: MenuBook) {
  return mount(BookCreateMenuItems, { props: { book }, global: { stubs } })
}

function labels(wrapper: ReturnType<typeof mountItems>): string[] {
  return wrapper.findAll('[role="menuitem"]').map((item) => item.text())
}

const { request, closeStoryGuideBuild } = useStoryGuideBuildRequest()
const { request: readAloudRequest, closeReadAloudMenu } = useReadAloudMenuRequest()

beforeEach(() => {
  mocks.permissions = new Set(['library_generate_story_guide', 'library_generate_read_aloud'])
  mocks.demo = false
  mocks.features = ['story-guides']
  appInfo.storyGuides = { building: true, served: false }
  appInfo.readAloud = { workerConfigured: true }
})

afterEach(() => {
  closeStoryGuideBuild()
  closeReadAloudMenu()
})

describe('BookCreateMenuItems', () => {
  it('nests both entries under Create when a book can have either', () => {
    const wrapper = mountItems(EPUB_AND_AUDIO)

    expect(wrapper.get('[data-testid="book-menu-create"]').text()).toBe('Create')
    expect(labels(wrapper)).toEqual(['Story Guide…', 'Read-Aloud…'])
  })

  it('shows a lone entry on its own, named in full', () => {
    expect(labels(mountItems(EPUB_ONLY))).toEqual(['Build Story Guide…'])
    expect(mountItems(EPUB_ONLY).find('[data-testid="create-sub"]').exists()).toBe(false)

    appInfo.storyGuides = { building: false, served: true }
    expect(labels(mountItems(EPUB_AND_AUDIO))).toEqual(['Create Read-Aloud…'])
  })

  it('shows nothing for a book with neither', () => {
    const wrapper = mountItems({ ...EPUB_ONLY, files: [file('pdf')] })
    expect(wrapper.html()).not.toContain('menuitem')
  })

  it('shows nothing for a missing book', () => {
    expect(labels(mountItems({ ...EPUB_AND_AUDIO, status: 'missing' }))).toEqual([])
  })

  it('leaves the story guide out when the server is not building guides or the account cannot', () => {
    appInfo.storyGuides = { building: false, served: true }
    expect(labels(mountItems(EPUB_ONLY))).toEqual([])

    appInfo.storyGuides = { building: true, served: false }
    mocks.features = []
    expect(labels(mountItems(EPUB_ONLY))).toEqual([])

    mocks.features = ['story-guides']
    mocks.permissions.delete('library_generate_story_guide')
    expect(labels(mountItems(EPUB_ONLY))).toEqual([])
  })

  it.each([
    ['the server has no read-aloud worker', () => (appInfo.readAloud = { workerConfigured: false })],
    ['the server does not say', () => (appInfo.readAloud = null)],
    ['the account cannot generate one', () => mocks.permissions.delete('library_generate_read_aloud')],
    ['the account is a demo account', () => (mocks.demo = true)],
  ])('leaves the read-aloud out when %s', (_label, arrange) => {
    appInfo.storyGuides = { building: false, served: false }
    arrange()
    expect(labels(mountItems(EPUB_AND_AUDIO))).toEqual([])
  })

  it('keeps the read-aloud in a read-only library, which can still take progress sync', () => {
    appInfo.storyGuides = { building: false, served: false }
    expect(labels(mountItems({ ...EPUB_AND_AUDIO, libraryId: 2 }))).toEqual(['Create Read-Aloud…'])
  })

  it('asks for the story guide dialog for this book', async () => {
    const wrapper = mountItems(EPUB_ONLY)

    await wrapper.get('[role="menuitem"]').trigger('click')

    expect(request.value).toMatchObject({ bookId: 7, title: 'Dune' })
  })

  it('opens the Read Aloud dialog in place with the book and its source file IDs', async () => {
    appInfo.storyGuides = { building: false, served: false }
    const wrapper = mountItems(EPUB_AND_AUDIO)

    await wrapper.get('[role="menuitem"]').trigger('click')
    expect(readAloudRequest.value).toMatchObject({ bookId: 7, fileIds: EPUB_AND_AUDIO.files.map((file) => file.id) })
    expect(request.value).toBeNull()
  })
})
