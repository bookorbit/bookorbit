<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useOpenInNewTab } from '@/composables/useOpenInNewTab'
import { BookOpen, BookText, ExternalLink, FolderInput, FolderPlus, Pencil, RefreshCw, Send, Trash2 } from '@lucide/vue'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraryPermissions } from '@/features/library/composables/useLibraryPermissions'
import { useRefreshMetadata } from '@/features/book/composables/useRefreshMetadata'
import { useBookRefreshFeedback } from '@/features/book/composables/useBookRefreshFeedback'
import { useRefreshingBooks } from '@/features/book/composables/useRefreshingBooks'
import { detectChangedColumns, mergeBookCardWithDetail } from '@/features/book/lib/book-card-mapper'
import SendBookDialog from '@/features/email/components/SendBookDialog.vue'
import type { BookCard } from '@bookorbit/types'

type BookActionType = 'quick-view' | 'add-to-collection' | 'move-to-library' | 'delete'

const props = defineProps<{
  book: BookCard | null
  position: { x: number; y: number } | null
}>()

const emit = defineEmits<{
  action: [book: BookCard, type: BookActionType]
  'update:book': [updated: BookCard]
  close: []
}>()

const router = useRouter()
const { openInNewTab } = useOpenInNewTab()
const { t } = useI18n()
const { hasPermission } = usePermissions()
const { hasLibraryPermission, isReadOnlyLibrary } = useLibraryPermissions()
const canEditMetadata = computed(() => hasLibraryPermission('library_edit_metadata', props.book?.libraryId, 'editor'))
const canDeleteBook = computed(() => hasLibraryPermission('library_delete_books', props.book?.libraryId, 'editor'))
const { refreshWithFeedback, refreshing } = useRefreshMetadata()
const refreshFeedback = useBookRefreshFeedback()
const { isRefreshing } = useRefreshingBooks()

const menuRef = ref<HTMLElement | null>(null)
const menuSize = ref({ width: 180, height: 240 })
const showSendDialog = ref(false)
const anyRefreshing = computed(() => {
  if (!props.book) return refreshing.value
  return refreshing.value || isRefreshing(props.book.id)
})

const adjustedX = computed(() => {
  if (!props.position) return 0
  return Math.max(8, Math.min(props.position.x, window.innerWidth - menuSize.value.width - 8))
})

const adjustedY = computed(() => {
  if (!props.position) return 0
  return Math.max(8, Math.min(props.position.y, window.innerHeight - menuSize.value.height - 8))
})

function closeMenu(): void {
  emit('close')
}

async function measureMenu(): Promise<void> {
  await nextTick()
  if (!menuRef.value) return
  menuSize.value = {
    width: menuRef.value.offsetWidth,
    height: menuRef.value.offsetHeight,
  }
}

function handleDocumentClick(event: MouseEvent): void {
  if (!props.position) return
  const target = event.target as Node | null
  if (menuRef.value?.contains(target)) return
  closeMenu()
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && props.position) {
    event.preventDefault()
    closeMenu()
  }
}

function handleScroll(): void {
  if (props.position) closeMenu()
}

function emitAction(type: BookActionType): void {
  if (!props.book) return
  emit('action', props.book, type)
  closeMenu()
}

function openBookDetails(): void {
  if (!props.book) return
  router.push({ name: 'book-detail', params: { bookId: props.book.id } })
  closeMenu()
}

function openBookDetailsInNewTab(): void {
  if (!props.book) return
  openInNewTab({ name: 'book-detail', params: { bookId: props.book.id } })
  closeMenu()
}

function openEditMetadata(): void {
  if (!props.book) return
  router.push({ name: 'book-detail', params: { bookId: props.book.id }, query: { tab: 'edit' } })
  closeMenu()
}

async function refreshMetadata(): Promise<void> {
  const currentBook = props.book
  if (!currentBook) return
  refreshFeedback.markRefreshing(currentBook.id)
  const updated = await refreshWithFeedback(currentBook.id)
  if (updated) {
    const merged = mergeBookCardWithDetail(currentBook, updated)
    refreshFeedback.markSuccess(currentBook.id, detectChangedColumns(currentBook, merged))
    emit('update:book', merged)
  } else {
    refreshFeedback.markFailed(currentBook.id)
  }
  closeMenu()
}

function handleDeleteBook(): void {
  emitAction('delete')
}

function openSendDialog(): void {
  showSendDialog.value = true
  closeMenu()
}

watch(
  () => props.position,
  (position) => {
    if (position) {
      void measureMenu()
    }
  },
)

onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
  document.addEventListener('keydown', handleKeydown)
  window.addEventListener('scroll', handleScroll, true)
  window.addEventListener('resize', handleScroll)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocumentClick)
  document.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('scroll', handleScroll, true)
  window.removeEventListener('resize', handleScroll)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="book && position"
      ref="menuRef"
      class="fixed z-[100] min-w-[180px] rounded-md border border-border bg-popover p-1 shadow-md"
      :style="{ top: `${adjustedY}px`, left: `${adjustedX}px` }"
    >
      <button class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-accent" @click="emitAction('quick-view')">
        <BookOpen :size="14" />
        {{ t('book.table.actions.quickView') }}
      </button>
      <button class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-accent" @click="openBookDetails">
        <BookText :size="14" />
        {{ t('book.table.actions.bookDetails') }}
      </button>
      <button class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-accent" @click="openBookDetailsInNewTab">
        <ExternalLink :size="14" />
        {{ t('common.openInNewTab') }}
      </button>
      <button
        v-if="canEditMetadata"
        class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-accent"
        @click="openEditMetadata"
      >
        <Pencil :size="14" />
        {{ t('book.table.actions.editMetadata') }}
      </button>
      <button
        v-if="canEditMetadata"
        class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-accent"
        :disabled="anyRefreshing"
        @click="refreshMetadata"
      >
        <RefreshCw :size="14" :class="{ 'animate-spin': anyRefreshing }" />
        {{ t('book.table.actions.refreshMetadata') }}
      </button>
      <button
        class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-accent"
        @click="emitAction('add-to-collection')"
      >
        <FolderPlus :size="14" />
        {{ t('book.table.actions.addToCollection') }}
      </button>
      <button
        v-if="canEditMetadata"
        class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-accent"
        :disabled="isReadOnlyLibrary(book?.libraryId)"
        :title="isReadOnlyLibrary(book?.libraryId) ? t('library.readOnly.reason') : undefined"
        @click="emitAction('move-to-library')"
      >
        <FolderInput :size="14" />
        {{ t('book.move.action') }}
      </button>
      <button
        v-if="hasPermission('email_send')"
        class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm hover:bg-accent"
        @click="openSendDialog"
      >
        <Send :size="14" />
        {{ t('book.table.actions.sendToDevice') }}
      </button>
      <button
        v-if="canDeleteBook"
        class="flex w-full items-center gap-2 rounded-xs px-2 py-1.5 text-left text-sm text-destructive hover:bg-accent"
        @click="handleDeleteBook"
      >
        <Trash2 :size="14" />
        {{ t('common.delete') }}
      </button>
    </div>
  </Teleport>

  <SendBookDialog
    v-if="book && showSendDialog"
    :selection-payload="{ bookIds: [book.id] }"
    :selected-count="1"
    :book-files="book.files"
    :book-title="book.title ?? undefined"
    :book-authors="book.authors.join(', ') || undefined"
    :open="showSendDialog"
    @update:open="showSendDialog = $event"
  />
</template>
