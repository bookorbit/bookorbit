import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BookPeekButton from '../BookPeekButton.vue'
import { activateI18nLocale } from '@/i18n'

const routerPush = vi.hoisted(() => vi.fn<(...args: unknown[]) => unknown>())

vi.mock('vue-router', () => ({ useRouter: () => ({ push: routerPush }) }))

const stubs = {
  Tooltip: { template: '<div><slot /></div>' },
  TooltipTrigger: { template: '<div><slot /></div>' },
  TooltipContent: { template: '<div data-testid="tooltip-content"><slot /></div>' },
  Popover: { props: ['open'], template: '<div><slot /></div>' },
  PopoverTrigger: { template: '<div><slot /></div>' },
  PopoverContent: { template: '<div data-testid="peek-list"><slot /></div>' },
}

type File = { id: number; format: string; role: 'primary' | 'content'; sizeBytes: number | null }
const epub: File = { id: 1, format: 'epub', role: 'primary', sizeBytes: 1_200_000 }
const pdf: File = { id: 2, format: 'pdf', role: 'content', sizeBytes: 1_400_000 }
const mobi: File = { id: 3, format: 'mobi', role: 'content', sizeBytes: 670_000 }

function mountButton(files: File[]) {
  return mount(BookPeekButton, { props: { bookId: 8, files }, global: { stubs } })
}

const peekRoute = (fileId: number, format: string) => ({ name: 'reader', params: { bookId: 8, fileId }, query: { format, mode: 'peek' } })

beforeEach(() => {
  activateI18nLocale('en')
  routerPush.mockClear()
})

describe('BookPeekButton', () => {
  it('renders nothing when no file can be peeked', () => {
    const wrapper = mountButton([])

    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('is a single eye that peeks the only file and names it', async () => {
    const wrapper = mountButton([pdf])

    expect(wrapper.find('[data-testid="peek-split"]').exists()).toBe(false)
    const eye = wrapper.get('button')
    expect(eye.attributes('aria-label')).toBe('Peek PDF document')
    await eye.trigger('click')

    expect(routerPush).toHaveBeenCalledWith(peekRoute(2, 'pdf'))
    expect(wrapper.emitted('opened')).toHaveLength(1)
  })

  it('lists the audiobook by name, not the size of its first track', async () => {
    const audio: File = { id: 4, format: 'm4b', role: 'content', sizeBytes: 90_000_000 }
    const wrapper = mountButton([epub, audio])

    const option = wrapper.findAll('[data-testid="peek-format-option"]')[1]!
    expect(option.attributes('aria-label')).toBe('Peek Audiobook')
    expect(option.text()).toContain('Audiobook')
    await option.trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith(peekRoute(4, 'm4b'))
  })

  it('splits when there is a choice: the eye peeks the primary, the list peeks any format', async () => {
    const wrapper = mountButton([pdf, epub, mobi])

    expect(wrapper.find('[data-testid="peek-split"]').exists()).toBe(true)
    await wrapper.get('button[aria-label="Peek EPUB e-book"]').trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith(peekRoute(1, 'epub'))

    const options = wrapper.findAll('[data-testid="peek-format-option"]')
    expect(options.map((option) => option.attributes('aria-label'))).toEqual(['Peek PDF document', 'Peek EPUB e-book', 'Peek MOBI e-book'])
    expect(wrapper.get('[data-testid="peek-list"]').text()).toContain('Peek without saving progress')

    await options[2]!.trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith(peekRoute(3, 'mobi'))
    expect(wrapper.emitted('opened')).toHaveLength(2)
  })
})
