import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { ReadingTimelineSitting } from '@bookorbit/types'
import {
  dialogButton,
  dialogError,
  dialogOpen,
  dialogText,
  dialogTitle,
  sessionBook,
  submitDialog,
} from '@/features/book/components/session/__tests__/dialog'
import { activateI18nLocale } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import TimelineDeleteDialog from '../components/TimelineDeleteDialog.vue'
import { session, sitting } from './fixtures'

const EFFECT = 'It also leaves Statistics and the streak. This cannot be undone.'
const MIDNIGHT = 'It crosses midnight, so both days change.'

type Props = Partial<InstanceType<typeof TimelineDeleteDialog>['$props']>

async function mountDelete(overrides: Partial<ReadingTimelineSitting> = {}, props: Props = {}) {
  const wrapper = mount(TimelineDeleteDialog, {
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

/** 11:40 PM on the 19th to 12:25 AM, forty-five minutes in all, twenty of them before midnight. */
const night = session({ startedAt: '2026-12-19T23:40:00.000Z', endedAt: '2026-12-20T00:25:00.000Z', durationSeconds: 2700 })
const BEFORE = { startedAt: night.startedAt, endedAt: '2026-12-20T00:00:00.000Z', crossesMidnight: true, seconds: 1200, sessions: [night] }
const AFTER = { startedAt: '2026-12-20T00:00:00.000Z', endedAt: night.endedAt, crossesMidnight: true, seconds: 1500, sessions: [night] }

enableAutoUnmount(afterEach)

beforeEach(() => {
  activateI18nLocale('en')
  setClockFormat(null)
})

afterEach(() => setClockFormat(null))

describe('TimelineDeleteDialog', () => {
  it('asks first, saying what goes and that it is for good', async () => {
    const wrapper = await mountDelete()
    expect(dialogTitle()).toBe('Delete sitting?')
    expect(dialogText()).toContain('Dune')
    expect(dialogText()).toContain(`7:42 to 8:30 AM on Dec 20, 48m. ${EFFECT}`)
    expect(dialogText()).not.toContain(MIDNIGHT)
    expect(wrapper.emitted('confirm')).toBeUndefined()
  })

  it('counts the parts that go together', async () => {
    await mountDelete({ sessions: [1, 2, 3].map((id) => session({ id, durationSeconds: 900 })) })
    expect(dialogText()).toContain('7:42 to 8:30 AM on Dec 20, 45m in 3 parts.')
  })

  it('confirms once, and leaves closing to the answer', async () => {
    const wrapper = await mountDelete()
    await submitDialog()
    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(dialogOpen()).toBe(true)
  })

  it('deletes nothing when it is cancelled', async () => {
    const wrapper = await mountDelete()
    await dialogButton('Cancel').trigger('click')
    expect(wrapper.emitted('confirm')).toBeUndefined()
    expect(dialogOpen()).toBe(false)
  })

  it('warns that both days change when it crosses midnight', async () => {
    await mountDelete(BEFORE)
    expect(dialogText()).toContain(MIDNIGHT)
    expect(dialogText()).toContain('11:40 PM to 12:25 AM on Dec 19')
  })

  it('gives the whole time spent of a sitting across midnight, all of which is deleted', async () => {
    await mountDelete(BEFORE)
    expect(dialogText()).toContain('11:40 PM to 12:25 AM on Dec 19, 45m.')
  })

  it('dates a sitting across midnight by the day it began', async () => {
    await mountDelete(AFTER)
    expect(dialogText()).toContain('11:40 PM to 12:25 AM on Dec 19')
  })

  it('shows why the server refused', async () => {
    await mountDelete({}, { error: 'The sitting could not be deleted. Try again.' })
    expect(dialogError()).toBe('The sitting could not be deleted. Try again.')
  })
})
