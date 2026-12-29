import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { activateI18nLocale } from '@/i18n'
import type * as Api from '@/lib/api'
import type { SessionBook } from '../../../lib/session-book'
import SessionBookPicker from '../SessionBookPicker.vue'
import { sessionBook } from './dialog'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))

vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof Api>()), api: mocks.api }))

const DUNE = sessionBook(10, 'Dune', { authors: ['Frank Herbert'] })
const EMMA = sessionBook(11, 'Emma', { authors: ['Jane Austen'] })

const found = (id: number, title: string) => ({ id, title, authors: [], hasCover: false, coverVersion: null, pageCount: 300, files: [] })

function mountPicker(recent: SessionBook[] = [DUNE, EMMA], modelValue: SessionBook | null = null) {
  const wrapper = mount(SessionBookPicker, {
    props: { recent, modelValue, 'onUpdate:modelValue': (next: SessionBook | null) => wrapper.setProps({ modelValue: next }) },
  })
  const choices = () => wrapper.findAll('li button').map((option) => option.find('b').text())
  const status = () => wrapper.get('[role="status"]').text()
  const search = async (words: string) => {
    await wrapper.get('input').setValue(words)
    await vi.advanceTimersByTimeAsync(1000)
  }
  return { wrapper, choices, status, search }
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  vi.useFakeTimers()
  mocks.api.mockReset()
  mocks.api.mockImplementation(async () => Response.json({ items: [found(40, 'Ulysses')], total: 1 }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SessionBookPicker', () => {
  it('has a named search field', () => {
    const { wrapper } = mountPicker()
    expect(wrapper.get('label').text()).toBe('Book')
    expect(wrapper.get('label').attributes('for')).toBe(wrapper.get('input').attributes('id'))
  })

  it('offers the books read lately until something is typed', async () => {
    const { wrapper, choices, status, search } = mountPicker()
    expect(status()).toBe('Read lately')
    expect(choices()).toEqual(['Dune', 'Emma'])
    expect(wrapper.text()).toContain('Frank Herbert')

    await search('   ')
    expect(choices()).toEqual(['Dune', 'Emma'])
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it('claims nothing was read lately when nothing was', () => {
    const { choices, status } = mountPicker([])
    expect(choices()).toEqual([])
    expect(status()).toBe('')
  })

  it('searches every library for the words typed', async () => {
    const { choices, status, search } = mountPicker()
    await search(' ulys ')
    const [url, init] = mocks.api.mock.calls[0]!
    expect(url).toBe('/api/v1/books/query')
    expect(JSON.parse(init?.body as string)).toMatchObject({ q: 'ulys' })
    expect(choices()).toEqual(['Ulysses'])
    expect(status()).toBe('')
  })

  it('says it is searching, and what came of it', async () => {
    const { wrapper, choices, status, search } = mountPicker()
    await wrapper.get('input').setValue('zzz')
    expect(status()).toBe('Loading...')

    mocks.api.mockImplementation(async () => Response.json({ items: [], total: 0 }))
    await search('zzzz')
    expect(status()).toBe('No books match.')
    expect(choices()).toEqual([])

    mocks.api.mockImplementation(async () => new Response(null, { status: 500 }))
    await search('zzz')
    expect(status()).toBe('The search did not work. Try again.')
  })

  it('goes back to the books read lately when the words are taken away', async () => {
    const { choices, status, search } = mountPicker()
    await search('ulys')
    await search('')
    expect(choices()).toEqual(['Dune', 'Emma'])
    expect(status()).toBe('Read lately')
  })

  it('takes a book, shows it in place of the search, and lets it be changed', async () => {
    const { wrapper, search } = mountPicker()
    await search('ulys')
    await wrapper.get('li button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[expect.objectContaining({ id: 40, title: 'Ulysses', pageCount: 300, formats: [] })]])
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.text()).toContain('Ulysses')

    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual([null])
    expect(wrapper.find('input').exists()).toBe(true)
  })

  it('calls a book without a title untitled', () => {
    expect(mountPicker([sessionBook(12, null)]).choices()).toEqual(['Untitled'])
  })
})
