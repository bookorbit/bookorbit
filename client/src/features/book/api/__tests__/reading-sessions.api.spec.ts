import { beforeEach, describe, expect, it, vi } from 'vitest'
import { activateI18nLocale } from '@/i18n'
import type * as Api from '@/lib/api'
import { createReadingSession, deleteReadingSessions, moveReadingSessions, updateReadingSession } from '../reading-sessions.api'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))

vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof Api>()), api: mocks.api }))

const START = '2026-12-20T07:42:00.000Z'

function sent() {
  const [url, init] = mocks.api.mock.calls[0]!
  return { url, method: init?.method, body: JSON.parse(init?.body as string) as unknown, type: new Headers(init?.headers).get('content-type') }
}

beforeEach(() => {
  activateI18nLocale('en')
  mocks.api.mockReset()
})

describe('reading session requests', () => {
  it('adds a session to its book and gives back the stored one', async () => {
    mocks.api.mockResolvedValue(Response.json({ id: 7, startedAt: START }))
    const stored = await createReadingSession(10, { startedAt: START, durationMinutes: 30, endProgress: 48, format: 'epub' })

    expect(stored).toEqual({ id: 7, startedAt: START })
    expect(sent()).toEqual({
      url: '/api/v1/books/10/sessions',
      method: 'POST',
      body: { startedAt: START, durationMinutes: 30, endProgress: 48, format: 'epub' },
      type: 'application/json',
    })
  })

  it('changes one session, and sends a cleared progress as null', async () => {
    mocks.api.mockResolvedValue(Response.json({ id: 7, startedAt: START }))
    await updateReadingSession(10, 7, { endProgress: null })
    expect(sent()).toMatchObject({ url: '/api/v1/books/10/sessions/7', method: 'PATCH', body: { endProgress: null } })
  })

  it('moves the sessions it is given together, and expects nothing back', async () => {
    mocks.api.mockResolvedValue(new Response(null, { status: 204 }))
    await expect(moveReadingSessions(10, [7, 8], START)).resolves.toBeUndefined()
    expect(sent()).toMatchObject({ url: '/api/v1/books/10/sessions/move', method: 'POST', body: { sessionIds: [7, 8], startedAt: START } })
  })

  it('deletes the sessions it is given in one request, and expects nothing back', async () => {
    mocks.api.mockResolvedValue(new Response(null, { status: 204 }))
    await expect(deleteReadingSessions(10, [7, 8])).resolves.toBeUndefined()
    expect(sent()).toMatchObject({ url: '/api/v1/books/10/sessions/delete', method: 'POST', body: { sessionIds: [7, 8] } })
  })

  it.each([
    ['adding', () => createReadingSession(10, { startedAt: START, durationMinutes: 30 }), 'The session could not be added. Try again.'],
    ['changing', () => updateReadingSession(10, 7, { durationSeconds: 60 }), 'The session could not be changed. Try again.'],
    ['moving', () => moveReadingSessions(10, [7], START), 'The sitting could not be moved. Try again.'],
    ['deleting', () => deleteReadingSessions(10, [7]), 'The sitting could not be deleted. Try again.'],
  ])('says in the interface language that %s failed, and keeps the server text aside', async (_what, request, message) => {
    mocks.api.mockResolvedValue(Response.json({ message: 'startedAt cannot be in the future' }, { status: 400 }))
    await expect(request()).rejects.toMatchObject({ message, status: 400, serverMessage: 'startedAt cannot be in the future' })
  })
})
