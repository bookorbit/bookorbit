<script setup lang="ts">
import type { AnnotationItem } from '@bookorbit/types'
import PdfBookmarksPanel from './PdfBookmarksPanel.vue'
import PdfNotesPanel from './PdfNotesPanel.vue'
import PdfOutlinePane from './PdfOutlinePane.vue'
import PdfSearchPanel from './PdfSearchPanel.vue'
import PdfThumbnailGrid from './PdfThumbnailGrid.vue'
import type { PdfPageBookmark } from '../composables/usePdfBookmarks'
import type { PdfSidebarTab } from '../composables/usePdfSidebarLayout'

defineProps<{
  activeTab: PdfSidebarTab
  active: boolean
  currentPage: number
  totalPages: number
  annotations: AnnotationItem[]
  loadError?: boolean
  loading?: boolean
  loadingMore?: boolean
  hasMore?: boolean
  bookmarks: PdfPageBookmark[]
  visiblePages: readonly number[]
  bookmarksLoading?: boolean
  bookmarksLoadError?: boolean
}>()

const emit = defineEmits<{
  selectPage: [pageIndex: number]
  navigateHighlight: [annotation: AnnotationItem]
  deleteHighlight: [id: number]
  retryHighlights: []
  loadMoreHighlights: []
  navigateBookmark: [bookmark: PdfPageBookmark]
  editBookmark: [bookmark: PdfPageBookmark]
  deleteBookmark: [id: number]
  retryBookmarks: []
}>()

function handleSelectPage(pageIndex: number) {
  emit('selectPage', pageIndex)
}

function handleNavigateHighlight(annotation: AnnotationItem) {
  emit('navigateHighlight', annotation)
}

function handleDeleteHighlight(id: number) {
  emit('deleteHighlight', id)
}

function handleRetryHighlights() {
  emit('retryHighlights')
}

function handleLoadMoreHighlights() {
  emit('loadMoreHighlights')
}

function handleNavigateBookmark(bookmark: PdfPageBookmark) {
  emit('navigateBookmark', bookmark)
}

function handleEditBookmark(bookmark: PdfPageBookmark) {
  emit('editBookmark', bookmark)
}

function handleDeleteBookmark(id: number) {
  emit('deleteBookmark', id)
}

function handleRetryBookmarks() {
  emit('retryBookmarks')
}
</script>

<template>
  <PdfThumbnailGrid v-if="activeTab === 'thumbnails'" :current-page="currentPage" :total-pages="totalPages" @select="handleSelectPage" />
  <PdfOutlinePane v-else-if="activeTab === 'contents'" :current-page="currentPage" />
  <PdfSearchPanel v-else-if="activeTab === 'search'" :active="active" />
  <PdfBookmarksPanel
    v-else-if="activeTab === 'bookmarks'"
    :bookmarks="bookmarks"
    :visible-pages="visiblePages"
    :loading="bookmarksLoading"
    :load-error="bookmarksLoadError"
    @navigate="handleNavigateBookmark"
    @edit="handleEditBookmark"
    @delete="handleDeleteBookmark"
    @retry="handleRetryBookmarks"
  />
  <PdfNotesPanel
    v-else
    :annotations="annotations"
    :load-error="loadError"
    :loading="loading"
    :loading-more="loadingMore"
    :has-more="hasMore"
    @navigate="handleNavigateHighlight"
    @delete="handleDeleteHighlight"
    @retry="handleRetryHighlights"
    @load-more="handleLoadMoreHighlights"
  />
</template>
