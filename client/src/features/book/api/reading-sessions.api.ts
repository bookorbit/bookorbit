import type { BookReadingSession } from '@bookorbit/types'
import { apiJson, apiSend, jsonBody } from '@/lib/api-json'

export interface NewReadingSession {
  startedAt: string
  durationMinutes: number
  endProgress?: number
  format?: string
}

/** Only the fields that change. */
export interface ReadingSessionPatch {
  startedAt?: string
  durationSeconds?: number
  endProgress?: number | null
}

export function createReadingSession(bookId: number, session: NewReadingSession): Promise<BookReadingSession> {
  return apiJson(`/api/v1/books/${bookId}/sessions`, jsonBody('POST', session), 'readingSession.failed.add')
}

export function updateReadingSession(bookId: number, sessionId: number, patch: ReadingSessionPatch): Promise<BookReadingSession> {
  return apiJson(`/api/v1/books/${bookId}/sessions/${sessionId}`, jsonBody('PATCH', patch), 'readingSession.failed.edit')
}

/** Moves the sessions together, so the earliest starts at `startedAt`. */
export function moveReadingSessions(bookId: number, sessionIds: number[], startedAt: string): Promise<void> {
  return apiSend(`/api/v1/books/${bookId}/sessions/move`, jsonBody('POST', { sessionIds, startedAt }), 'readingSession.failed.move')
}

export function deleteReadingSessions(bookId: number, sessionIds: number[]): Promise<void> {
  return apiSend(`/api/v1/books/${bookId}/sessions/delete`, jsonBody('POST', { sessionIds }), 'readingSession.failed.delete')
}
