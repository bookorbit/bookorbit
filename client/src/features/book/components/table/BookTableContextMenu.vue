<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useOpenInNewTab } from '@/composables/useOpenInNewTab'
import { BookOpen, BookText, ExternalLink, FolderCog, FolderInput, FolderPlus, Pencil, RefreshCw, Send, Tablet, Trash2 } from '@lucide/vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraryPermissions } from '@/features/library/composables/useLibraryPermissions'
import { useRefreshMetadata } from '@/features/book/composables/useRefreshMetadata'
import { useBookRefreshFeedback } from '@/features/book/composables/useBookRefreshFeedback'
import { useRefreshingBooks } from '@/features/book/composables/useRefreshingBooks'
import { detectChangedColumns, mergeBookCardWithDetail } from '@/features/book/lib/book-card-mapper'
import SendBookDialog from '@/features/email/components/SendBookDialog.vue'
import SendToRemarkableDialog from '@/features/remarkable/components/SendToRemarkableDialog.vue'
import { hasRemarkableFormat, useRemarkableSend } from '@/features/remarkable/composables/useRemarkableSend'
import BookCreateMenuItems from '../BookCreateMenuItems.vue'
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

const open = computed(() => props.book !== null && props.position !== null)
/** The book the Send dialog is for: it stays open after the menu, and the menu's book, have gone. */
const sendBook = ref<BookCard | null>(null)
const remarkableBook = ref<BookCard | null>(null)
const { canSendToRemarkable, ensureSettingsLoaded: ensureRemarkableLoaded } = useRemarkableSend()
const showSendToRemarkable = computed(() => canSendToRemarkable.value && hasRemarkableFormat(props.book?.files))
const anyRefreshing = computed(() => {
  if (!props.book) return refreshing.value
  return refreshing.value || isRefreshing(props.book.id)
})
const anchorStyle = computed(() => (props.position ? { top: `${props.position.y}px`, left: `${props.position.x}px` } : undefined))

/** Choosing an item, Escape and a click elsewhere all close the menu through here. */
function handleOpenChange(next: boolean): void {
  if (!next && open.value) emit('close')
}

/**
 * The menu opens under the pointer and stays non-modal, so a right-click on another row lands on
 * that row and moves the menu there. Scrolling the page would leave it floating over the wrong row.
 */
function handleScroll(event: Event): void {
  if (!open.value) return
  const target = event.target
  if (target instanceof Element && target.closest('[role="menu"]')) return
  emit('close')
}

function handleResize(): void {
  if (open.value) emit('close')
}

function emitAction(type: BookActionType): void {
  if (!props.book) return
  emit('action', props.book, type)
}

function handleQuickView(): void {
  emitAction('quick-view')
}

function handleAddToCollection(): void {
  emitAction('add-to-collection')
}

function handleMoveToLibrary(): void {
  emitAction('move-to-library')
}

function handleDeleteBook(): void {
  emitAction('delete')
}

function openBookDetails(): void {
  if (!props.book) return
  void router.push({ name: 'book-detail', params: { bookId: props.book.id } })
}

function openBookDetailsInNewTab(): void {
  if (!props.book) return
  openInNewTab({ name: 'book-detail', params: { bookId: props.book.id } })
}

function openEditMetadata(): void {
  if (!props.book) return
  void router.push({ name: 'book-detail', params: { bookId: props.book.id }, query: { tab: 'edit' } })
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
}

function openSendDialog(): void {
  sendBook.value = props.book
}

function handleSendOpenChange(next: boolean): void {
  if (!next) sendBook.value = null
}

function openRemarkableDialog(): void {
  remarkableBook.value = props.book
}

function handleRemarkableOpenChange(next: boolean): void {
  if (!next) remarkableBook.value = null
}

onMounted(() => {
  void ensureRemarkableLoaded()
  window.addEventListener('scroll', handleScroll, true)
  window.addEventListener('resize', handleResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', handleScroll, true)
  window.removeEventListener('resize', handleResize)
})
</script>

<template>
  <DropdownMenu :open="open" :modal="false" @update:open="handleOpenChange">
    <DropdownMenuTrigger as-child>
      <span class="pointer-events-none fixed size-0" :style="anchorStyle" aria-hidden="true" tabindex="-1" data-testid="table-context-anchor" />
    </DropdownMenuTrigger>
    <DropdownMenuContent v-if="book" align="start" side="bottom" :side-offset="0" class="min-w-[180px]" data-testid="table-context-menu">
      <DropdownMenuItem @click="handleQuickView">
        <BookOpen class="size-4 mr-2" />
        {{ t('book.table.actions.quickView') }}
      </DropdownMenuItem>
      <DropdownMenuItem @click="openBookDetails">
        <BookText class="size-4 mr-2" />
        {{ t('book.table.actions.bookDetails') }}
      </DropdownMenuItem>
      <DropdownMenuItem @click="openBookDetailsInNewTab">
        <ExternalLink class="size-4 mr-2" />
        {{ t('common.openInNewTab') }}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuSub v-if="canEditMetadata">
        <DropdownMenuSubTrigger data-testid="book-menu-organize">
          <FolderCog class="size-4 mr-2" />
          {{ t('book.actions.organize') }}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem @click="handleAddToCollection">
            <FolderPlus class="size-4 mr-2" />
            {{ t('book.table.actions.addToCollection') }}
          </DropdownMenuItem>
          <DropdownMenuItem
            :disabled="isReadOnlyLibrary(book.libraryId)"
            :title="isReadOnlyLibrary(book.libraryId) ? t('library.readOnly.reason') : undefined"
            @click="handleMoveToLibrary"
          >
            <FolderInput class="size-4 mr-2" />
            {{ t('book.move.action') }}
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem v-else @click="handleAddToCollection">
        <FolderPlus class="size-4 mr-2" />
        {{ t('book.table.actions.addToCollection') }}
      </DropdownMenuItem>
      <DropdownMenuSub v-if="canEditMetadata">
        <DropdownMenuSubTrigger data-testid="book-menu-metadata">
          <Pencil class="size-4 mr-2" />
          {{ t('book.actions.metadata') }}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem @click="openEditMetadata">
            <Pencil class="size-4 mr-2" />
            {{ t('book.table.actions.editMetadata') }}
          </DropdownMenuItem>
          <DropdownMenuItem :disabled="anyRefreshing" @click="refreshMetadata">
            <RefreshCw class="size-4 mr-2" :class="{ 'animate-spin': anyRefreshing }" />
            {{ t('book.table.actions.refreshMetadata') }}
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <BookCreateMenuItems :book="book" />
      <DropdownMenuItem v-if="hasPermission('email_send')" @click="openSendDialog">
        <Send class="size-4 mr-2" />
        {{ t('book.table.actions.sendToDevice') }}
      </DropdownMenuItem>
      <DropdownMenuItem v-if="showSendToRemarkable" @click="openRemarkableDialog">
        <Tablet class="size-4 mr-2" />
        {{ t('remarkable.send.menuItem') }}
      </DropdownMenuItem>
      <DropdownMenuSeparator v-if="canDeleteBook" />
      <DropdownMenuItem v-if="canDeleteBook" class="text-destructive focus:text-destructive" @click="handleDeleteBook">
        <Trash2 class="size-4 mr-2" />
        {{ t('common.delete') }}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>

  <SendBookDialog
    v-if="sendBook"
    :selection-payload="{ bookIds: [sendBook.id] }"
    :selected-count="1"
    :book-files="sendBook.files"
    :book-title="sendBook.title ?? undefined"
    :book-authors="sendBook.authors.join(', ') || undefined"
    :open="true"
    @update:open="handleSendOpenChange"
  />

  <SendToRemarkableDialog
    v-if="remarkableBook"
    :open="true"
    :book-id="remarkableBook.id"
    :book-title="remarkableBook.title ?? undefined"
    @update:open="handleRemarkableOpenChange"
  />
</template>
