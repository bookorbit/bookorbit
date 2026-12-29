<script setup lang="ts">
import { ref } from 'vue'
import { Bookmark, Ellipsis, Pencil, Trash2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import type { AudioBookmark } from '../composables/useAudioBookmarks'
import { formatClock } from '../lib/timeline'
import BookmarkEditDialog from './BookmarkEditDialog.vue'

const { t } = useI18n()
const player = useAudiobookPlayer()
const editing = ref<AudioBookmark | null>(null)

function handleJump(bookmark: AudioBookmark) {
  player.seekTo(bookmark.positionMs / 1000, { undoable: true })
}
function handleEdit(bookmark: AudioBookmark) {
  editing.value = bookmark
}
async function handleDelete(bookmark: AudioBookmark) {
  try {
    await player.removeBookmark(bookmark.id)
    toast.success(t('audioPlayer.bookmarks.deleted'))
  } catch {
    toast.error(t('audioPlayer.bookmarks.deleteFailed'))
  }
}
function handleCancel() {
  editing.value = null
}
async function handleSave(patch: { title: string; note: string | null }) {
  const bookmark = editing.value
  editing.value = null
  if (!bookmark) return
  const saved = await player.updateBookmark(bookmark.id, patch)
  if (!saved) toast.error(t('audioPlayer.bookmarks.saveFailed'))
}
</script>

<template>
  <div class="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
    <div v-if="player.bookmarks.value.length === 0" class="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <Bookmark class="size-6 text-muted-foreground" aria-hidden="true" />
      <p class="text-sm font-medium text-foreground">{{ t('audioPlayer.bookmarks.empty') }}</p>
      <p class="text-xs text-muted-foreground">{{ t('audioPlayer.bookmarks.emptyHint') }}</p>
    </div>
    <ul v-else class="flex flex-col gap-0.5">
      <li v-for="bookmark in player.bookmarks.value" :key="bookmark.id" class="flex min-h-[52px] items-center gap-1 rounded-lg hover:bg-foreground/5">
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :aria-label="t('audioPlayer.bookmarks.jump', { title: bookmark.title, time: formatClock(bookmark.positionMs / 1000) })"
          @click="handleJump(bookmark)"
        >
          <Bookmark class="size-4 shrink-0 fill-current text-primary" aria-hidden="true" />
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="text-sm break-words text-foreground">{{ bookmark.title }}</span>
            <span v-if="bookmark.note" class="text-xs break-words whitespace-pre-line text-muted-foreground">{{ bookmark.note }}</span>
          </span>
          <span class="shrink-0 text-xs text-muted-foreground tabular-nums">{{ formatClock(bookmark.positionMs / 1000) }}</span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              :aria-label="t('audioPlayer.bookmarks.actions', { title: bookmark.title })"
              class="me-1 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Ellipsis class="size-4" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem @click="handleEdit(bookmark)">
              <Pencil class="me-2 size-4" aria-hidden="true" />
              {{ t('audioPlayer.bookmarks.edit') }}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem class="text-destructive focus:text-destructive" @click="handleDelete(bookmark)">
              <Trash2 class="me-2 size-4" aria-hidden="true" />
              {{ t('common.delete') }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </li>
    </ul>
    <BookmarkEditDialog :bookmark="editing" @save="handleSave" @cancel="handleCancel" />
  </div>
</template>
