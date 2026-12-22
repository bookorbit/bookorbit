import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { ReadingTimelineSitting } from '@bookorbit/types'
import {
  dialogButton,
  dialogError,
  dialogOpen,
  dialogText,
  dialogTitle,
  field,
  sessionBook,
  submitDialog,
} from '@/features/book/components/session/__tests__/dialog'
import { activateI18nLocale } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import TimelineMoveDialog from '../components/TimelineMoveDialog.vue'
import { session, sitting } from './fixtures'

const MIDNIGHT = 'This sitting crosses midnight, so both days change.'

type Props = Partial<InstanceType<typeof TimelineMoveDialog>['$props']>

async function mountMove(overrides: Partial<ReadingTimelineSitting> = {}, props: Props = {}) {
  const wrapper = mount(TimelineMoveDialog, {
    props: {
      sitting: sitting(overrides),
      book: sessionBook(10, 'Dune'),
      timeZone: 'UTC',
      busy: false,
      error: null,
      open: true,
      'onUpdate:open': (open: boolean) => wrapper.setProps({ open }),
      ...props,
    },
    attachTo: document.body,
  })
  await nextTick()
  return wrapper
}

/** 9:00 to 9:20 and 9:25 to 10:00. */
const TWO_PARTS = {
  startedAt: '2026-12-20T09:00:00.000Z',
  endedAt: '2026-12-20T10:00:00.000Z',
  seconds: 3300,
  sessions: [
    session({ id: 1, startedAt: '2026-12-20T09:00:00.000Z', endedAt: '2026-12-20T09:20:00.000Z', durationSeconds: 1200, secondsOnDay: 1200 }),
    session({ id: 2, startedAt: '2026-12-20T09:25:00.000Z', endedAt: '2026-12-20T10:00:00.000Z', durationSeconds: 2100, secondsOnDay: 2100 }),
  ],
}

/** 11:40 PM to 12:25 AM, forty-five minutes in all, as the first day shows it: twenty minutes until midnight. */
const LATE = {
  startedAt: '2026-12-19T23:40:00.000Z',
  endedAt: '2026-12-20T00:00:00.000Z',
  crossesMidnight: true,
  seconds: 1200,
  sessions: [
    session({ id: 1, startedAt: '2026-12-19T23:40:00.000Z', endedAt: '2026-12-20T00:25:00.000Z', durationSeconds: 2700, secondsOnDay: 1200 }),
  ],
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  setClockFormat(null)
  vi.setSystemTime('2026-12-21T14:07:30.000Z')
})

afterEach(() => {
  setClockFormat(null)
  vi.useRealTimers()
})

describe('TimelineMoveDialog', () => {
  it('says what is moved, and that only its place in time changes', async () => {
    await mountMove()
    expect(dialogTitle()).toBe('Move sitting')
    expect(dialogText()).toContain('Dune')
    expect(dialogText()).toContain('48m, 7:42 to 8:30 AM. The time spent stays the same.')
    expect(dialogText()).not.toContain(MIDNIGHT)
    expect(field('Date').element.value).toBe('2026-12-20')
    expect(field('Starts at').element.value).toBe('07:42')
  })

  it('counts the parts of a sitting that has several', async () => {
    await mountMove(TWO_PARTS)
    expect(dialogText()).toContain('55m in 2 parts, 9:00 to 10:00 AM. The time spent stays the same.')
  })

  it('starts out in the zone of the page and moves in it', async () => {
    const wrapper = await mountMove({}, { timeZone: 'America/Los_Angeles' })
    expect(field('Date').element.value).toBe('2026-12-19')
    expect(field('Starts at').element.value).toBe('23:42')
    await field('Date').setValue('2026-12-18')
    await submitDialog()
    expect(wrapper.emitted('move')).toEqual([['2026-12-19T07:42:00.000Z']])
  })

  it('moves to the start that was typed, and leaves closing to the answer', async () => {
    const wrapper = await mountMove(TWO_PARTS)
    await field('Date').setValue('2026-12-18')
    await field('Starts at').setValue('21:30')
    await submitDialog()
    expect(wrapper.emitted('move')).toEqual([['2026-12-18T21:30:00.000Z']])
    expect(dialogOpen()).toBe(true)
  })

  it('just closes when it stays where it is', async () => {
    const wrapper = await mountMove()
    await submitDialog()
    expect(wrapper.emitted('move')).toBeUndefined()
    expect(dialogOpen()).toBe(false)
  })

  it('warns that both days change when it crosses midnight, and starts from its real start', async () => {
    await mountMove({ ...LATE, startedAt: '2026-12-20T00:00:00.000Z', endedAt: '2026-12-20T00:25:00.000Z', seconds: 1500 })
    expect(dialogText()).toContain(MIDNIGHT)
    expect(field('Date').element.value).toBe('2026-12-19')
    expect(field('Starts at').element.value).toBe('23:40')
  })

  it('gives the whole time spent of a sitting across midnight, not the part before it', async () => {
    await mountMove(LATE)
    expect(dialogText()).toContain('45m, 11:40 PM to 12:25 AM. The time spent stays the same.')
  })

  it.each([
    ['Date', '', 'Pick a valid date and time.'],
    ['Starts at', '', 'Pick a valid date and time.'],
    ['Date', '2026-12-22', 'A session cannot start in the future.'],
  ])('refuses %s "%s" in words', async (name, value, message) => {
    const wrapper = await mountMove()
    await field(name).setValue(value)
    await submitDialog()
    expect(dialogError()).toBe(message)
    expect(wrapper.emitted('move')).toBeUndefined()
  })

  it('looks at its last part too: none may start in the future', async () => {
    const wrapper = await mountMove(TWO_PARTS)
    await field('Date').setValue('2026-12-21')
    // The second part starts twenty-five minutes later, which would be 14:08.
    await field('Starts at').setValue('13:43')
    await submitDialog()
    expect(dialogError()).toBe('A session cannot start in the future.')

    await field('Starts at').setValue('13:42')
    await submitDialog()
    expect(dialogError()).toBeNull()
    expect(wrapper.emitted('move')).toEqual([['2026-12-21T13:42:00.000Z']])
  })

  it('does not offer a day that has not come yet, in the zone of the page', async () => {
    await mountMove({}, { timeZone: 'Pacific/Kiritimati' })
    expect(field('Date').attributes('max')).toBe('2026-12-22')
  })

  it('shows why the server refused and keeps what was typed', async () => {
    const wrapper = await mountMove()
    await field('Date').setValue('2026-12-18')
    await submitDialog()
    await wrapper.setProps({ error: 'The sitting could not be moved. Try again.' })
    expect(dialogError()).toBe('The sitting could not be moved. Try again.')
    expect(field('Date').element.value).toBe('2026-12-18')
  })

  it('starts afresh each time it is opened', async () => {
    const wrapper = await mountMove()
    await field('Date').setValue('')
    await submitDialog()
    await dialogButton('Cancel').trigger('click')
    await wrapper.setProps({ open: true, sitting: sitting(TWO_PARTS) })
    expect(field('Date').element.value).toBe('2026-12-20')
    expect(field('Starts at').element.value).toBe('09:00')
    expect(dialogError()).toBeNull()
  })
})
