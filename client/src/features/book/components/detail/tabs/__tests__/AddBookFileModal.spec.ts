import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { dropOf, folderEntry } from '@/lib/__tests__/helpers/epub-folder'
import { formatBytes } from '@/lib/formatting'
import AddBookFileModal from '../AddBookFileModal.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<() => Promise<Response>>(), getValidToken: vi.fn<() => Promise<string>>() }))

let wrapper: VueWrapper
afterEach(() => wrapper.unmount())

describe('AddBookFileModal', () => {
  it('lists a dropped EPUB folder as a book ready to upload, without inventing a size for it', async () => {
    wrapper = mount(AddBookFileModal, { props: { bookId: 5, canRenameFiles: false }, global: { stubs: { Teleport: true } } })

    await wrapper.get('.border-dashed').trigger('drop', { dataTransfer: dropOf(folderEntry('Dune.epub')) })

    expect(wrapper.text()).toContain('Dune.epub')
    expect(wrapper.text()).toContain('Upload (1)')
    expect(wrapper.text()).not.toContain(formatBytes(0))
  })

  it('still lists an ordinary file with its size', async () => {
    wrapper = mount(AddBookFileModal, { props: { bookId: 5, canRenameFiles: false }, global: { stubs: { Teleport: true } } })

    await wrapper.get('.border-dashed').trigger('drop', { dataTransfer: dropOf(new File([new Uint8Array(2048)], 'Emma.epub')) })

    expect(wrapper.text().split(formatBytes(2048))).toHaveLength(3)
  })
})
