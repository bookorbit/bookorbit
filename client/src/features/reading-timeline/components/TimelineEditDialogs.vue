<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import SessionFormDialog from '@/features/book/components/session/SessionFormDialog.vue'
import type { NewReadingSession, ReadingSessionPatch } from '@/features/book/api/reading-sessions.api'
import { sessionBookFromTimeline, type SessionBook } from '@/features/book/lib/session-book'
import { DEVICE_LABEL_KEYS } from '@/features/statistics/my-reading/lib/devices'
import TimelineDeleteDialog from './TimelineDeleteDialog.vue'
import TimelineMoveDialog from './TimelineMoveDialog.vue'
import type { useSessionEditing } from '../composables/useSessionEditing'
import { useTimelineContext } from '../lib/timeline-context'

/** `book` is the one the page is filtered to; `recent` is offered when a new session has none. */
const props = defineProps<{ editor: ReturnType<typeof useSessionEditing>; book: SessionBook | null; recent: SessionBook[] }>()

const { t } = useI18n()
const { timezone, bookOf } = useTimelineContext()

const { editing, open, busy, error } = props.editor
const sitting = computed(() => (editing.value && editing.value.kind !== 'add' ? editing.value.sitting : null))
const session = computed(() => (editing.value?.kind === 'edit' ? editing.value.session : null))
const sittingBook = computed(() => {
  const own = sitting.value ? bookOf(sitting.value.bookId) : null
  return own ? sessionBookFromTimeline(own) : null
})
/** Named only where a device can send the session again. */
const device = computed(() => {
  const source = session.value?.device
  return source && source !== 'manual' && source !== 'web' && source !== 'unknown' ? t(DEVICE_LABEL_KEYS[source]) : null
})

function handleAdd(bookId: number, draft: NewReadingSession) {
  void props.editor.add(bookId, draft)
}

function handleSave(patch: ReadingSessionPatch) {
  void props.editor.save(patch)
}

function handleMove(startedAt: string) {
  void props.editor.move(startedAt)
}

function handleDelete() {
  void props.editor.remove()
}
</script>

<template>
  <SessionFormDialog
    v-if="editing?.kind === 'add'"
    v-model:open="open"
    :book="book"
    show-book
    :recent-books="recent"
    :day="editing.day"
    :time-zone="timezone"
    :busy="busy"
    :error="error"
    @add="handleAdd"
  />
  <SessionFormDialog
    v-else-if="editing?.kind === 'edit'"
    v-model:open="open"
    :session="session"
    :book="sittingBook"
    show-book
    :time-zone="timezone"
    :device="device"
    :listening="editing.sitting.medium === 'listening'"
    :busy="busy"
    :error="error"
    @save="handleSave"
  />
  <TimelineMoveDialog
    v-else-if="editing?.kind === 'move'"
    v-model:open="open"
    :sitting="editing.sitting"
    :book="sittingBook"
    :time-zone="timezone"
    :busy="busy"
    :error="error"
    @move="handleMove"
  />
  <TimelineDeleteDialog
    v-else-if="editing?.kind === 'delete'"
    v-model:open="open"
    :sitting="editing.sitting"
    :book="sittingBook"
    :time-zone="timezone"
    :busy="busy"
    :error="error"
    @confirm="handleDelete"
  />
</template>
