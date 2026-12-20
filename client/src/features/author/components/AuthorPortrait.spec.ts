import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { AuthorSummary } from '@bookorbit/types'
import AuthorPortrait from './AuthorPortrait.vue'

const author: AuthorSummary = {
  id: 4,
  name: 'Terry Pratchett',
  sortName: null,
  description: null,
  bookCount: 3,
  lastAddedAt: null,
  coverBookId: 10,
  coverVersion: 'ebook:v2:-',
}

function mountPortrait(overrides: Partial<AuthorSummary> = {}) {
  return mount(AuthorPortrait, { props: { author: { ...author, ...overrides } } })
}

describe('AuthorPortrait', () => {
  it('requests the cover of their book by the version the server names, so a changed cover is a new url', () => {
    const wrapper = mountPortrait()

    expect(wrapper.get('img').attributes('src')).toBe(`/api/v1/books/10/thumbnail?t=${encodeURIComponent('ebook:v2:-')}`)
  })

  it('requests the bare path when the server names no version', () => {
    const wrapper = mountPortrait({ coverVersion: undefined })

    expect(wrapper.get('img').attributes('src')).toBe('/api/v1/books/10/thumbnail')
  })

  it('tries the cover again when its version changes after it failed to load', async () => {
    const wrapper = mountPortrait()

    await wrapper.get('img').trigger('error')
    expect(wrapper.find('img').exists()).toBe(false)

    await wrapper.setProps({ author: { ...author, coverVersion: 'ebook:v3:-' } })

    expect(wrapper.get('img').attributes('src')).toBe(`/api/v1/books/10/thumbnail?t=${encodeURIComponent('ebook:v3:-')}`)
  })

  it('draws a monogram when none of their books has a cover', () => {
    const wrapper = mountPortrait({ coverBookId: null, coverVersion: null })

    expect(wrapper.find('img').exists()).toBe(false)
  })
})
