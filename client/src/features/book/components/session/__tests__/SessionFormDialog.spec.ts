import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { activateI18nLocale } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import type { EditableSession } from '../../../composables/useSessionForm'
import SessionFormDialog from '../SessionFormDialog.vue'
import {
  dialogButton,
  dialogError,
  dialogOpen,
  dialogText,
  dialogTitle,
  endsAt,
  field,
  hasDialogButton,
  hasField,
  noteOf,
  sessionBook,
  submitDialog,
} from './dialog'

const DUNE = sessionBook(10, 'Dune', { authors: ['Frank Herbert'], pageCount: 400 })
const EMMA = sessionBook(11, 'Emma', { formats: ['epub', 'm4b'] })

const RECORDED: EditableSession = {
  startedAt: '2026-12-20T07:42:37.250Z',
  endedAt: '2026-12-20T08:30:37.250Z',
  durationSeconds: 2880,
  endProgress: 48.34,
}

type Props = Partial<InstanceType<typeof SessionFormDialog>['$props']>

async function mountForm(props: Props = {}) {
  const wrapper = mount(SessionFormDialog, {
    props: {
      timeZone: 'UTC',
      busy: false,
      open: true,
      'onUpdate:open': (open: boolean) => wrapper.setProps({ open }),
      ...props,
    },
    attachTo: document.body,
  })
  await nextTick()
  return wrapper
}

const edit = (props: Props = {}) => mountForm({ session: RECORDED, book: DUNE, ...props })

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

describe('SessionFormDialog adding a session', () => {
  it('starts with the last half hour and says when that ends', async () => {
    await mountForm({ book: DUNE })
    expect(dialogTitle()).toBe('Add session')
    expect(field('Date').element.value).toBe('2026-12-21')
    expect(field('Started at').element.value).toBe('13:35')
    expect(field('Hours').element.value).toBe('0')
    expect(field('Minutes').element.value).toBe('30')
    expect(field('Progress at the end').element.value).toBe('')
    expect(endsAt()).toBe('2:05 PM')
  })

  it('starts in the evening of the day it was opened from', async () => {
    await mountForm({ book: DUNE, day: '2026-12-18' })
    expect(field('Date').element.value).toBe('2026-12-18')
    expect(field('Started at').element.value).toBe('20:00')
  })

  it('does not offer a day that has not come yet, in the zone of the page', async () => {
    await mountForm({ book: DUNE, timeZone: 'Pacific/Kiritimati' })
    expect(field('Date').attributes('max')).toBe('2026-12-22')
  })

  it('adds what was filled in to the known book', async () => {
    const wrapper = await mountForm({ book: DUNE, timeZone: 'America/New_York' })
    await field('Date').setValue('2026-12-20')
    await field('Started at').setValue('21:15')
    await field('Hours').setValue('1')
    await field('Minutes').setValue('5')
    await field('Progress at the end').setValue('62.5')
    await submitDialog()
    expect(wrapper.emitted('add')).toEqual([[10, { startedAt: '2026-12-21T02:15:00.000Z', durationMinutes: 65, endProgress: 62.5 }]])
    expect(dialogOpen()).toBe(true)
  })

  it('takes a page of the copy, whose page count is filled in from the book', async () => {
    const wrapper = await mountForm({ book: DUNE })
    await dialogButton('Page').trigger('click')
    expect(field('Pages in this copy').element.value).toBe('400')
    await field('Page').setValue('100')
    await submitDialog()
    expect(wrapper.emitted('add')?.[0]?.[1]).toMatchObject({ endProgress: 25 })
  })

  it('waits for a book when none is known yet', async () => {
    const wrapper = await mountForm({ recentBooks: [DUNE, EMMA] })
    expect(dialogButton('Add').attributes('disabled')).toBeDefined()
    await submitDialog()
    expect(wrapper.emitted('add')).toBeUndefined()

    await dialogButton(/Dune/).trigger('click')
    expect(dialogButton('Add').attributes('disabled')).toBeUndefined()
    await submitDialog()
    expect(wrapper.emitted('add')?.[0]?.[0]).toBe(10)
  })

  it('goes by the page count of the book that was chosen last', async () => {
    await mountForm({ recentBooks: [DUNE, EMMA] })
    await dialogButton(/Dune/).trigger('click')
    await dialogButton('Page').trigger('click')
    expect(field('Pages in this copy').element.value).toBe('400')

    await dialogButton('Change book').trigger('click')
    await dialogButton(/Emma/).trigger('click')
    expect(field('Pages in this copy').element.value).toBe('')
  })

  it('does not ask for the format of a book that has only one', async () => {
    await mountForm({ book: sessionBook(12, 'Ulysses', { formats: ['epub'] }) })
    expect(hasField('Format')).toBe(false)
  })

  it('sends the format that was picked, and none otherwise', async () => {
    const wrapper = await mountForm({ book: EMMA })
    const options = [...(field('Format').element as unknown as HTMLSelectElement).options].map((option) => option.text)
    expect(options).toEqual(['No specific format', 'EPUB', 'M4B'])
    await submitDialog()
    expect(wrapper.emitted('add')?.[0]?.[1]).not.toHaveProperty('format')

    await field('Format').setValue('m4b')
    await submitDialog()
    expect(wrapper.emitted('add')?.[1]?.[1]).toMatchObject({ format: 'm4b' })
  })

  it('starts afresh each time it is opened', async () => {
    const wrapper = await mountForm({ recentBooks: [DUNE, EMMA] })
    await dialogButton(/Emma/).trigger('click')
    await field('Format').setValue('epub')
    await field('Minutes').setValue('0')
    await submitDialog()
    expect(dialogError()).not.toBeNull()
    await dialogButton('Cancel').trigger('click')

    await wrapper.setProps({ open: true, day: '2026-12-18' })
    expect(field('Date').element.value).toBe('2026-12-18')
    expect(field('Minutes').element.value).toBe('30')
    expect(dialogError()).toBeNull()
    expect(dialogButton('Add').attributes('disabled')).toBeDefined()
  })
})

describe('SessionFormDialog changing a session', () => {
  it('shows what was recorded, on the book it belongs to', async () => {
    await edit({ showBook: true })
    expect(dialogTitle()).toBe('Edit session')
    expect(dialogText()).toContain('Dune')
    expect(dialogText()).toContain('Frank Herbert')
    expect(field('Date').element.value).toBe('2026-12-20')
    expect(field('Started at').element.value).toBe('07:42')
    expect(field('Minutes').element.value).toBe('48')
    expect(field('Progress at the end').element.value).toBe('48.3')
    expect(hasDialogButton('Change book')).toBe(false)
  })

  it('leaves the book out where the page is about it already', async () => {
    await edit()
    expect(dialogText()).not.toContain('Dune')
  })

  it('never offers another format', async () => {
    await edit({ book: EMMA })
    expect(hasField('Format')).toBe(false)
  })

  it('sends only what was changed', async () => {
    const wrapper = await edit()
    await field('Minutes').setValue('50')
    await submitDialog()
    expect(wrapper.emitted('save')).toEqual([[{ durationSeconds: 3000 }]])
    expect(wrapper.emitted('add')).toBeUndefined()
  })

  it('clears the progress when its field is emptied', async () => {
    const wrapper = await edit()
    await field('Progress at the end').setValue('')
    await submitDialog()
    expect(wrapper.emitted('save')).toEqual([[{ endProgress: null }]])
  })

  it('just closes when nothing was changed, also after a look at the pages', async () => {
    const wrapper = await edit()
    await dialogButton('Page').trigger('click')
    await submitDialog()
    expect(wrapper.emitted('save')).toBeUndefined()
    expect(dialogOpen()).toBe(false)
  })

  it('says a change outlives a sync when a device recorded the session', async () => {
    await edit({ device: 'Kobo' })
    expect(noteOf('Progress at the end')).toBe('Came from Kobo. This change stays, even when the device syncs again.')
  })

  it('says otherwise what the progress does not do, and what the page count is for', async () => {
    await edit()
    expect(noteOf('Progress at the end')).toBe('Does not mark the book finished or move the reading position.')
    await dialogButton('Page').trigger('click')
    expect(noteOf('Page')).toBe('Used for this session only. The book keeps its own page count.')
  })

  it('has no pages for listening', async () => {
    await edit({ listening: true })
    expect(hasDialogButton('Page')).toBe(false)
    expect(hasField('Progress at the end')).toBe(true)
  })
})

describe('SessionFormDialog end', () => {
  it('follows the start and the time spent', async () => {
    await edit()
    expect(endsAt()).toBe('8:30 AM')
    await field('Started at').setValue('11:30')
    expect(endsAt()).toBe('12:18 PM')
    await field('Minutes').setValue('15')
    expect(endsAt()).toBe('11:45 AM')
  })

  it('names the day when the session runs past midnight', async () => {
    await edit()
    await field('Started at').setValue('23:30')
    expect(endsAt()).toBe('Dec 21, 12:18 AM')
  })

  it("is on the account's clock", async () => {
    setClockFormat('24h')
    await mountForm({ book: DUNE })
    expect(endsAt()).toBe('14:05')
  })

  it('is empty without a start', async () => {
    await edit()
    await field('Date').setValue('')
    expect(endsAt()).toBe('')
  })
})

describe('SessionFormDialog problems', () => {
  it.each([
    ['Date', '', 'Pick a valid date and time.'],
    ['Date', '2026-12-22', 'A session cannot start in the future.'],
    ['Minutes', '0', 'Time spent must be between 1 minute and 24 hours.'],
    ['Hours', '25', 'Time spent must be between 1 minute and 24 hours.'],
    ['Progress at the end', '101', 'Progress must be between 0 and 100.'],
  ])('refuses %s "%s" in words, and sends nothing', async (name, value, message) => {
    const wrapper = await edit()
    await field(name).setValue(value)
    expect(dialogError()).toBeNull()
    await submitDialog()
    expect(dialogError()).toBe(message)
    expect(wrapper.emitted('save')).toBeUndefined()
    expect(dialogOpen()).toBe(true)
  })

  it('refuses a page past the end of the copy', async () => {
    const wrapper = await edit()
    await dialogButton('Page').trigger('click')
    await field('Page').setValue('401')
    await submitDialog()
    expect(dialogError()).toBe('The page must be between 0 and the number of pages.')
    expect(wrapper.emitted('save')).toBeUndefined()
  })

  it('takes the problem back once it is solved', async () => {
    const wrapper = await edit()
    await field('Minutes').setValue('0')
    await submitDialog()
    await field('Minutes').setValue('20')
    expect(dialogError()).toBeNull()
    await submitDialog()
    expect(wrapper.emitted('save')).toEqual([[{ durationSeconds: 1200 }]])
  })

  it('shows why the server refused, keeps what was typed, and lets it be sent again', async () => {
    const wrapper = await edit()
    await field('Minutes').setValue('20')
    await submitDialog()
    await wrapper.setProps({ busy: true })
    await submitDialog()
    expect(wrapper.emitted('save')).toHaveLength(1)

    await wrapper.setProps({ busy: false, error: 'The session could not be changed. Try again.' })
    expect(dialogError()).toBe('The session could not be changed. Try again.')
    expect(field('Minutes').element.value).toBe('20')
    await submitDialog()
    expect(wrapper.emitted('save')).toHaveLength(2)
  })
})
