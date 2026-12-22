import { ref, shallowRef } from 'vue'
import type { ReadingTimelineSession, ReadingTimelineSitting } from '@bookorbit/types'
import {
  createReadingSession,
  deleteReadingSessions,
  moveReadingSessions,
  updateReadingSession,
  type NewReadingSession,
  type ReadingSessionPatch,
} from '@/features/book/api/reading-sessions.api'
import { errorMessage } from '@/lib/api-json'

/** What the reader is changing. Kept until the next one, so a closing dialog does not lose its text. */
export type SessionEdit =
  | { kind: 'add'; day: string | null }
  | { kind: 'edit'; sitting: ReadingTimelineSitting; session: ReadingTimelineSession }
  | { kind: 'move'; sitting: ReadingTimelineSitting }
  | { kind: 'delete'; sitting: ReadingTimelineSitting }

/** One dialog at a time over the Timeline. `saved` gets the change and when the session starts now: null once it is deleted. */
export function useSessionEditing(saved: (change: SessionEdit, startedAt: string | null) => void) {
  const editing = shallowRef<SessionEdit | null>(null)
  const open = ref(false)
  const busy = ref(false)
  const error = ref<string | null>(null)

  function begin(next: SessionEdit) {
    if (busy.value) return
    editing.value = next
    error.value = null
    open.value = true
  }

  async function run(change: () => Promise<string | null>) {
    const current = editing.value
    if (busy.value || !current) return
    busy.value = true
    error.value = null
    try {
      const startedAt = await change()
      open.value = false
      saved(current, startedAt)
    } catch (reason) {
      error.value = errorMessage(reason, `readingSession.failed.${current.kind}`)
    } finally {
      busy.value = false
    }
  }

  function add(bookId: number, session: NewReadingSession) {
    return run(async () => (await createReadingSession(bookId, session)).startedAt)
  }

  function save(patch: ReadingSessionPatch) {
    const current = editing.value
    if (current?.kind !== 'edit') return
    return run(async () => (await updateReadingSession(current.sitting.bookId, current.session.id, patch)).startedAt)
  }

  function move(startedAt: string) {
    const current = editing.value
    if (current?.kind !== 'move') return
    return run(async () => {
      await moveReadingSessions(current.sitting.bookId, sessionIds(current.sitting), startedAt)
      return startedAt
    })
  }

  function remove() {
    const current = editing.value
    if (current?.kind !== 'delete') return
    return run(async () => {
      await deleteReadingSessions(current.sitting.bookId, sessionIds(current.sitting))
      return null
    })
  }

  return { editing, open, busy, error, begin, add, save, move, remove }
}

function sessionIds(sitting: ReadingTimelineSitting): number[] {
  return sitting.sessions.map((session) => session.id)
}
