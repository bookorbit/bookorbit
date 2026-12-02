import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookCard } from '@bookorbit/types'

import BookTableContextMenu from '../BookTableContextMenu.vue'

const { hasPermissionMock } = vi.hoisted(() => ({ hasPermissionMock: vi.fn<(permission: string) => boolean>() }))

vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: ref([{ id: 1, accessLevel: 'editor' }]) }),
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: hasPermissionMock, isDemoRestrictedAccount: { value: false }, isSuperuser: { value: false } }),
}))

const { resolveMock } = vi.hoisted(() => ({ resolveMock: vi.fn<(to: unknown) => { href: string }>(() => ({ href: '/books/7' })) }))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn<(to: unknown) => void>(), resolve: resolveMock }) }))

vi.mock('@/features/book/composables/useRefreshMetadata', () => ({
  useRefreshMetadata: () => ({ refreshWithFeedback: vi.fn<() => Promise<null>>(), refreshing: { value: false } }),
}))

vi.mock('@/features/book/composables/useBookRefreshFeedback', () => ({
  useBookRefreshFeedback: () => ({
    markRefreshing: vi.fn<(id: number) => void>(),
    markSuccess: vi.fn<(id: number, columns: string[]) => void>(),
    markFailed: vi.fn<(id: number) => void>(),
  }),
}))

vi.mock('@/features/book/composables/useRefreshingBooks', () => ({
  useRefreshingBooks: () => ({ isRefreshing: () => false }),
}))

const book = { id: 7, libraryId: 1, title: 'Dune', status: 'present', authors: ['Frank Herbert'], files: [] } as unknown as BookCard

const stubs = {
  // The menu renders inline so its items, submenus included, are queryable without opening a portal.
  DropdownMenu: {
    name: 'DropdownMenu',
    props: ['open'],
    emits: ['update:open'],
    template: '<div data-testid="menu-root" :data-open="open"><slot /></div>',
  },
  DropdownMenuTrigger: { template: '<div><slot /></div>' },
  DropdownMenuContent: { template: '<div><slot /></div>' },
  DropdownMenuItem: { emits: ['click'], template: '<button type="button" role="menuitem" @click="$emit(\'click\', $event)"><slot /></button>' },
  DropdownMenuSeparator: true,
  DropdownMenuSub: { template: '<div><slot /></div>' },
  DropdownMenuSubTrigger: { template: '<div role="menuitem"><slot /></div>' },
  DropdownMenuSubContent: { template: '<div><slot /></div>' },
  SendBookDialog: { template: '<div data-testid="send-dialog" />' },
}

function mountMenu(props: { book: BookCard | null; position: { x: number; y: number } | null } = { book, position: { x: 100, y: 120 } }) {
  return mount(BookTableContextMenu, { props, global: { stubs } })
}

function item(wrapper: ReturnType<typeof mountMenu>, label: string) {
  return wrapper.findAll('[role="menuitem"]').find((candidate) => candidate.text().includes(label))
}

function closeFromMenu(wrapper: ReturnType<typeof mountMenu>) {
  wrapper.findComponent({ name: 'DropdownMenu' }).vm.$emit('update:open', false)
}

beforeEach(() => {
  hasPermissionMock.mockReset().mockReturnValue(true)
})

describe('placement', () => {
  it('opens at the pointer for the right-clicked book', () => {
    const wrapper = mountMenu()

    expect(wrapper.get('[data-testid="menu-root"]').attributes('data-open')).toBe('true')
    const anchor = wrapper.get('[data-testid="table-context-anchor"]')
    expect(anchor.attributes('style')).toContain('top: 120px')
    expect(anchor.attributes('style')).toContain('left: 100px')
  })

  it('stays closed without a book', () => {
    expect(mountMenu({ book: null, position: null }).get('[data-testid="menu-root"]').attributes('data-open')).toBe('false')
  })
})

describe('grouping', () => {
  it('keeps collection and library moves under Organize and edits under Metadata', () => {
    const wrapper = mountMenu()

    expect(wrapper.get('[data-testid="book-menu-organize"]').text()).toContain('Organize')
    expect(wrapper.get('[data-testid="book-menu-metadata"]').text()).toContain('Metadata')
    expect(item(wrapper, 'Add to Collection')).toBeDefined()
    expect(item(wrapper, 'Move to library')).toBeDefined()
    expect(item(wrapper, 'Edit Metadata')).toBeDefined()
  })

  it('offers Add to Collection on its own when nothing else would share the group', () => {
    hasPermissionMock.mockImplementation((permission) => permission !== 'library_edit_metadata')
    const wrapper = mountMenu()

    expect(wrapper.find('[data-testid="book-menu-organize"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="book-menu-metadata"]').exists()).toBe(false)
    expect(item(wrapper, 'Add to Collection')).toBeDefined()
    expect(item(wrapper, 'Move to library')).toBeUndefined()
  })
})

describe('move to library entry', () => {
  it('emits a move action for the right-clicked book', async () => {
    const wrapper = mountMenu()

    await item(wrapper, 'Move to library')!.trigger('click')

    expect(wrapper.emitted('action')).toEqual([[book, 'move-to-library']])
  })
})

describe('closing', () => {
  it('reports the menu closing once', () => {
    const wrapper = mountMenu()

    closeFromMenu(wrapper)

    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('closes when the page scrolls, but not when the menu itself scrolls', () => {
    const wrapper = mountMenu()
    const inside = document.createElement('div')
    inside.setAttribute('role', 'menu')
    document.body.appendChild(inside)

    inside.dispatchEvent(new Event('scroll'))
    expect(wrapper.emitted('close')).toBeUndefined()

    document.dispatchEvent(new Event('scroll'))
    expect(wrapper.emitted('close')).toHaveLength(1)

    inside.remove()
    wrapper.unmount()
  })
})

describe('open in new tab entry', () => {
  it('opens the right-clicked book in a new tab', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    const wrapper = mountMenu()

    await item(wrapper, 'Open in new tab')!.trigger('click')

    expect(resolveMock).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 7 } })
    expect(openSpy).toHaveBeenCalledWith('/books/7', '_blank', 'noopener,noreferrer')
    openSpy.mockRestore()
  })
})

describe('send to device entry', () => {
  it('keeps the send dialog open after the menu and its book have gone', async () => {
    const wrapper = mountMenu()

    await item(wrapper, 'Send to Device')!.trigger('click')
    await wrapper.setProps({ book: null, position: null })

    expect(wrapper.find('[data-testid="send-dialog"]').exists()).toBe(true)
  })
})
