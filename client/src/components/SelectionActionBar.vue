<script setup lang="ts">
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import { computed, nextTick, ref, useSlots, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  AudioLines,
  BookOpen,
  Galaxy,
  Combine,
  Download,
  FileSpreadsheet,
  FolderInput,
  Link2,
  FolderMinus,
  FolderPlus,
  ImageDown,
  ImageUp,
  Lock,
  Loader2,
  Mail,
  Minimize2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  SquareArrowOutUpRight,
  SquarePen,
  Star,
  Trash2,
  Unlock,
  X,
} from '@lucide/vue'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import InputWithSuggestions from '@/components/ui/InputWithSuggestions.vue'
import IgnoreCacheCheckbox from '@/features/metadata-cache/components/IgnoreCacheCheckbox.vue'
import type { IgnoreCacheOptions } from '@/features/metadata-cache/lib/metadata-cache'
import { usePublisherSearch, useSeriesNameSearch, useLanguageSearch } from '@/features/book/composables/useMetadataFieldSearch'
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppInfo } from '@/features/settings/composables/useAppInfo'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import BulkReadingStateDialog from '@/features/book/components/BulkReadingStateDialog.vue'
import type { BulkReadingStatePatch } from '@/features/book/composables/useBookStatus'
import {
  BULK_EDITABLE_ARRAY_FIELDS,
  BULK_EDITABLE_FIELD_OPTIONS,
  type BulkEditableField,
  type BulkEditableValue,
} from '@/features/book/composables/useBookBulkActions'
import type { BulkRunInFlight } from '@/features/jobs/composables/useBulkRunTracker'
import { bulkRunLabel } from '@/features/jobs/lib/bulk-runs'
import { formatNumber } from '@/i18n/formatters'
import type { MergeSelectionState } from '@/features/book/lib/book-merge'
import type { LinkSelectionState } from '@/features/book/lib/book-link'
import { BOOK_LINK_MAX_MEMBERS, BOOK_MERGE_MAX_BOOKS, Permission, type BookGenerationKind } from '@bookorbit/types'

export type ExportScope = 'primary' | 'all' | 'audio'

const ICON_SIZE = 17

const BTN_ICON = 'text-foreground h-9 w-9 shrink-0 flex items-center justify-center rounded-full transition-colors'
const BTN_DISABLED = 'text-muted-foreground cursor-not-allowed'
const BTN_PRIMARY = 'text-foreground hover:bg-primary hover:text-primary-foreground'
const BTN_MUTED = 'text-foreground hover:bg-muted'
const BTN_DESTRUCTIVE = 'text-destructive hover:bg-destructive hover:text-destructive-foreground'
const BTN_TEXT_PRIMARY =
  'flex items-center gap-1.5 h-8 px-3 rounded-full text-sm font-medium text-foreground hover:bg-primary hover:text-primary-foreground transition-colors'
const BTN_TEXT_CANCEL = 'h-8 px-3 rounded-full text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors'
const BTN_TEXT_DESTRUCTIVE =
  'h-8 px-3 rounded-full text-sm font-medium text-destructive hover:bg-destructive hover:text-destructive-foreground transition-colors'
const DIVIDER = 'w-px h-5 bg-border mx-1 shrink-0'
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

const props = withDefaults(
  defineProps<{
    count: number
    visible: boolean
    inCollection?: boolean
    allowGeneration?: boolean
    allowSortTitleReset?: boolean
    sortTitleResetCount?: number
    inFlight?: BulkRunInFlight | null
    // Selection is query-scoped (all matching across pages), so individual ids aren't enumerable.
    queryScoped?: boolean
    metadataEditable?: boolean
    canDelete?: boolean
    readOnlySelection?: boolean
    /** Present when the user may merge books here; its reason says why this selection cannot be merged. */
    merge?: MergeSelectionState | null
    /** Present when the user may link books here; its reason says why this selection cannot be linked. */
    link?: LinkSelectionState | null
    /** The selection holds books linked with others, which a delete leaves alone (G6). */
    linkedSelected?: boolean
    /** Other editions of the selected books this user may delete; the confirmation offers to delete them too. */
    otherEditions?: number
  }>(),
  { metadataEditable: true, merge: null, link: null, linkedSelected: false, otherEditions: 0 },
)

const emit = defineEmits<{
  'add-to-collection': []
  'remove-from-collection': []
  edit: []
  'edit-individually': []
  send: []
  download: [scope: ExportScope]
  'export-metadata': []
  'open-generation': [kind: BookGenerationKind, event: Event]
  'refresh-metadata': [options: IgnoreCacheOptions]
  're-extract-cover': []
  'reset-sort-titles': []
  'embed-audio-cover': []
  'set-status': [patch: BulkReadingStatePatch]
  'set-rating': [rating: number | null]
  'set-field': [field: BulkEditableField, value: BulkEditableValue]
  'lock-metadata': [locked: boolean]
  'move-to-library': []
  merge: []
  link: []
  delete: [includeOtherEditions: boolean]
  exit: []
  /** Ask the bulk run in progress to stop. */
  'cancel-in-flight': []
  /** Stop following the bulk run in progress; it goes on in the background. */
  'hide-in-flight': []
}>()

const { t } = useI18n()
const { hasPermission, isDemoRestrictedAccount } = usePermissions()
const { storyGuides, readAloud, supportsFeature } = useAppInfo()
const { search: searchPublisher } = usePublisherSearch()
const { search: searchSeriesName } = useSeriesNameSearch()
const { search: searchLanguage } = useLanguageSearch()
const confirmingDelete = ref(false)
const deleteInput = ref('')
const includeOtherEditions = ref(false)
const exportMenuOpen = ref(false)
const ratingMenuOpen = ref(false)
const fieldMenuOpen = ref(false)
const refreshConfirmOpen = ref(false)
const resetSortTitlesOpen = ref(false)
const refreshIgnoreCache = ref(false)
const refreshConfirmButton = ref<HTMLButtonElement | null>(null)
const embedConfirmOpen = ref(false)
const embedConfirmButton = ref<HTMLButtonElement | null>(null)
const readingStateOpen = ref(false)
const bulkField = ref<BulkEditableField>('publisher')
const fieldValue = ref('')
const slots = useSlots()
const hasCustomContent = computed(() => Boolean(slots.content))
const canBulkActions = computed(() => !isDemoRestrictedAccount.value)
const canDownload = computed(() => hasPermission('library_download') && canBulkActions.value)
const canGenerate = computed(() => props.allowGeneration && !props.queryScoped && canBulkActions.value && supportsFeature('bulk-book-generation'))
const canGenerateReadAloud = computed(
  () => canGenerate.value && readAloud.value?.workerConfigured && hasPermission(Permission.LibraryGenerateReadAloud),
)
const canGenerateStoryGuide = computed(() => canGenerate.value && storyGuides.value?.building && hasPermission(Permission.LibraryGenerateStoryGuide))
const canEditMetadata = computed(() => hasPermission('library_edit_metadata') && canBulkActions.value && props.metadataEditable !== false)
const canMoveToLibrary = computed(() => hasPermission('library_edit_metadata') && canBulkActions.value && props.metadataEditable !== false)
const canMerge = computed(() => props.merge !== null && canBulkActions.value)
const canLink = computed(() => props.link !== null && canBulkActions.value)
const mergeDisabledText = computed(() => {
  if (props.readOnlySelection) return t('library.readOnly.reason')
  switch (props.merge?.disabledReason) {
    case 'queryScoped':
      return t('book.merge.disabled.queryScoped')
    case 'tooFew':
      return t('book.merge.disabled.tooFew')
    case 'tooMany':
      return t('book.merge.disabled.tooMany', { max: BOOK_MERGE_MAX_BOOKS })
    case 'notEditable':
      return t('book.merge.disabled.notEditable')
    default:
      return null
  }
})
const linkDisabledText = computed(() => {
  switch (props.link?.disabledReason) {
    case 'queryScoped':
      return t('book.editions.disabled.queryScoped')
    case 'tooFew':
      return t('book.editions.disabled.tooFew')
    case 'tooMany':
      return t('book.editions.disabled.tooMany', { max: BOOK_LINK_MAX_MEMBERS })
    case 'notEditable':
      return t('book.editions.disabled.notEditable')
    default:
      return null
  }
})
const canShowMoreMenu = computed(
  () =>
    canDownload.value ||
    canEditMetadata.value ||
    canMoveToLibrary.value ||
    canMerge.value ||
    canLink.value ||
    canGenerateReadAloud.value ||
    canGenerateStoryGuide.value,
)
const canShare = computed(() => hasPermission('email_send') || canDownload.value)
const numericFieldSelected = computed(() => bulkField.value === 'publishedYear')
const arrayFieldSelected = computed(() => (BULK_EDITABLE_ARRAY_FIELDS as readonly string[]).includes(bulkField.value))
const fieldValuePlaceholder = computed(() =>
  arrayFieldSelected.value ? t('components.selectionActionBar.fieldPlaceholderArray') : t('components.selectionActionBar.fieldPlaceholder'),
)
const typeaheadSearchFn = computed<((q: string) => Promise<string[]>) | null>(() => {
  if (bulkField.value === 'seriesName') return searchSeriesName
  if (bulkField.value === 'publisher') return searchPublisher
  if (bulkField.value === 'language') return searchLanguage
  return null
})

const inFlightLabel = computed(() => (props.inFlight ? bulkRunLabel(props.inFlight.kind) : ''))
const inFlightStatus = computed(() => {
  const run = props.inFlight
  if (!run) return ''
  if (run.cancelling) return t('jobsArea.bulk.cancelling')
  if (run.waiting) return t('jobsArea.bulk.waiting')
  return t('jobsArea.bulk.count', { processed: formatNumber(run.processed), total: formatNumber(run.total) })
})
/** Announced when the run changes state, not on every item, which would talk over everything else. */
const inFlightAnnouncement = computed(() => {
  const run = props.inFlight
  if (!run) return ''
  if (run.cancelling) return t('jobsArea.bulk.cancelling')
  return run.waiting ? t('jobsArea.bulk.waiting') : inFlightLabel.value
})

function onCreateReadAloud(event: Event) {
  emit('open-generation', 'book-read-aloud', event)
}

function onBuildStoryGuides(event: Event) {
  emit('open-generation', 'book-story-guide', event)
}

function handleCancelInFlight() {
  emit('cancel-in-flight')
}

function handleHideInFlight() {
  emit('hide-in-flight')
}

const canConfirmDelete = computed(() => props.canDelete && props.count > 0 && (props.count <= 50 || deleteInput.value === 'DELETE'))
const canApplyFieldValue = computed(() => {
  if (!numericFieldSelected.value) return true
  const trimmed = fieldValue.value.trim()
  return trimmed.length === 0 || !Number.isNaN(Number(trimmed))
})

function onExport(scope: ExportScope) {
  emit('download', scope)
  exportMenuOpen.value = false
}

function onConfirmDelete() {
  if (!canConfirmDelete.value) return
  emit('delete', props.otherEditions > 0 && includeOtherEditions.value)
  confirmingDelete.value = false
  deleteInput.value = ''
  includeOtherEditions.value = false
}

function openDeleteConfirmation() {
  confirmingDelete.value = true
}

function openReadingStateEditor() {
  readingStateOpen.value = true
}

function handleReadingStateOpenChange(open: boolean) {
  readingStateOpen.value = open
}

function handleReadingStateConfirm(patch: BulkReadingStatePatch) {
  emit('set-status', patch)
  readingStateOpen.value = false
}

function onSetRating(rating: number | null) {
  emit('set-rating', rating)
  ratingMenuOpen.value = false
}

function clearRating() {
  onSetRating(null)
}

function cancelDelete() {
  confirmingDelete.value = false
  deleteInput.value = ''
  includeOtherEditions.value = false
}

function lockAll() {
  emit('lock-metadata', true)
}

function unlockAll() {
  emit('lock-metadata', false)
}

function openFieldEditor() {
  if (props.count === 0) return
  fieldMenuOpen.value = true
}

async function onRefreshMetadata() {
  if (props.count === 0) return
  refreshIgnoreCache.value = false
  refreshConfirmOpen.value = true
  // The menu item that opened this is gone, so focus would otherwise fall back to the page.
  await nextTick()
  refreshConfirmButton.value?.focus()
}

function confirmRefreshMetadata() {
  emit('refresh-metadata', { ignoreCache: refreshIgnoreCache.value })
  refreshConfirmOpen.value = false
}

function cancelRefreshMetadata() {
  refreshConfirmOpen.value = false
}

function openSortTitleReset() {
  if (props.count > 0) resetSortTitlesOpen.value = true
}

function cancelSortTitleReset() {
  resetSortTitlesOpen.value = false
}

function confirmSortTitleReset() {
  cancelSortTitleReset()
  if (props.count > 0 && canEditMetadata.value) emit('reset-sort-titles')
}

function onReExtractCover() {
  if (props.count === 0) return
  emit('re-extract-cover')
}

async function onEmbedAudioCover() {
  if (props.count === 0) return
  embedConfirmOpen.value = true
  await nextTick()
  embedConfirmButton.value?.focus()
}

function confirmEmbedAudioCover() {
  emit('embed-audio-cover')
  embedConfirmOpen.value = false
}

function cancelEmbedAudioCover() {
  embedConfirmOpen.value = false
}

function onMoveToLibrary() {
  if (props.count === 0) return
  emit('move-to-library')
}

// The item stays focusable while unavailable so its reason can be read; selecting it does nothing.
function onMergeSelect(event: Event) {
  if (mergeDisabledText.value !== null) {
    event.preventDefault()
    return
  }
  emit('merge')
}

function onLinkSelect(event: Event) {
  if (linkDisabledText.value !== null) {
    event.preventDefault()
    return
  }
  emit('link')
}

function resetFieldEditor() {
  fieldMenuOpen.value = false
  bulkField.value = 'publisher'
  fieldValue.value = ''
}

function applyFieldEdit() {
  if (!canApplyFieldValue.value) return
  const trimmed = fieldValue.value.trim()
  let value: BulkEditableValue
  if (numericFieldSelected.value) {
    value = trimmed ? Number(trimmed) : null
  } else if (arrayFieldSelected.value) {
    value = trimmed
      ? [
          ...new Set(
            trimmed
              .split(',')
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0),
          ),
        ]
      : []
  } else {
    value = trimmed || null
  }
  emit('set-field', bulkField.value, value)
  resetFieldEditor()
}

watch(
  () => props.canDelete,
  (allowed) => {
    if (!allowed) cancelDelete()
  },
)

watch(
  () => props.visible,
  (v) => {
    if (!v) {
      confirmingDelete.value = false
      exportMenuOpen.value = false
      ratingMenuOpen.value = false
      refreshConfirmOpen.value = false
      resetSortTitlesOpen.value = false
      embedConfirmOpen.value = false
      readingStateOpen.value = false
      deleteInput.value = ''
      resetFieldEditor()
    }
  },
)
</script>

<template>
  <Transition
    enter-active-class="transition-all duration-200 ease-out"
    enter-from-class="opacity-0 translate-y-4"
    enter-to-class="opacity-100 translate-y-0"
    leave-active-class="transition-all duration-150 ease-in"
    leave-from-class="opacity-100 translate-y-0"
    leave-to-class="opacity-0 translate-y-4"
  >
    <div
      v-if="visible"
      class="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100svw-24px)] rounded-full bg-card/90 backdrop-blur-xl border border-primary/40 shadow-[0_8px_32px_rgba(0,0,0,0.35)] overflow-hidden"
    >
      <div class="flex items-center gap-1 px-2.5 py-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <TooltipProvider :delay-duration="0">
          <!-- In-flight SSE progress -->
          <template v-if="inFlight">
            <Loader2 :size="15" class="animate-spin motion-reduce:animate-none text-primary shrink-0" aria-hidden="true" />
            <span class="ps-2 text-sm font-medium text-foreground whitespace-nowrap" data-testid="bulk-run-label">{{ inFlightLabel }}</span>
            <span
              class="ps-1.5 pe-2 text-sm tabular-nums whitespace-nowrap"
              :class="inFlight.waiting || inFlight.cancelling ? 'text-muted-foreground' : 'text-foreground'"
              data-testid="bulk-run-status"
              >{{ inFlightStatus }}</span
            >
            <span class="sr-only" role="status" aria-live="polite">{{ inFlightAnnouncement }}</span>
            <template v-if="inFlight.runId">
              <div :class="DIVIDER" />
              <button
                type="button"
                data-testid="bulk-run-cancel"
                :disabled="inFlight.cancelling"
                :aria-label="t('jobsArea.bulk.cancel')"
                :class="[BTN_TEXT_CANCEL, FOCUS_RING, 'shrink-0 whitespace-nowrap disabled:cursor-not-allowed disabled:hover:bg-transparent']"
                @click="handleCancelInFlight"
              >
                {{ t('common.cancel') }}
              </button>
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    data-testid="bulk-run-hide"
                    :aria-label="t('jobsArea.bulk.hide')"
                    :class="[BTN_ICON, BTN_MUTED, FOCUS_RING]"
                    @click="handleHideInFlight"
                  >
                    <Minimize2 :size="ICON_SIZE" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">{{ t('jobsArea.bulk.hide') }}</TooltipContent>
              </Tooltip>
            </template>
          </template>

          <template v-else-if="hasCustomContent">
            <slot name="content" :count="count" />
          </template>

          <template v-else-if="!confirmingDelete && !exportMenuOpen && !ratingMenuOpen && !fieldMenuOpen && !refreshConfirmOpen && !embedConfirmOpen">
            <span class="px-2.5 py-0.5 text-sm font-semibold tabular-nums whitespace-nowrap rounded-full bg-primary/10 text-primary">{{
              count
            }}</span>

            <div :class="DIVIDER" />

            <Tooltip v-if="canBulkActions">
              <TooltipTrigger as-child>
                <span class="inline-flex shrink-0">
                  <button
                    data-testid="action-bulk-set-status"
                    :disabled="count === 0"
                    :class="[BTN_ICON, count > 0 ? BTN_PRIMARY : BTN_DISABLED]"
                    :aria-label="t('components.selectionActionBar.setReadingStatus')"
                    @click="openReadingStateEditor"
                  >
                    <BookOpen :size="ICON_SIZE" />
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.setReadingStatus') }}</TooltipContent>
            </Tooltip>

            <Tooltip v-if="canBulkActions">
              <TooltipTrigger as-child>
                <button
                  data-testid="action-bulk-set-rating"
                  :disabled="count === 0"
                  :class="[BTN_ICON, count > 0 ? BTN_PRIMARY : BTN_DISABLED]"
                  :aria-label="t('components.selectionActionBar.setRating')"
                  @click="ratingMenuOpen = true"
                >
                  <Star :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.setRating') }}</TooltipContent>
            </Tooltip>

            <div v-if="canEditMetadata" :class="DIVIDER" />

            <Tooltip v-if="canEditMetadata">
              <TooltipTrigger as-child>
                <button
                  data-testid="action-bulk-edit-metadata"
                  :disabled="count === 0"
                  :class="[BTN_ICON, count > 0 ? BTN_PRIMARY : BTN_DISABLED]"
                  :aria-label="t('components.selectionActionBar.openMetadataEditor')"
                  @click="emit('edit')"
                >
                  <Pencil :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.openMetadataEditor') }}</TooltipContent>
            </Tooltip>

            <Tooltip v-if="canEditMetadata && !queryScoped">
              <TooltipTrigger as-child>
                <button
                  data-testid="action-edit-individually"
                  :disabled="count === 0"
                  :class="[BTN_ICON, count > 0 ? BTN_PRIMARY : BTN_DISABLED]"
                  :aria-label="t('components.selectionActionBar.editIndividually')"
                  @click="emit('edit-individually')"
                >
                  <SquareArrowOutUpRight :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.editIndividually') }}</TooltipContent>
            </Tooltip>

            <div v-if="canBulkActions" :class="DIVIDER" />

            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  data-testid="action-add-to-collection"
                  :disabled="count === 0"
                  :class="[BTN_ICON, count > 0 ? BTN_PRIMARY : BTN_DISABLED]"
                  :aria-label="t('components.selectionActionBar.addToCollection')"
                  @click="emit('add-to-collection')"
                >
                  <FolderPlus :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.addToCollection') }}</TooltipContent>
            </Tooltip>

            <Tooltip v-if="inCollection">
              <TooltipTrigger as-child>
                <button
                  :disabled="count === 0"
                  :class="[BTN_ICON, count > 0 ? BTN_DESTRUCTIVE : BTN_DISABLED]"
                  :aria-label="t('components.selectionActionBar.removeFromCollection')"
                  @click="emit('remove-from-collection')"
                >
                  <FolderMinus :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.removeFromCollection') }}</TooltipContent>
            </Tooltip>

            <div v-if="canShare" :class="DIVIDER" />

            <Tooltip v-if="hasPermission('email_send')">
              <TooltipTrigger as-child>
                <button
                  data-testid="action-send-email"
                  :disabled="count === 0"
                  :class="[BTN_ICON, count > 0 ? BTN_PRIMARY : BTN_DISABLED]"
                  :aria-label="t('components.selectionActionBar.sendViaEmail')"
                  @click="emit('send')"
                >
                  <Mail :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.sendViaEmail') }}</TooltipContent>
            </Tooltip>

            <Tooltip v-if="canDownload">
              <TooltipTrigger as-child>
                <button
                  data-testid="action-download-files"
                  :disabled="count === 0"
                  :class="[BTN_ICON, count > 0 ? BTN_PRIMARY : BTN_DISABLED]"
                  :aria-label="t('components.selectionActionBar.downloadFilesZip')"
                  @click="exportMenuOpen = true"
                >
                  <Download :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.downloadFilesZip') }}</TooltipContent>
            </Tooltip>

            <div v-if="canShowMoreMenu" :class="DIVIDER" />

            <Tooltip v-if="canShowMoreMenu">
              <TooltipTrigger as-child>
                <span class="inline-flex shrink-0">
                  <DropdownMenu>
                    <DropdownMenuTrigger as-child>
                      <button
                        data-testid="action-bulk-metadata-menu"
                        :disabled="count === 0"
                        :class="[BTN_ICON, count > 0 ? BTN_MUTED : BTN_DISABLED]"
                        :aria-label="t('components.selectionActionBar.moreActions')"
                      >
                        <MoreHorizontal :size="ICON_SIZE" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent side="top" align="center" class="w-56">
                      <template v-if="canEditMetadata">
                        <DropdownMenuItem data-testid="action-bulk-set-field" @click="openFieldEditor">
                          <SquarePen :size="14" />
                          <span>{{ t('components.selectionActionBar.setField') }}</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem data-testid="action-bulk-refresh-metadata" @click="onRefreshMetadata">
                          <RefreshCw :size="14" />
                          <span>{{ t('components.selectionActionBar.refreshMetadata') }}</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          v-if="allowSortTitleReset && supportsFeature('title-sorting')"
                          data-testid="action-bulk-reset-sort-titles"
                          @click="openSortTitleReset"
                        >
                          <RefreshCw :size="14" />
                          <span>{{ t('titleSorting.bulk.action') }}</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem data-testid="action-bulk-re-extract-cover" @click="onReExtractCover">
                          <ImageDown :size="14" />
                          <span>{{ t('components.selectionActionBar.reExtractCover') }}</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          data-testid="action-bulk-embed-audio-cover"
                          :disabled="readOnlySelection"
                          :title="readOnlySelection ? t('library.readOnly.reason') : undefined"
                          @click="onEmbedAudioCover"
                        >
                          <ImageUp :size="14" />
                          <span>{{ t('components.selectionActionBar.embedAudioCover') }}</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuSub>
                          <DropdownMenuSubTrigger data-testid="action-bulk-metadata-lock">
                            <Lock :size="14" />
                            <span>{{ t('components.selectionActionBar.metadataLock') }}</span>
                          </DropdownMenuSubTrigger>
                          <DropdownMenuSubContent>
                            <DropdownMenuItem data-testid="action-bulk-lock-metadata" @click="lockAll">
                              <Lock :size="14" />
                              <span>{{ t('components.selectionActionBar.lockAll') }}</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem data-testid="action-bulk-unlock-metadata" @click="unlockAll">
                              <Unlock :size="14" />
                              <span>{{ t('components.selectionActionBar.unlockAll') }}</span>
                            </DropdownMenuItem>
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      </template>
                      <DropdownMenuSeparator v-if="canEditMetadata && canDownload" />
                      <DropdownMenuItem v-if="canDownload" data-testid="action-export-metadata" @click="emit('export-metadata')">
                        <FileSpreadsheet :size="14" />
                        <span>{{ t('components.selectionActionBar.exportMetadata') }}</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator v-if="(canGenerateReadAloud || canGenerateStoryGuide) && (canDownload || canEditMetadata)" />
                      <DropdownMenuItem v-if="canGenerateReadAloud" data-testid="action-create-read-alouds" @click="onCreateReadAloud">
                        <AudioLines :size="14" />
                        <span>{{ t('book.generation.readAloudTitle') }}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem v-if="canGenerateStoryGuide" data-testid="action-build-story-guides" @click="onBuildStoryGuides">
                        <Galaxy :size="14" />
                        <span>{{ t('book.generation.storyGuideTitle') }}</span>
                      </DropdownMenuItem>
                      <template v-if="canMoveToLibrary">
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          data-testid="action-move-to-library"
                          :disabled="readOnlySelection"
                          :title="readOnlySelection ? t('library.readOnly.reason') : undefined"
                          @click="onMoveToLibrary"
                        >
                          <FolderInput :size="14" />
                          <span>{{ t('book.move.action') }}</span>
                        </DropdownMenuItem>
                      </template>
                      <template v-if="canMerge">
                        <DropdownMenuSeparator v-if="!canMoveToLibrary" />
                        <DropdownMenuItem
                          data-testid="action-merge-books"
                          :aria-disabled="mergeDisabledText !== null ? 'true' : undefined"
                          :class="mergeDisabledText !== null ? 'cursor-not-allowed items-start' : undefined"
                          @select="onMergeSelect"
                        >
                          <Combine :size="14" :class="mergeDisabledText !== null ? 'mt-0.5' : undefined" />
                          <span class="flex min-w-0 flex-col">
                            <span :class="mergeDisabledText !== null ? 'text-muted-foreground' : undefined">{{ t('book.merge.action') }}</span>
                            <span v-if="mergeDisabledText" class="text-xs text-muted-foreground" data-testid="action-merge-books-reason">{{
                              mergeDisabledText
                            }}</span>
                          </span>
                        </DropdownMenuItem>
                      </template>
                      <template v-if="canLink">
                        <DropdownMenuSeparator v-if="!canMoveToLibrary && !canMerge" />
                        <DropdownMenuItem
                          data-testid="action-link-books"
                          :aria-disabled="linkDisabledText !== null ? 'true' : undefined"
                          :class="linkDisabledText !== null ? 'cursor-not-allowed items-start' : undefined"
                          @select="onLinkSelect"
                        >
                          <Link2 :size="14" :class="linkDisabledText !== null ? 'mt-0.5' : undefined" />
                          <span class="flex min-w-0 flex-col">
                            <span :class="linkDisabledText !== null ? 'text-muted-foreground' : undefined">{{
                              t('book.editions.selectionAction')
                            }}</span>
                            <span v-if="linkDisabledText" class="text-xs text-muted-foreground" data-testid="action-link-books-reason">{{
                              linkDisabledText
                            }}</span>
                          </span>
                        </DropdownMenuItem>
                      </template>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.moreActions') }}</TooltipContent>
            </Tooltip>

            <div v-if="canDelete" :class="DIVIDER" />

            <Tooltip v-if="canDelete">
              <TooltipTrigger as-child>
                <button
                  data-testid="action-delete"
                  :disabled="count === 0"
                  :class="[BTN_ICON, count > 0 ? BTN_DESTRUCTIVE : BTN_DISABLED]"
                  :aria-label="t('components.selectionActionBar.deleteSelected')"
                  @click="openDeleteConfirmation"
                >
                  <Trash2 :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.deleteSelected') }}</TooltipContent>
            </Tooltip>

            <div :class="DIVIDER" />

            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  :class="[BTN_ICON, 'text-muted-foreground hover:text-foreground hover:bg-muted']"
                  :aria-label="t('components.selectionActionBar.exitSelection')"
                  @click="emit('exit')"
                >
                  <X :size="ICON_SIZE" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{{ t('components.selectionActionBar.exitSelection') }}</TooltipContent>
            </Tooltip>
          </template>

          <!-- Export scope picker -->
          <template v-else-if="exportMenuOpen">
            <span class="hidden sm:inline px-3 text-sm font-semibold text-foreground whitespace-nowrap">{{
              t('components.selectionActionBar.downloadFilesZipLabel')
            }}</span>
            <div :class="DIVIDER" />
            <button :class="BTN_TEXT_PRIMARY" @click="onExport('primary')">{{ t('components.selectionActionBar.primaryOnly') }}</button>
            <button :class="BTN_TEXT_PRIMARY" @click="onExport('all')">{{ t('components.selectionActionBar.allFormats') }}</button>
            <button :class="BTN_TEXT_PRIMARY" @click="onExport('audio')">{{ t('components.selectionActionBar.audioOnly') }}</button>
            <div :class="DIVIDER" />
            <button :class="BTN_TEXT_CANCEL" @click="exportMenuOpen = false">{{ t('common.cancel') }}</button>
          </template>

          <!-- Star rating picker -->
          <template v-else-if="ratingMenuOpen">
            <span class="hidden sm:inline px-3 text-sm font-semibold text-foreground whitespace-nowrap">{{
              t('components.selectionActionBar.setRatingLabel')
            }}</span>
            <div :class="DIVIDER" />
            <PersonalRatingStars :rating="null" interactive :size="18" @rate="onSetRating" />
            <button :class="BTN_TEXT_CANCEL" @click="clearRating">{{ t('components.selectionActionBar.clear') }}</button>
            <div :class="DIVIDER" />
            <button :class="BTN_TEXT_CANCEL" @click="ratingMenuOpen = false">{{ t('common.cancel') }}</button>
          </template>

          <!-- Refresh metadata confirmation -->
          <template v-else-if="refreshConfirmOpen">
            <span class="px-3 text-sm font-semibold text-foreground whitespace-nowrap" data-testid="bulk-refresh-confirm">
              {{ t('components.selectionActionBar.refreshConfirm', { count }) }}
            </span>
            <div :class="DIVIDER" />
            <IgnoreCacheCheckbox v-model="refreshIgnoreCache" compact class="px-2" />
            <div :class="DIVIDER" />
            <button
              ref="refreshConfirmButton"
              type="button"
              :class="BTN_TEXT_PRIMARY"
              data-testid="bulk-refresh-confirm-action"
              @click="confirmRefreshMetadata"
            >
              <RefreshCw :size="14" />
              {{ t('components.selectionActionBar.refreshConfirmAction') }}
            </button>
            <button type="button" :class="BTN_TEXT_CANCEL" data-testid="bulk-refresh-cancel" @click="cancelRefreshMetadata">
              {{ t('common.cancel') }}
            </button>
          </template>

          <!-- Embed audiobook covers confirmation: every read-along EPUB is rewritten -->
          <template v-else-if="embedConfirmOpen">
            <span class="px-3 text-sm font-semibold text-foreground whitespace-nowrap" data-testid="bulk-embed-confirm">
              {{ t('components.selectionActionBar.embedAudioCoverConfirm', { count }) }}
            </span>
            <div :class="DIVIDER" />
            <button
              ref="embedConfirmButton"
              type="button"
              :class="BTN_TEXT_PRIMARY"
              data-testid="bulk-embed-confirm-action"
              @click="confirmEmbedAudioCover"
            >
              <ImageUp :size="14" />
              {{ t('components.selectionActionBar.embedAudioCoverConfirmAction') }}
            </button>
            <button type="button" :class="BTN_TEXT_CANCEL" data-testid="bulk-embed-cancel" @click="cancelEmbedAudioCover">
              {{ t('common.cancel') }}
            </button>
          </template>

          <!-- Field editor -->
          <template v-else-if="fieldMenuOpen">
            <span class="hidden sm:inline px-3 text-sm font-semibold text-foreground whitespace-nowrap">{{
              t('components.selectionActionBar.setFieldLabel')
            }}</span>
            <div :class="DIVIDER" />
            <select
              v-model="bulkField"
              class="h-8 rounded-full border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option v-for="opt in BULK_EDITABLE_FIELD_OPTIONS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
            </select>
            <InputWithSuggestions
              v-if="typeaheadSearchFn"
              v-model="fieldValue"
              :search-fn="typeaheadSearchFn"
              :placeholder="fieldValuePlaceholder"
              :class="'h-8 min-w-28 rounded-full border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary'"
            />
            <input
              v-else
              v-model="fieldValue"
              :type="numericFieldSelected ? 'number' : 'text'"
              class="h-8 min-w-28 rounded-full border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              :placeholder="fieldValuePlaceholder"
            />
            <button
              :disabled="!canApplyFieldValue"
              :class="[BTN_TEXT_PRIMARY, !canApplyFieldValue && 'cursor-not-allowed opacity-40']"
              @click="applyFieldEdit"
            >
              {{ t('components.selectionActionBar.apply') }}
            </button>
            <button :class="BTN_TEXT_CANCEL" @click="resetFieldEditor">{{ t('common.cancel') }}</button>
          </template>

          <!-- Delete confirmation -->
          <template v-else>
            <span class="flex flex-col px-3 whitespace-nowrap">
              <span class="text-sm font-semibold text-destructive">{{ t('components.selectionActionBar.deleteConfirm', { count }) }}</span>
              <label
                v-if="otherEditions > 0"
                class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground"
                data-testid="delete-include-editions"
              >
                <input v-model="includeOtherEditions" type="checkbox" class="size-3.5 accent-destructive" />
                {{ t('book.editions.delete.includeOthers', { count: otherEditions }) }}
              </label>
              <span v-else-if="linkedSelected" class="text-xs text-muted-foreground" data-testid="delete-linked-note">{{
                t('book.editions.othersNotAffected')
              }}</span>
            </span>
            <template v-if="count > 50">
              <input
                v-model="deleteInput"
                class="h-7 w-24 rounded-xs border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-destructive"
                :placeholder="t('components.selectionActionBar.typeDelete')"
              />
            </template>
            <div :class="DIVIDER" />
            <button
              :disabled="!canConfirmDelete"
              :class="[BTN_TEXT_DESTRUCTIVE, !canConfirmDelete && 'opacity-40 cursor-not-allowed']"
              @click="onConfirmDelete"
            >
              {{ t('common.delete') }}
            </button>
            <button :class="BTN_TEXT_CANCEL" @click="cancelDelete">{{ t('common.cancel') }}</button>
          </template>
        </TooltipProvider>
      </div>
    </div>
  </Transition>
  <BulkReadingStateDialog
    :open="readingStateOpen"
    :book-count="count"
    @update:open="handleReadingStateOpenChange"
    @confirm="handleReadingStateConfirm"
  />
  <ConfirmDialog
    :open="resetSortTitlesOpen && visible"
    :title="t('titleSorting.bulk.action')"
    :description="t(queryScoped ? 'titleSorting.bulk.confirmMatching' : 'titleSorting.bulk.confirmSelected', { count: sortTitleResetCount ?? count })"
    :confirm-label="t('titleSorting.reset')"
    :destructive="false"
    @confirm="confirmSortTitleReset"
    @cancel="cancelSortTitleReset"
  />
</template>
