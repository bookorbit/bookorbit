<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { BookOpen, ExternalLink, FolderPlus, MoreHorizontal, Pencil, RefreshCw, Send, Tablet, Trash2 } from '@lucide/vue'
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
import { Button } from '@/components/ui/button'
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
import { useBookCreateActions } from '../../composables/useBookCreateActions'
import type { BookCard } from '@bookorbit/types'

const props = defineProps<{
  book: BookCard
}>()

type BookActionType = 'quick-view' | 'add-to-collection' | 'delete'
const emit = defineEmits<{
  action: [type: BookActionType]
  'update:book': [updated: BookCard]
}>()

const router = useRouter()

const { t } = useI18n()
const { hasPermission } = usePermissions()
const { hasLibraryPermission } = useLibraryPermissions()
const canEditMetadata = computed(() => hasLibraryPermission('library_edit_metadata', props.book?.libraryId, 'editor'))
const canDeleteBook = computed(() => hasLibraryPermission('library_delete_books', props.book?.libraryId, 'editor'))
const { refreshWithFeedback, refreshing } = useRefreshMetadata()
const refreshFeedback = useBookRefreshFeedback()
const { isRefreshing } = useRefreshingBooks()
const showSendDialog = ref(false)
const showRemarkableDialog = ref(false)
const { canSendToRemarkable, ensureSettingsLoaded: ensureRemarkableLoaded } = useRemarkableSend()
const showSendToRemarkable = computed(() => canSendToRemarkable.value && hasRemarkableFormat(props.book?.files))
const anyRefreshing = computed(() => refreshing.value || isRefreshing(props.book.id))
const { offersStoryGuide, offersReadAloud } = useBookCreateActions(() => props.book)
/** The rule under Book Details only separates something; an account that can do nothing more gets none. */
const hasMoreActions = computed(
  () =>
    hasPermission('library_edit_metadata') ||
    canEditMetadata.value ||
    offersStoryGuide.value ||
    offersReadAloud.value ||
    hasPermission('email_send') ||
    showSendToRemarkable.value,
)

function handleAction(type: BookActionType) {
  emit('action', type)
}

function handleDeleteBook() {
  handleAction('delete')
}

function handleQuickView() {
  handleAction('quick-view')
}

function handleAddToCollection() {
  handleAction('add-to-collection')
}

function openBookDetails() {
  void router.push({ name: 'book-detail', params: { bookId: props.book.id } })
}

function openEditMetadata() {
  void router.push({ name: 'book-detail', params: { bookId: props.book.id }, query: { tab: 'edit' } })
}

function openSendDialog() {
  showSendDialog.value = true
}

function openRemarkableDialog() {
  showRemarkableDialog.value = true
}

function handleRemarkableOpenChange(next: boolean) {
  showRemarkableDialog.value = next
}

onMounted(() => {
  void ensureRemarkableLoaded()
})

async function handleRefresh() {
  refreshFeedback.markRefreshing(props.book.id)
  const updated = await refreshWithFeedback(props.book.id)
  if (updated) {
    const merged = mergeBookCardWithDetail(props.book, updated)
    refreshFeedback.markSuccess(props.book.id, detectChangedColumns(props.book, merged))
    emit('update:book', merged)
    return
  }
  refreshFeedback.markFailed(props.book.id)
}
</script>

<template>
  <div class="flex items-center gap-0.5">
    <DropdownMenu>
      <DropdownMenuTrigger as-child>
        <Button variant="ghost" size="icon" class="h-7 w-7 rounded-xs text-muted-foreground hover:text-foreground">
          <MoreHorizontal :size="14" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" class="min-w-44">
        <DropdownMenuItem @click="handleQuickView">
          <BookOpen :size="13" class="mr-2" />
          {{ t('book.table.actions.quickView') }}
        </DropdownMenuItem>
        <DropdownMenuItem @click="openBookDetails">
          <ExternalLink :size="13" class="mr-2" />
          {{ t('book.table.actions.bookDetails') }}
        </DropdownMenuItem>
        <DropdownMenuSeparator v-if="hasMoreActions" />
        <DropdownMenuItem v-if="hasPermission('library_edit_metadata')" @click="handleAddToCollection">
          <FolderPlus :size="13" class="mr-2" />
          {{ t('book.table.actions.addToCollection') }}
        </DropdownMenuItem>
        <DropdownMenuSub v-if="canEditMetadata">
          <DropdownMenuSubTrigger data-testid="book-menu-metadata">
            <Pencil :size="13" class="mr-2" />
            {{ t('book.actions.metadata') }}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem @click="openEditMetadata">
              <Pencil :size="13" class="mr-2" />
              {{ t('book.table.actions.editMetadata') }}
            </DropdownMenuItem>
            <DropdownMenuItem :disabled="anyRefreshing" @click="handleRefresh">
              <RefreshCw :size="13" class="mr-2" :class="{ 'animate-spin': anyRefreshing }" />
              {{ t('book.table.actions.refreshMetadata') }}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <BookCreateMenuItems :book="book" />
        <DropdownMenuItem v-if="hasPermission('email_send')" @click="openSendDialog">
          <Send :size="13" class="mr-2" />
          {{ t('book.table.actions.sendToDevice') }}
        </DropdownMenuItem>
        <DropdownMenuItem v-if="showSendToRemarkable" @click="openRemarkableDialog">
          <Tablet :size="13" class="mr-2" />
          {{ t('remarkable.send.menuItem') }}
        </DropdownMenuItem>
        <DropdownMenuSeparator v-if="canDeleteBook" />
        <DropdownMenuItem v-if="canDeleteBook" class="text-destructive focus:text-destructive" @click="handleDeleteBook">
          <Trash2 :size="13" class="mr-2" />
          {{ t('common.delete') }}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>

  <SendBookDialog
    v-if="showSendDialog"
    :selection-payload="{ bookIds: [book.id] }"
    :selected-count="1"
    :book-files="book.files"
    :book-title="book.title ?? undefined"
    :book-authors="book.authors.join(', ') || undefined"
    :open="showSendDialog"
    @update:open="showSendDialog = $event"
  />

  <SendToRemarkableDialog
    v-if="showRemarkableDialog"
    :open="showRemarkableDialog"
    :book-id="book.id"
    :book-title="book.title ?? undefined"
    @update:open="handleRemarkableOpenChange"
  />
</template>
