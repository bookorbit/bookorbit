import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { addDays } from '@/features/statistics/shared/lib/format'
import { useCalendarKeys } from '../composables/useCalendarKeys'

afterEach(() => {
  document.body.innerHTML = ''
})

/** A calendar of `days` days from `first`, with the keys at work on it. */
function calendar(first: string, days: number, direction: 'ltr' | 'rtl' = 'ltr') {
  const root = document.createElement('div')
  root.dir = direction
  const heading = document.createElement('button')
  heading.textContent = 'Dec'
  root.append(heading)
  for (let index = 0; index < days; index++) {
    const day = document.createElement('button')
    day.dataset.calendarDay = addDays(first, index)
    root.append(day)
  }
  document.body.append(root)

  const show = vi.fn<(day: string) => void>()
  const handleKeydown = useCalendarKeys({ root: ref(root), first: () => first, last: () => addDays(first, days - 1), show })

  async function press(key: string, from: string | HTMLElement) {
    const target = typeof from === 'string' ? root.querySelector<HTMLElement>(`[data-calendar-day="${from}"]`)! : from
    target.focus()
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    let done: Promise<void> = Promise.resolve()
    root.addEventListener('keydown', (pressed) => (done = handleKeydown(pressed)), { once: true })
    target.dispatchEvent(event)
    await done
    return { event, focused: (document.activeElement as HTMLElement).dataset.calendarDay }
  }

  return { heading, show, press }
}

describe('useCalendarKeys', () => {
  it.each([
    ['ArrowLeft', '2026-12-15'],
    ['ArrowRight', '2026-12-17'],
    ['ArrowUp', '2026-12-09'],
    ['ArrowDown', '2026-12-23'],
  ])('moves with %s from 16 December to %s', async (key, expected) => {
    const { press, show } = calendar('2026-12-01', 31)
    const { event, focused } = await press(key, '2026-12-16')
    expect(show).toHaveBeenCalledExactlyOnceWith(expected)
    expect(focused).toBe(expected)
    expect(event.defaultPrevented).toBe(true)
  })

  it('walks from one month into the next and over a clock change', async () => {
    const { press } = calendar('2026-02-01', 60)
    expect((await press('ArrowRight', '2026-02-28')).focused).toBe('2026-03-01')
    expect((await press('ArrowUp', '2026-03-03')).focused).toBe('2026-02-24')
    expect((await press('ArrowDown', '2026-03-05')).focused).toBe('2026-03-12')
  })

  it('swaps left and right where the calendar runs right to left, and keeps up and down', async () => {
    const { press } = calendar('2026-12-01', 31, 'rtl')
    expect((await press('ArrowLeft', '2026-12-16')).focused).toBe('2026-12-17')
    expect((await press('ArrowRight', '2026-12-16')).focused).toBe('2026-12-15')
    expect((await press('ArrowUp', '2026-12-16')).focused).toBe('2026-12-09')
    expect((await press('ArrowDown', '2026-12-16')).focused).toBe('2026-12-23')
  })

  it.each([
    ['ArrowLeft', '2026-12-01'],
    ['ArrowUp', '2026-12-07'],
    ['ArrowRight', '2026-12-31'],
    ['ArrowDown', '2026-12-25'],
  ])('stays put, without scrolling the page, when %s from %s would leave the calendar', async (key, from) => {
    const { press, show } = calendar('2026-12-01', 31)
    const { event, focused } = await press(key, from)
    expect(show).not.toHaveBeenCalled()
    expect(focused).toBe(from)
    expect(event.defaultPrevented).toBe(true)
  })

  it.each(['Tab', 'Enter', ' ', 'a'])('leaves the key "%s" to the browser', async (key) => {
    const { press, show } = calendar('2026-12-01', 31)
    const { event, focused } = await press(key, '2026-12-16')
    expect(show).not.toHaveBeenCalled()
    expect(focused).toBe('2026-12-16')
    expect(event.defaultPrevented).toBe(false)
  })

  it('leaves arrows on anything but a day to the browser', async () => {
    const { press, show, heading } = calendar('2026-12-01', 31)
    const { event } = await press('ArrowRight', heading)
    expect(show).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  // Home and End are not handled: only the four arrow keys are.
  it('jumps back with Home and ahead with End', async () => {
    const { press } = calendar('2026-12-01', 31)
    expect((await press('Home', '2026-12-16')).focused! < '2026-12-16').toBe(true)
    expect((await press('End', '2026-12-16')).focused! > '2026-12-16').toBe(true)
  })
})
