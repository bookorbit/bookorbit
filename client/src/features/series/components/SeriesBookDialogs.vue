<script setup lang="ts">
import { ref } from 'vue'
import type { BookCard } from '@bookorbit/types'
import AddToCollectionSheet from '@/features/collection/components/AddToCollectionSheet.vue'
import BookQuickView from '@/features/book/components/BookQuickView.vue'
import DeleteBookDialog from '@/features/book/components/DeleteBookDialog.vue'
import { useDeleteBook } from '@/features/book/composables/useDeleteBook'

/** What a card's actions open on a series or magazine page. The page passes the action on through `run`. */
const emit = defineEmits<{ deleted: [bookId: number] }>()

// 'move-to-library' is part of the shared card contract; these pages do not
// opt in, so it never fires here.
type BookActionType = 'quick-view' | 'add-to-collection' | 'move-to-library' | 'delete'

const addToCollectionOpen = ref(false)
const addToCollectionBookId = ref<number | null>(null)
const quickViewBookId = ref<number | null>(null)
const quickViewOpen = ref(false)

const {
  pendingId: deleteBookId,
  deleting: deletingBook,
  editions: deleteEditions,
  promptDelete,
  cancelDelete,
  confirmDelete,
} = useDeleteBook((id) => emit('deleted', id))

function run(book: BookCard, action: BookActionType) {
  if (action === 'quick-view') {
    addToCollectionOpen.value = false
    addToCollectionBookId.value = null
    quickViewBookId.value = book.id
    quickViewOpen.value = true
    return
  }

  if (action === 'add-to-collection') {
    addToCollectionBookId.value = book.id
    addToCollectionOpen.value = true
    return
  }

  if (action === 'delete') promptDelete(book.id, book)
}

function handleAddToCollectionOpenChange(open: boolean) {
  addToCollectionOpen.value = open
  if (!open) addToCollectionBookId.value = null
}

function handleQuickViewOpenChange(open: boolean) {
  quickViewOpen.value = open
}

function handleQuickViewAction(action: BookActionType) {
  if (quickViewBookId.value !== null) run({ id: quickViewBookId.value } as BookCard, action)
}

defineExpose({ run })
</script>

<template>
  <AddToCollectionSheet
    :open="addToCollectionOpen"
    :selection-payload="{ bookIds: addToCollectionBookId ? [addToCollectionBookId] : [] }"
    :selected-count="addToCollectionBookId ? 1 : 0"
    @update:open="handleAddToCollectionOpenChange"
  />

  <BookQuickView :book-id="quickViewBookId" :open="quickViewOpen" @update:open="handleQuickViewOpenChange" @action="handleQuickViewAction" />

  <DeleteBookDialog
    :open="deleteBookId !== null"
    :deleting="deletingBook"
    :editions="deleteEditions"
    @confirm="confirmDelete"
    @cancel="cancelDelete"
  />
</template>
