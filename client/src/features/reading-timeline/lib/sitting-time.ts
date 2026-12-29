import type { ReadingTimelineSitting } from '@bookorbit/types'
import { clockSpan } from './timeline-format'

/** When its first session began, also when that was before the midnight the sitting is cut at. */
export function sittingStart(sitting: ReadingTimelineSitting): Date {
  return new Date(Math.min(...sitting.sessions.map((session) => new Date(session.startedAt).getTime())))
}

/** The whole span of its sessions, since moving and deleting act on all of each one. */
export function sittingTime(sitting: ReadingTimelineSitting, timeZone: string, t: Parameters<typeof clockSpan>[3]): string {
  const end = new Date(Math.max(...sitting.sessions.map((session) => new Date(session.endedAt).getTime())))
  return clockSpan(sittingStart(sitting).toISOString(), end.toISOString(), timeZone, t)
}

/** All the time its sessions took, also what fell on the other side of midnight. */
export function sittingSeconds(sitting: ReadingTimelineSitting): number {
  return sitting.sessions.reduce((sum, session) => sum + session.durationSeconds, 0)
}
