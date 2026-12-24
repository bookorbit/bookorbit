import { beforeEach, describe, expect, it, vi } from 'vitest'
import { activateI18nLocale } from '@/i18n'
import type * as Api from '@/lib/api'
import { useSessionEditing, type SessionEdit } from '../composables/useSessionEditing'
import { session, sitting } from './fixtures'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))

vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof Api>()), api: mocks.api }))

const { NetworkError } = await import('@/lib/api')

const START = '2026-12-19T20:00:00.000Z'
const TWO = sitting({ sessions: [session({ id: 7 }), session({ id: 8 })] })

const ADD: SessionEdit = { kind: 'add', day: '2026-12-19' }
const EDIT: SessionEdit = { kind: 'edit', sitting: TWO, session: TWO.sessions[1]! }
const MOVE: SessionEdit = { kind: 'move', sitting: TWO }
const DELETE: SessionEdit = { kind: 'delete', sitting: TWO }

function open(edit: SessionEdit) {
  const saved = vi.fn<(change: SessionEdit, startedAt: string | null) => void>()
  const editor = useSessionEditing(saved)
  editor.begin(edit)
  return { ...editor, saved }
}

const requests = () => mocks.api.mock.calls.map(([url, init]) => [init?.method, url, JSON.parse(init?.body as string) as unknown])

beforeEach(() => {
  activateI18nLocale('en')
  mocks.api.mockReset()
  mocks.api.mockImplementation(async () => Response.json({ id: 8, startedAt: START }))
})

describe('useSessionEditing', () => {
  it('has nothing open at first, and opens what is begun', () => {
    const editor = useSessionEditing(() => {})
    expect(editor.open.value).toBe(false)
    editor.begin(MOVE)
    expect(editor.open.value).toBe(true)
    expect(editor.editing.value).toBe(MOVE)
  })

  it('adds a session to the chosen book, and tells when it starts', async () => {
    const { add, saved, open: shown } = open(ADD)
    await add(40, { startedAt: START, durationMinutes: 30 })
    expect(requests()).toEqual([['POST', '/api/v1/books/40/sessions', { startedAt: START, durationMinutes: 30 }]])
    expect(saved.mock.calls).toEqual([[ADD, START]])
    expect(shown.value).toBe(false)
  })

  it('changes the one piece it was opened on, and tells when that starts now', async () => {
    const { save, saved } = open(EDIT)
    await save({ durationSeconds: 1200 })
    expect(requests()).toEqual([['PATCH', '/api/v1/books/10/sessions/8', { durationSeconds: 1200 }]])
    expect(saved.mock.calls).toEqual([[EDIT, START]])
  })

  it('moves every session of the sitting by name', async () => {
    const { move, saved } = open(MOVE)
    await move(START)
    expect(requests()).toEqual([['POST', '/api/v1/books/10/sessions/move', { sessionIds: [7, 8], startedAt: START }]])
    expect(saved.mock.calls).toEqual([[MOVE, START]])
  })

  it('deletes every session of the sitting by name, and has no start to tell', async () => {
    const { remove, saved } = open(DELETE)
    await remove()
    expect(requests()).toEqual([['POST', '/api/v1/books/10/sessions/delete', { sessionIds: [7, 8] }]])
    expect(saved.mock.calls).toEqual([[DELETE, null]])
  })

  it('does only what it was opened for', async () => {
    const { save, move, remove } = open(ADD)
    await save({ durationSeconds: 60 })
    await move(START)
    await remove()
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it('stays open after a failure, tells nobody, and works on the next try', async () => {
    mocks.api.mockResolvedValueOnce(new Response(null, { status: 500 }))
    const { save, saved, open: shown, busy, error } = open(EDIT)
    await save({ durationSeconds: 1200 })
    expect(shown.value).toBe(true)
    expect(busy.value).toBe(false)
    expect(error.value).toBe('The session could not be changed. Try again.')
    expect(saved).not.toHaveBeenCalled()

    await save({ durationSeconds: 1200 })
    expect(error.value).toBeNull()
    expect(shown.value).toBe(false)
    expect(saved).toHaveBeenCalledOnce()
  })

  it.each([
    ['adding', ADD, (editor) => editor.add(10, { startedAt: START, durationMinutes: 30 }), 'The session could not be added. Try again.'],
    ['moving', MOVE, (editor) => editor.move(START), 'The sitting could not be moved. Try again.'],
    ['deleting', DELETE, (editor) => editor.remove(), 'The sitting could not be deleted. Try again.'],
  ] as [string, SessionEdit, (editor: ReturnType<typeof open>) => Promise<void> | undefined, string][])(
    'says that %s failed when it did',
    async (_what, edit, change, message) => {
      mocks.api.mockResolvedValue(new Response(null, { status: 500 }))
      const editor = open(edit)
      await change(editor)
      expect(editor.error.value).toBe(message)
    },
  )

  it('words a server that cannot be reached as the failed change', async () => {
    mocks.api.mockRejectedValue(new NetworkError('fetch failed'))
    const { save, error } = open(EDIT)
    await save({ durationSeconds: 1200 })
    expect(error.value).toBe('The session could not be changed. Try again.')
  })

  it('passes on what the server says about a merged book', async () => {
    mocks.api.mockResolvedValue(Response.json({ errorCode: 'BOOK_MERGED', message: 'Merged' }, { status: 409 }))
    const { remove, error } = open(DELETE)
    await remove()
    expect(error.value).toBe('This book was merged into another book.')
  })

  it('forgets the last problem when the next change begins', async () => {
    mocks.api.mockResolvedValueOnce(new Response(null, { status: 500 }))
    const { save, begin, error } = open(EDIT)
    await save({ durationSeconds: 1200 })
    begin(MOVE)
    expect(error.value).toBeNull()
  })

  it('does one thing at a time', async () => {
    let answer: (response: Response) => void = () => {}
    mocks.api.mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)))
    const { save, begin, editing, busy, saved } = open(EDIT)
    const first = save({ durationSeconds: 1200 })
    expect(busy.value).toBe(true)

    await save({ durationSeconds: 1200 })
    begin(DELETE)
    expect(editing.value).toBe(EDIT)
    expect(mocks.api).toHaveBeenCalledOnce()

    answer(Response.json({ id: 8, startedAt: START }))
    await first
    expect(busy.value).toBe(false)
    expect(saved).toHaveBeenCalledOnce()
  })
})
