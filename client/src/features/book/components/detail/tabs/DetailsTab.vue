<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatDate as formatLocaleDate, formatNumber } from '@/i18n/formatters'
import { formatBytes as formatFileSize } from '@/lib/formatting'
import { useRouter } from 'vue-router'
import {
  BookOpen,
  Check,
  ChevronDown,
  Combine,
  Crown,
  Eye,
  Library,
  Headphones,
  Link2,
  Lock,
  MoreVertical,
  Pencil,
  RotateCcw,
  Send,
  FolderInput,
  Trash2,
  TriangleAlert,
  Unlink,
  X,
} from '@lucide/vue'
import { toast } from 'vue-sonner'
import { savePersonalRating } from '@/features/book/lib/personal-rating'
import BookFormatChip from '@/features/book/components/BookFormatChip.vue'
import { bookFormatEntries, fileFormatKey, formatKeyName } from '@/features/book/lib/book-formats'
import { providerIconPathSafe } from '@/features/book/lib/provider-icons'
import { createBookProviderLinks, createExternalProviderLinks } from '@/features/book/lib/provider-links'
import { useMetadataProviderLabels } from '@/features/book/composables/useMetadataProviderLabels'
import { faceMedium } from '@/features/book/lib/cover-slots'
import { readingDateToDateKey } from '@/features/book/lib/reading-date'
import { readStatusLabel } from '@/features/book/lib/read-status-label'
import { getProviderColor, providerShortLabel } from '@/lib/provider-colors'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { useBookCoverAspectRatio } from '@/features/book/composables/useBookCoverAspectRatio'
import {
  FORMAT_TO_GROUP,
  comicChapters,
  getPrimaryBookFile,
  resumeChapterFileId as resumeChapterFromProgress,
  comicChapterViewKey,
  chapterProgressOf,
  chapterVolumePercentage,
  Permission,
  READER_OPENABLE_FORMATS,
  READ_STATUSES,
  isComicFormat,
  showsFirstPublished,
} from '@bookorbit/types'
import type {
  BookDetail,
  BookKoboState,
  BookMergedEvent,
  CoverMedium,
  CustomMetadataBookValue,
  ReadAloudProgressSync,
  ReadStatus,
  UserBookStatus,
} from '@bookorbit/types'
import { STATUS_ICONS, STATUS_COLORS, useBookStatus } from '@/features/book/composables/useBookStatus'
import BookDownloadButton from '@/features/book/components/BookDownloadButton.vue'
import DiscoverRow from '@/features/book/components/detail/DiscoverRow.vue'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import BookCoverLightbox from '@/features/book/components/BookCoverLightbox.vue'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { api } from '@/lib/api'
import { clearReadingProgress, fetchBookProgress } from '@/lib/reading-progress'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraryPermissions } from '@/features/library/composables/useLibraryPermissions'
import { useDeleteBook } from '@/features/book/composables/useDeleteBook'
import { useMetadataLocks } from '@/features/book/composables/useMetadataLocks'
import { usePersonalNote, PERSONAL_NOTE_MAX_LENGTH } from '@/features/book/composables/usePersonalNote'
import { useResetReadingState } from '@/features/book/composables/useResetReadingState'
import DeleteBookDialog from '@/features/book/components/DeleteBookDialog.vue'
import EditionStrip from '@/features/book/components/link/EditionStrip.vue'
import { bookEditions, deleteEditionsChoice } from '@/features/book/lib/book-editions'
import BookTaxonomyPill from '@/features/book/components/detail/details/BookTaxonomyPill.vue'
import { useBookLinkActions } from '@/features/book/composables/useBookLinkActions'
import type { LinkSeedBook } from '@/features/book/lib/book-link'
import MoveToLibrarySheet from '@/features/book/components/MoveToLibrarySheet.vue'
import ResetReadingStateDialog from '@/features/book/components/ResetReadingStateDialog.vue'
import SendBookDialog from '@/features/email/components/SendBookDialog.vue'
import AddToCollectionSheet from '@/features/collection/components/AddToCollectionSheet.vue'
import MetadataScoreBadge from '@/features/metadata-score/components/MetadataScoreBadge.vue'
import MetadataScoreBreakdown from '@/features/metadata-score/components/MetadataScoreBreakdown.vue'
import { useMetadataScoreWeights } from '@/features/metadata-score/composables/useMetadataScoreWeights'
import { useSafeHtml } from '@/features/book/composables/useSafeHtml'
import { useKoreaderBookProgress } from '@/features/koreader/composables/useKoreaderBookProgress'
import KoreaderResetHoldNotice from '@/features/koreader/components/KoreaderResetHoldNotice.vue'
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import PersonalReviewText from '@/features/book/components/PersonalReviewText.vue'
import { formatCommunityRatingValue } from '@/features/book/lib/community-rating'
import BookCoverSurface from '@/features/book/components/BookCoverSurface.vue'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import HardcoverBookSyncGridItem from '@/features/hardcover/components/HardcoverBookSyncGridItem.vue'
import StorygraphBookSyncGridItem from '@/features/storygraph/components/StorygraphBookSyncGridItem.vue'
import BookEditionsCard, { type EditionProgress } from '@/features/book/components/detail/details/BookEditionsCard.vue'
import HeroReadingProgress from '@/features/book/components/detail/details/HeroReadingProgress.vue'
import BookReadingActivityCard from '@/features/book/components/detail/details/BookReadingActivityCard.vue'
import BookComicChaptersCard, { type ComicChapterRow } from '@/features/book/components/detail/details/BookComicChaptersCard.vue'
import PersonalReviewToggle from '@/features/book/components/detail/details/PersonalReviewToggle.vue'
import ReadAloudSyncMeter from '@/features/book/components/detail/details/ReadAloudSyncMeter.vue'
import StoryGuideCard from '@/features/story-guide/components/StoryGuideCard.vue'
import BookMissingFormatRequest from '@/features/book-requests/components/BookMissingFormatRequest.vue'
import { useBookReadingLog } from '@/features/book/composables/useBookReadingLog'
import { useProviderLinkSettings } from '@/features/book/composables/useProviderLinkSettings'
import { hasReadAlong } from '@/features/book/lib/file-capabilities'
import { COVER_STACK_ASPECT_RATIO, hasCoverPair } from '@/features/book/lib/cover-stack'
import BookCoverStack from '@/features/book/components/detail/details/BookCoverStack.vue'
import ReadAloudInviteChip from '@/features/read-aloud/components/ReadAloudInviteChip.vue'
import ReadAloudSparkles from '@/features/read-aloud/components/ReadAloudSparkles.vue'
import { useReadAloudInvite } from '@/features/read-aloud/composables/useReadAloudInvite'
import { seriesNameWithPosition } from '@/features/series/lib/series-unit-label'

type FileProgress = {
  percentage: number
  cfi: string | null
  pageNumber: number | null
  positionSeconds: number | null
  mediaOverlayFragment: string | null
  mediaOverlaySectionIndex: number | null
  updatedAt: string | null
  lastReadAt?: string | null
}

type FileProgressRow = FileProgress & {
  fileId: number
}

type CollectionMembership = {
  id: number
  name: string
  syncToKobo: boolean
  memberCount?: number
}

type SeriesDisplayLink = {
  key: string
  seriesId: number | null
  label: string
}

const MergeBooksSheet = defineAsyncComponent(() => import('@/features/book/components/merge/MergeBooksSheet.vue'))
const LinkBooksSheet = defineAsyncComponent(() => import('@/features/book/components/link/LinkBooksSheet.vue'))

const props = defineProps<{ book: BookDetail }>()
const emit = defineEmits<{ saved: [BookDetail]; moved: []; merged: [BookMergedEvent]; 'links-changed': []; refetch: [] }>()
const { t } = useI18n()
const router = useRouter()
const { user } = useAuth()

const addToCollectionOpen = ref(false)
const moveToLibraryOpen = ref(false)
const mergeOpen = ref(false)
// The sheet mounts on first use and stays, so a merge still running keeps reporting after it closes.
const mergeRequested = ref(false)
const mergeBookIds = computed(() => [props.book.id])
const linkOpen = ref(false)
const linkRequested = ref(false)
const linkActions = useBookLinkActions()
const linkedBooks = computed(() => props.book.linkedBooks ?? [])
const isLinked = computed(() => linkedBooks.value.length > 0)
const editions = computed(() => bookEditions(props.book))
const showFirstPublished = computed(() => showsFirstPublished(props.book.originalPublishedYear, props.book.publishedYear))
/** Books a merge blocker handed over to Link; otherwise Link starts from this book with the picker. */
const linkSeedIds = ref<number[] | null>(null)
const linkSeedBooks = ref<LinkSeedBook[]>([])
const linkBookIds = computed(() => linkSeedIds.value ?? [props.book.id])
const linkExcludedIds = computed(() => linkedBooks.value.map((book) => book.bookId))
const scoreBreakdownOpen = ref(false)
const moreMenuOpen = ref(false)
const mobileMoreMenuOpen = ref(false)
const readMenuOpen = ref(false)
const mobileReadMenuOpen = ref(false)
const showSendDialog = ref(false)
const showPersonalReview = ref(Boolean(props.book.personalNote?.trim()))
const personalReviewExpanded = ref(false)
const personalReviewId = useId()
const personalReviewHeading = ref<HTMLElement | null>(null)
const personalReviewEditor = ref<HTMLTextAreaElement | null>(null)
const personalReviewEditButton = ref<HTMLButtonElement | null>(null)

function togglePersonalReview() {
  showPersonalReview.value = !showPersonalReview.value
}

const { weights: scoreWeights, fetchWeights } = useMetadataScoreWeights()
const { settings: providerLinkSettings, loadSettings: loadProviderLinkSettings } = useProviderLinkSettings()
const {
  bookProgress: koreaderBookProgress,
  fetchBookProgress: fetchKoreaderProgress,
  releaseResetHold: releaseKoreaderResetHold,
} = useKoreaderBookProgress()

onMounted(() => {
  void fetchWeights()
  void loadProviderLinkSettings()
})

const {
  pendingId: deleteBookId,
  deleting: deletingBook,
  editions: deleteEditions,
  promptDelete,
  cancelDelete,
  confirmDelete,
} = useDeleteBook(() => {
  // Not router.back(): the previous entry may be this same book, or absent
  // entirely when the page was deep-linked or reloaded, which left the user
  // looking at a book that no longer exists.
  void router.push({ name: 'dashboard' })
})

const coverLoaded = ref(false)
const coverFailed = ref(false)
const coverImageRatio = ref<number | null>(null)
const coverLightboxOpen = ref(false)
const descriptionExpanded = ref(false)
const genreMeasureContainer = ref<HTMLElement | null>(null)
const genreHiddenCount = ref(0)
const visibleGenreCount = ref(0)
const safeDescription = useSafeHtml(() => props.book.description)
const filledCustomMetadata = computed(() => (props.book.customMetadata ?? []).filter((field) => field.value !== null && field.value !== ''))
const displayedGenres = computed(() => props.book.genres.slice(0, visibleGenreCount.value))
const hiddenGenres = computed(() => props.book.genres.slice(visibleGenreCount.value))
const genreIds = computed(() => new Map((props.book.genreRefs ?? []).map((ref) => [ref.name, ref.id])))
const tagIds = computed(() => new Map((props.book.tagRefs ?? []).map((ref) => [ref.name, ref.id])))
const hiddenGenresOpen = ref(false)
const GENRE_GAP_PX = 6

function closeHiddenGenres() {
  hiddenGenresOpen.value = false
}

function resetGenreFoldState() {
  visibleGenreCount.value = props.book.genres.length
  genreHiddenCount.value = 0
}

function measureGenreOverflow() {
  const container = genreMeasureContainer.value
  if (!container) {
    resetGenreFoldState()
    return
  }

  const pills = Array.from(container.querySelectorAll<HTMLElement>('[data-genre-pill="true"]'))
  const moreButton = container.querySelector<HTMLElement>('[data-genre-more-measure="true"]')
  const containerWidth = container.clientWidth
  if (pills.length === 0 || !moreButton || containerWidth <= 0) {
    resetGenreFoldState()
    return
  }

  const pillWidths = pills.map((pill) => pill.getBoundingClientRect().width)
  const allPillsWidth = pillWidths.reduce((total, width) => total + width, 0) + GENRE_GAP_PX * Math.max(0, pills.length - 1)
  if (allPillsWidth <= containerWidth) {
    resetGenreFoldState()
    return
  }

  const moreButtonWidth = moreButton.getBoundingClientRect().width
  let usedWidth = 0
  let visibleCount = 0
  for (const pillWidth of pillWidths) {
    const nextPillWidth = usedWidth + (visibleCount > 0 ? GENRE_GAP_PX : 0) + pillWidth
    if (nextPillWidth + GENRE_GAP_PX + moreButtonWidth > containerWidth) break
    usedWidth = nextPillWidth
    visibleCount += 1
  }

  visibleGenreCount.value = visibleCount
  genreHiddenCount.value = pills.length - visibleCount
}

let genreResizeObserver: ResizeObserver | null = null
let genreMeasureFrame: number | null = null

function scheduleGenreOverflowMeasure() {
  void nextTick(() => {
    if (genreMeasureFrame != null) cancelAnimationFrame(genreMeasureFrame)
    genreMeasureFrame = requestAnimationFrame(() => {
      genreMeasureFrame = null
      measureGenreOverflow()
    })
  })
}

function formatCustomMetadataValue(field: CustomMetadataBookValue): string {
  if (field.value === null) return ''
  if (field.type === 'boolean') return field.value ? t('common.yes') : t('common.no')
  return String(field.value)
}

watch(
  () => `${props.book.id}:${props.book.genres.join('|')}`,
  () => {
    resetGenreFoldState()
    scheduleGenreOverflowMeasure()
  },
  { immediate: true },
)

watch(genreMeasureContainer, (current, previous) => {
  if (genreResizeObserver && previous) genreResizeObserver.unobserve(previous)
  if (genreResizeObserver && current) genreResizeObserver.observe(current)
  scheduleGenreOverflowMeasure()
})

onMounted(() => {
  genreResizeObserver = new ResizeObserver(() => {
    scheduleGenreOverflowMeasure()
  })
  if (genreMeasureContainer.value) genreResizeObserver.observe(genreMeasureContainer.value)
  window.addEventListener('resize', scheduleGenreOverflowMeasure)
})

onBeforeUnmount(() => {
  if (genreMeasureFrame != null) cancelAnimationFrame(genreMeasureFrame)
  if (genreResizeObserver) {
    genreResizeObserver.disconnect()
    genreResizeObserver = null
  }
  window.removeEventListener('resize', scheduleGenreOverflowMeasure)
})

const { hasPermission, isDemoRestrictedAccount } = usePermissions()
const { hasLibraryPermission } = useLibraryPermissions()
const { load: loadLocks, isLocked } = useMetadataLocks()
watch(
  () => props.book,
  (b) => loadLocks(b),
  { immediate: true },
)

const isRatingLocked = computed(() => isLocked('rating'))
const canViewKobo = computed(() => hasPermission('kobo_sync'))
const canViewKoreader = computed(() => hasPermission('koreader_sync'))
const canEditMetadata = computed(() => hasLibraryPermission('library_edit_metadata', props.book?.libraryId, 'editor'))
const canDeleteBook = computed(() => canDeleteInLibrary(props.book?.libraryId))
const canManageReadingState = computed(() => hasPermission('library_edit_metadata'))
const canMergeBook = computed(
  () => !isDemoRestrictedAccount.value && hasLibraryPermission(Permission.LibraryMergeBooks, props.book?.libraryId, 'editor'),
)
// Editions are a metadata edit with the editor rule; the server checks every other book's library too.
const canEditOwnEdition = computed(() => !isDemoRestrictedAccount.value && canEditMetadata.value)
/** Adding to a group or changing its main edition touches every edition, so each must be editable here. */
const canEditEveryEdition = computed(() => linkedBooks.value.every((book) => hasLibraryPermission('library_edit_metadata', book.libraryId, 'editor')))
const canLinkBook = computed(() => canEditOwnEdition.value && canEditEveryEdition.value)
// Removing a book only detaches the one this user can edit, so the other editions' libraries do not matter.
const canUnlinkBook = computed(() => canEditOwnEdition.value && isLinked.value)
/** Offered on a linked book that is not its group's main book, including a group left without one (G11). */
const canMakeMainBook = computed(
  () =>
    canLinkBook.value &&
    isLinked.value &&
    props.book.linkGroupId != null &&
    // Servers with `linkIsLead` say so directly; older ones only show the main book when it is visible.
    (props.book.linkIsLead !== undefined ? !props.book.linkIsLead : linkedBooks.value.some((book) => book.isLead)),
)
/** The Editions tab's row menus: making any edition main needs the same rights as from its own page. */
const canChangeMainEdition = computed(() => canLinkBook.value && isLinked.value && props.book.linkGroupId != null)
/** Taking an edition out of the group detaches only that edition, so only its own library has to be editable. */
const removableEditionIds = computed(() =>
  isDemoRestrictedAccount.value
    ? []
    : editions.value
        .filter((entry) => hasLibraryPermission('library_edit_metadata', entry.summary.libraryId, 'editor'))
        .map((entry) => entry.summary.bookId),
)
const discoverRow = ref<InstanceType<typeof DiscoverRow> | null>(null)
const resetReadingStateBookId = computed(() => props.book.id)
const {
  open: resetReadingStateDialogOpen,
  resetting: resettingReadingState,
  error: resetReadingStateError,
  openDialog: openResetReadingStateDialog,
  closeDialog: closeResetReadingStateDialog,
  resetReadingState,
} = useResetReadingState(resetReadingStateBookId)

const coverSeed = computed(() => props.book.title ?? props.book.folderPath.split('/').pop() ?? String(props.book.id))
const coverPlaceholderTitle = computed(() => props.book.title ?? props.book.folderPath.split('/').pop() ?? null)
const coverAuthors = computed(() => props.book.authors.map((a) => a.name))
const hasCover = computed(() => props.book.coverSource !== null)
// Both slots hold art, so the cover slot shows them as a stack instead of the face alone, at every width.
const showCoverStack = computed(() => hasCoverPair(props.book))
const coverLightboxMedium = ref<CoverMedium | undefined>(undefined)
const { coverUrl } = useCoverVersions()
const coverSrc = computed(() => coverUrl(props.book.id, 'display', props.book.coverVersion))

watch(coverSrc, () => {
  coverLoaded.value = false
  coverFailed.value = false
  coverImageRatio.value = null
})

/**
 * The cover frame follows the library's aspect ratio, so a 1/1 library makes it much shorter than
 * a 2/3 one. The column height is fixed by the grid, so the width is derived from the space left
 * after the actions: that keeps the group top-packed without overflowing short viewports.
 */
const coverColumnEl = ref<HTMLElement | null>(null)
const coverActionsEl = ref<HTMLElement | null>(null)
const coverColumnHeight = ref(0)
const coverActionsHeight = ref(0)
let coverLayoutObserver: ResizeObserver | null = null
const COVER_GROUP_GAP_PX = 16

const coverMaxWidth = computed(() => {
  const availableHeight = coverColumnHeight.value - coverActionsHeight.value - COVER_GROUP_GAP_PX
  if (availableHeight <= 0) return undefined
  const parts = (showCoverStack.value ? COVER_STACK_ASPECT_RATIO : detailCoverAspectRatio.value).split('/').map((part) => Number(part.trim()))
  const width = parts[0]
  const height = parts[1]
  if (width === undefined || height === undefined) return undefined
  if (!Number.isFinite(width) || !Number.isFinite(height) || height <= 0) return undefined
  return `${Math.floor(availableHeight * (width / height))}px`
})

function measureCoverLayout() {
  coverColumnHeight.value = coverColumnEl.value?.clientHeight ?? 0
  coverActionsHeight.value = coverActionsEl.value?.getBoundingClientRect().height ?? 0
}

function toggleDescription() {
  descriptionExpanded.value = !descriptionExpanded.value
}

onMounted(() => {
  coverLayoutObserver = new ResizeObserver(measureCoverLayout)
  if (coverColumnEl.value) coverLayoutObserver.observe(coverColumnEl.value)
  if (coverActionsEl.value) coverLayoutObserver.observe(coverActionsEl.value)
  measureCoverLayout()
})

onBeforeUnmount(() => {
  coverLayoutObserver?.disconnect()
  coverLayoutObserver = null
})

watch([coverColumnEl, coverActionsEl], ([column, actions]) => {
  coverLayoutObserver?.disconnect()
  if (column) coverLayoutObserver?.observe(column)
  if (actions) coverLayoutObserver?.observe(actions)
  measureCoverLayout()
})

/**
 * From 46rem of pane width, Story Guide sits under the cover's actions instead of in the rail. The
 * width is measured rather than left to a container query because the card must mount in one
 * place only: it loads the guide's status when it mounts and polls while a build runs.
 */
const WIDE_DETAIL_LAYOUT_REM = 46
const detailsLayoutEl = ref<HTMLElement | null>(null)
const detailsLayoutWidth = ref<number | null>(null)
let detailsLayoutObserver: ResizeObserver | null = null

function measureDetailsLayout() {
  detailsLayoutWidth.value = detailsLayoutEl.value?.getBoundingClientRect().width ?? 0
}

const storyGuideBesideCover = computed<boolean | null>(() => {
  const width = detailsLayoutWidth.value
  if (width === null) return null
  const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  return width >= WIDE_DETAIL_LAYOUT_REM * rootFontSize
})

onMounted(() => {
  measureDetailsLayout()
  detailsLayoutObserver = new ResizeObserver(measureDetailsLayout)
  if (detailsLayoutEl.value) detailsLayoutObserver.observe(detailsLayoutEl.value)
})

onBeforeUnmount(() => {
  detailsLayoutObserver?.disconnect()
  detailsLayoutObserver = null
})

const coverAspectRatio = useBookCoverAspectRatio(() => props.book)
const { bookCoverDisplayMode } = useDisplaySettings()
const detailCoverAspectRatio = computed(() => {
  if (bookCoverDisplayMode.value !== 'natural-bottom' || !hasCover.value || !coverLoaded.value || coverFailed.value || !coverImageRatio.value) {
    return coverAspectRatio.value
  }

  return `${coverImageRatio.value} / 1`
})
const primaryFile = computed(() => getPrimaryBookFile(props.book.files))
const readAlongFile = computed(() => props.book.files.find((file) => hasReadAlong(file)) ?? null)
const hasAudioFile = computed(() => props.book.files.some((file) => file.format != null && FORMAT_TO_GROUP[file.format] === 'audio'))
const isPrimaryAudio = computed(() => primaryFile.value?.format != null && FORMAT_TO_GROUP[primaryFile.value.format] === 'audio')
// The hero shows the face: the primary file's slot, or the other one when that slot has no art.
const isFaceAudio = computed(() => {
  if (!props.book.covers.ebook && !props.book.covers.audio) return isPrimaryAudio.value
  return faceMedium(props.book, coverAspectRatio.value) === 'audio'
})
const isPrimaryComic = computed(() => primaryFile.value?.format != null && isComicFormat(primaryFile.value.format))
const formatEntries = computed(() => bookFormatEntries(props.book.files, props.book.formatPriority))
const isMultiTrackAudio = computed(() => formatEntries.value.some((entry) => entry.audio && entry.files.length > 1))
// A multi-file audiobook opens from its first track, so it is one entry in the menu.
const openableFiles = computed(() =>
  formatEntries.value
    .flatMap((entry) => (entry.audio ? entry.files.slice(0, 1) : entry.files))
    .filter((file) => READER_OPENABLE_FORMATS.has(file.format!.toLowerCase())),
)
const hasMultipleFiles = computed(() => openableFiles.value.length > 1)
const readAloudSync = ref<ReadAloudProgressSync>(props.book.readAloudSync)
const readAloudSyncSaving = ref(false)
const readAloudSyncError = ref<string | null>(null)
const readAloudInviteBook = computed(() => props.book)
const { invite: readAloudInvite } = useReadAloudInvite(readAloudInviteBook)
const offersReadAloudInSync = computed(
  () => readAloudInvite.value && readAloudSync.value.state === 'unavailable' && readAloudSync.value.unavailableReason === 'no_media_overlay_epub',
)
const hasOtherEpubCopy = computed(() => props.book.files.filter((file) => file.format?.toLowerCase() === 'epub').length > 1)
// Sync bridges a read-along EPUB to an audiobook or to other EPUB copies; a book with only one side has nothing to sync.
const showReadAloudSync = computed(
  () => (readAlongFile.value != null && (hasAudioFile.value || hasOtherEpubCopy.value)) || offersReadAloudInSync.value,
)

function handleCreateReadAloud() {
  void router.push({ name: 'book-detail', params: { bookId: props.book.id }, query: { tab: 'files', readAloud: 'create' } })
}
// Another EPUB beside the read-along file keeps its position in sync through the read-along's
// narration even when no audiobook can be matched, so only the audiobook half is unavailable.
const syncsEpubCopiesOnly = computed(
  () => readAloudSync.value.state === 'unavailable' && readAloudSync.value.unavailableReason !== 'no_media_overlay_epub' && hasOtherEpubCopy.value,
)
const readAloudSyncStatus = computed(() =>
  syncsEpubCopiesOnly.value
    ? t('book.detail.details.readAloudSync.state.epubCopiesOnly')
    : t(`book.detail.details.readAloudSync.state.${readAloudSync.value.state}`),
)
const readAloudSyncDescription = computed(() => {
  if (readAloudSync.value.state === 'enabled') return t('book.detail.details.readAloudSync.enabledDescription')
  if (readAloudSync.value.state === 'disabled') return t('book.detail.details.readAloudSync.disabledDescription')
  if (syncsEpubCopiesOnly.value) return t('book.detail.details.readAloudSync.epubCopiesDescription')
  return readAloudSyncUnavailableReason()
})
/** Why the audiobook is left out, when there is one and it is not simply missing. */
const readAloudSyncAudiobookNote = computed(() =>
  syncsEpubCopiesOnly.value && readAloudSync.value.unavailableReason !== 'no_audio_files' ? readAloudSyncUnavailableReason() : null,
)
const readAloudSyncChipLabel = computed(() => {
  if (!syncsEpubCopiesOnly.value) return t(`book.detail.details.readAloudSync.chip.${readAloudSync.value.state}`)
  return readAloudSyncAudiobookNote.value ? t('book.detail.details.readAloudSync.chip.partial') : t('book.detail.details.readAloudSync.chip.enabled')
})
const readAloudSyncAligned = computed(
  () => readAloudSync.value.state === 'enabled' || (syncsEpubCopiesOnly.value && readAloudSyncAudiobookNote.value == null),
)
const readAloudSyncChipAria = computed(() => t('book.detail.details.readAloudSync.chipAria', { status: readAloudSyncChipLabel.value }))
const readAloudSyncNeedsAttention = computed(
  () => (readAloudSync.value.state === 'unavailable' && !syncsEpubCopiesOnly.value) || readAloudSyncAudiobookNote.value != null,
)
const readAloudSyncToggleLabel = computed(() => {
  if (readAloudSyncSaving.value) return t('book.detail.details.readAloudSync.saving')
  return readAloudSync.value.mode === 'disabled' ? t('book.detail.details.readAloudSync.enable') : t('book.detail.details.readAloudSync.disable')
})

function readAloudSyncUnavailableReason(): string {
  const reason = readAloudSync.value.unavailableReason ?? 'missing_duration'
  if (reason === 'duration_mismatch') {
    return t('book.detail.details.readAloudSync.reason.durationMismatch', {
      audio: formatDuration(readAloudSync.value.audioDurationSeconds),
      overlay: formatDuration(readAloudSync.value.overlayDurationSeconds),
    })
  }
  return t(`book.detail.details.readAloudSync.reason.${reason}`)
}

watch(
  () => props.book.readAloudSync,
  (value) => {
    readAloudSync.value = value
    readAloudSyncError.value = null
  },
)

async function handleToggleReadAloudSync() {
  if (readAloudSyncSaving.value) return
  const mode = readAloudSync.value.mode === 'disabled' ? 'auto' : 'disabled'
  readAloudSyncSaving.value = true
  readAloudSyncError.value = null
  try {
    const res = await api(`/api/v1/books/${props.book.id}/read-aloud-sync`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    })
    if (!res.ok) throw new Error('Failed to update read-aloud sync')
    const updated = (await res.json()) as BookDetail
    readAloudSync.value = updated.readAloudSync
    emit('saved', updated)
  } catch {
    readAloudSyncError.value = t('book.detail.details.readAloudSync.saveFailed')
  } finally {
    readAloudSyncSaving.value = false
  }
}
const authorLinks = computed(() => props.book.authors.filter((author) => author.name.trim().length > 0))
const narratorLine = computed(() => props.book.audioMetadata?.narrators?.map((n) => n.name).join(', ') || null)
function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null) return '-'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return hours > 0 ? t('book.detail.details.durationHm', { hours, minutes }) : t('book.detail.details.durationM', { minutes })
}

const localRating = ref<number | null>(null)
const { labels: providerLabels } = useMetadataProviderLabels()
const communityRatingByProvider = computed(() => {
  const map: Record<string, { score: string; tooltip: string }> = {}
  for (const rating of props.book.communityRatings) {
    if (rating.rating == null || !Number.isFinite(rating.rating)) continue
    const score = Number.isInteger(rating.rating) ? rating.rating.toFixed(0) : rating.rating.toFixed(1)
    const label = providerShortLabel(rating.provider, providerLabels.value[rating.provider])
    const value = formatCommunityRatingValue(rating.rating, rating.ratingCount)
    map[rating.provider] = { score, tooltip: `${label} ${value}` }
  }
  return map
})

watch(
  () => props.book.ratingExact ?? props.book.rating,
  (val) => {
    localRating.value = val ?? null
  },
  { immediate: true },
)

const isSavingRating = ref(false)

async function setRating(rating: number | null) {
  if (isRatingLocked.value || isSavingRating.value) return
  const bookId = props.book.id
  isSavingRating.value = true
  try {
    const updated = await savePersonalRating(bookId, rating)
    if (props.book.id !== bookId) return
    localRating.value = updated.ratingExact ?? updated.rating
    emit('saved', updated)
  } catch {
    toast.error(t('book.bulkActions.ratingFailed'))
  } finally {
    isSavingRating.value = false
  }
}

const {
  draft: personalNoteDraft,
  editing: personalNoteEditing,
  saving: personalNoteSaving,
  error: personalNoteError,
  preview: personalNotePreview,
  hasNote: hasPersonalNote,
  canSave: canSavePersonalNote,
  canClearDraft: canClearPersonalNoteDraft,
  charCount: personalNoteCharCount,
  startEdit: startPersonalNoteEdit,
  cancelEdit: cancelPersonalNoteEdit,
  clearDraft: clearPersonalNoteDraft,
  save: savePersonalNoteDraft,
} = usePersonalNote(computed(() => props.book))

const personalNoteUpdatedLabel = computed(() => (props.book.personalNoteUpdatedAt ? formatDate(props.book.personalNoteUpdatedAt) : null))

function handleEditPersonalReview() {
  showPersonalReview.value = true
  startPersonalNoteEdit()
  void nextTick(() => personalReviewEditor.value?.focus())
}

function handleReadPersonalReview() {
  showPersonalReview.value = true
  personalReviewExpanded.value = true
  void nextTick(() => personalReviewHeading.value?.focus())
}

function handleCancelPersonalReview() {
  cancelPersonalNoteEdit()
  void nextTick(() => personalReviewEditButton.value?.focus())
}

watch(
  () => props.book.id,
  () => {
    showPersonalReview.value = hasPersonalNote.value
    personalReviewExpanded.value = false
  },
)

async function savePersonalNote() {
  const updated = await savePersonalNoteDraft()
  if (updated) {
    emit('saved', updated)
    void nextTick(() => personalReviewEditButton.value?.focus())
  }
}

const bookIdRef = computed(() => props.book.id)
const { sessions: readingSessions, stats: readingStats, loading: readingLogLoading } = useBookReadingLog(bookIdRef)

const { setStatus, updateStatus } = useBookStatus()

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/
const userTimeZone = computed(() => {
  const value = user.value?.settings?.timezone?.trim()
  if (!value) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return value
  } catch {
    return 'UTC'
  }
})

function dateToDateKey(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: userTimeZone.value,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  if (!year || !month || !day) return ''
  return `${year}-${month}-${day}`
}

function toDateInputValue(value: string | null | undefined): string {
  if (!value) return ''
  if (DATE_KEY_RE.test(value)) return value
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  return dateToDateKey(parsed)
}

const addedDate = computed(() => toDateInputValue(props.book.addedAt))
const draftAddedDate = ref('')
const editingAddedDate = ref(false)
const savingAddedDate = ref(false)
const addedDateError = ref<string | null>(null)
const addedDateInput = ref<HTMLInputElement | null>(null)
const addedDateEditButton = ref<HTMLButtonElement | null>(null)

const localReadStatus = ref<ReadStatus | null>(props.book.readStatus?.status ?? null)
const savedReadingDates = ref<{ startedAt: string; finishedAt: string }>({
  startedAt: readingDateToDateKey(props.book.readStatus?.startedAt, userTimeZone.value),
  finishedAt: readingDateToDateKey(props.book.readStatus?.finishedAt, userTimeZone.value),
})
const draftReadingDates = ref<{ startedAt: string; finishedAt: string }>({
  startedAt: savedReadingDates.value.startedAt,
  finishedAt: savedReadingDates.value.finishedAt,
})
const savingReadingDates = ref(false)
const readingDatesError = ref<string | null>(null)
const activeReadingDateField = ref<'startedAt' | 'finishedAt' | null>(null)
const todayDateInput = computed(() => dateToDateKey(new Date()))

function validateAddedDate(value: string): string | null {
  if (!value) return t('book.detail.details.dateAddedRequiredError')
  if (value > todayDateInput.value) return t('book.detail.details.dateAddedFutureError')
  return null
}

const canSaveAddedDate = computed(() => draftAddedDate.value !== addedDate.value && !savingAddedDate.value)

function startEditingAddedDate() {
  if (savingAddedDate.value || isEditingAnyReadingDate.value) return
  draftAddedDate.value = addedDate.value
  addedDateError.value = null
  editingAddedDate.value = true
  void nextTick(() => addedDateInput.value?.focus())
}

function finishAddedDateEdit() {
  editingAddedDate.value = false
  void nextTick(() => addedDateEditButton.value?.focus())
}

async function saveAddedDate() {
  if (!editingAddedDate.value || savingAddedDate.value) return
  const validationError = validateAddedDate(draftAddedDate.value)
  addedDateError.value = validationError
  if (validationError) return

  savingAddedDate.value = true
  try {
    const res = await api(`/api/v1/books/${props.book.id}/added-at`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addedAt: draftAddedDate.value }),
    })
    if (!res.ok) throw new Error()
    const updated = (await res.json()) as BookDetail
    addedDateError.value = null
    emit('saved', updated)
    finishAddedDateEdit()
  } catch {
    addedDateError.value = t('book.detail.details.saveAddedDateError')
  } finally {
    savingAddedDate.value = false
  }
}

function cancelAddedDateEdit() {
  if (!editingAddedDate.value || savingAddedDate.value) return
  addedDateError.value = null
  finishAddedDateEdit()
}

function clearAddedDateError() {
  addedDateError.value = null
}

function normalizeReadStatusDates(readStatus: UserBookStatus | null | undefined) {
  return {
    startedAt: readingDateToDateKey(readStatus?.startedAt, userTimeZone.value),
    finishedAt: readingDateToDateKey(readStatus?.finishedAt, userTimeZone.value),
  }
}

function validateReadingDates(values: { startedAt: string; finishedAt: string }): string | null {
  const { startedAt, finishedAt } = values
  if (startedAt && startedAt > todayDateInput.value) return t('book.detail.details.dateStartedFutureError')
  if (finishedAt && finishedAt > todayDateInput.value) return t('book.detail.details.dateFinishedFutureError')
  if (startedAt && finishedAt && finishedAt < startedAt)
    return t('book.detail.details.dateFinishedBeforeStartedErrorWithDate', { date: formatDisplayDate(startedAt) })
  return null
}

function readingDateSaveError(error: unknown): string {
  const errorCode = typeof error === 'object' && error !== null && 'errorCode' in error ? (error as { errorCode?: unknown }).errorCode : null
  if (errorCode === 'READING_DATE_STARTED_IN_FUTURE') return t('book.detail.details.dateStartedFutureError')
  if (errorCode === 'READING_DATE_FINISHED_IN_FUTURE') return t('book.detail.details.dateFinishedFutureError')
  if (errorCode === 'READING_DATES_INVALID_ORDER') return t('book.detail.details.dateFinishedBeforeStartedError')
  return t('book.detail.details.saveReadingDatesError')
}

const isEditingAnyReadingDate = computed(() => activeReadingDateField.value !== null)
const isEditingAnyDate = computed(() => editingAddedDate.value || isEditingAnyReadingDate.value)

function formatDisplayDate(dateKey: string): string {
  if (!dateKey) return '-'
  const [year, month, day] = dateKey.split('-').map(Number)
  const d = new Date(year!, month! - 1, day!)
  return formatLocaleDate(d, { year: 'numeric', month: 'short', day: 'numeric' })
}

function isEditingReadingDate(field: 'startedAt' | 'finishedAt') {
  return activeReadingDateField.value === field
}

function hasReadingDateFieldChanges(field: 'startedAt' | 'finishedAt') {
  return draftReadingDates.value[field] !== savedReadingDates.value[field]
}

function startEditingReadingDate(field: 'startedAt' | 'finishedAt') {
  if (savingReadingDates.value) return
  activeReadingDateField.value = field
  draftReadingDates.value = { ...savedReadingDates.value }
  readingDatesError.value = null
}

watch(
  draftReadingDates,
  (value) => {
    readingDatesError.value = validateReadingDates(value)
  },
  { deep: true },
)

function applyReadStatusUpdate(updatedReadStatus: UserBookStatus) {
  localReadStatus.value = updatedReadStatus.status
  const normalizedDates = normalizeReadStatusDates(updatedReadStatus)
  savedReadingDates.value = normalizedDates
  draftReadingDates.value = { ...normalizedDates }
  readingDatesError.value = null
  emit('saved', { ...props.book, readStatus: updatedReadStatus })
}

watch(
  () => props.book.readStatus,
  (value) => {
    activeReadingDateField.value = null
    localReadStatus.value = value?.status ?? null
    const normalizedDates = normalizeReadStatusDates(value)
    savedReadingDates.value = normalizedDates
    draftReadingDates.value = { ...normalizedDates }
    readingDatesError.value = null
  },
  { immediate: true },
)

/** The Editions row shows this book's progress as the server works it out, so a book with editions takes the server's view again. */
function refreshEditionProgress() {
  if (editions.value.length > 1) emit('refetch')
}

async function handleSetReadStatus(status: ReadStatus) {
  const prev = localReadStatus.value
  localReadStatus.value = status
  try {
    const updatedReadStatus = await setStatus(props.book.id, status)
    applyReadStatusUpdate(updatedReadStatus)
    refreshEditionProgress()
  } catch {
    localReadStatus.value = prev
  }
}

async function saveReadingDateField(field: 'startedAt' | 'finishedAt') {
  if (!isEditingReadingDate(field)) return
  if (savingReadingDates.value) return
  const validationError = validateReadingDates(draftReadingDates.value)
  readingDatesError.value = validationError
  if (validationError) return

  if (!hasReadingDateFieldChanges(field)) {
    activeReadingDateField.value = null
    return
  }

  const patch =
    field === 'startedAt'
      ? ({ startedAt: draftReadingDates.value.startedAt || null } as const)
      : ({ finishedAt: draftReadingDates.value.finishedAt || null } as const)

  savingReadingDates.value = true
  try {
    const updatedReadStatus = await updateStatus(props.book.id, patch)
    applyReadStatusUpdate(updatedReadStatus)
    activeReadingDateField.value = null
  } catch (error) {
    readingDatesError.value = readingDateSaveError(error)
  } finally {
    savingReadingDates.value = false
  }
}

function cancelReadingDateEdit(field: 'startedAt' | 'finishedAt') {
  if (!isEditingReadingDate(field)) return
  activeReadingDateField.value = null
  draftReadingDates.value[field] = savedReadingDates.value[field]
  readingDatesError.value = null
}

const fileProgressById = ref<Record<number, FileProgress>>({})

/** False until this book's chapter progress has been asked for, so Read does not guess chapter 1. */
const chapterProgressLoaded = ref(false)
const bookChapters = computed(() => comicChapters(props.book.files))
/** A volume marked read reads as finished, even if its chapters were split from a file read whole. */
const volumeMarkedRead = computed(() => localReadStatus.value === 'read')

const comicChapterRows = computed<ComicChapterRow[]>(() =>
  bookChapters.value.map(({ file, number, title, release, slot }) => ({
    fileId: file.id,
    format: file.format ?? 'cbz',
    number,
    title,
    release,
    slot,
    filename: file.filename ?? file.absolutePath.slice(Math.max(file.absolutePath.lastIndexOf('/'), file.absolutePath.lastIndexOf('\\')) + 1),
    percentage: volumeMarkedRead.value ? 100 : (fileProgressById.value[file.id]?.percentage ?? 0),
  })),
)

const chapterProgress = computed(() =>
  chapterProgressOf(bookChapters.value, (fileId) => {
    const saved = fileProgressById.value[fileId]
    return saved ? { percentage: saved.percentage, lastReadAt: saved.lastReadAt ?? saved.updatedAt ?? null } : undefined
  }),
)

/** How far a volume of chapters is read as a whole, each chapter once; null for every other book. */
const volumePercentage = computed<number | null>(() => {
  if (comicChapterRows.value.length === 0) return null
  return volumeMarkedRead.value ? 100 : chapterVolumePercentage(chapterProgress.value)
})

/** Read continues a chapter only when the book reads as comics; an audiobook primary still listens. */
const readsChapters = computed(() => comicChapterRows.value.length > 0 && !!primaryFile.value?.format && isComicFormat(primaryFile.value.format))
/** Read is ready once a volume of chapters knows which chapter to open; other books are ready at once. */
const readTargetReady = computed(() => !readsChapters.value || chapterProgressLoaded.value)

const activityStats = computed(() => {
  const stats = readingStats.value
  return stats && readsChapters.value && volumePercentage.value !== null ? { ...stats, latestEndProgress: volumePercentage.value } : stats
})

const resumeChapterFileId = computed(() => {
  if (comicChapterRows.value.length > 0 && !chapterProgressLoaded.value) return null
  if (volumeMarkedRead.value) return comicChapterRows.value[0]?.fileId ?? null
  return resumeChapterFromProgress(chapterProgress.value)
})
const audiobookProgress = ref<{ percentage: number; assetId: string; positionMs: number; capturedAt: string; revision: number } | null>(null)
const collections = ref<CollectionMembership[]>([])
const koboState = ref<BookKoboState | null>(null)
const supplementalLoading = ref(false)
const resettingFileIds = ref<number[]>([])
const providerIconErrors = ref<Record<string, boolean>>({})

const providerLinks = computed(() => [
  ...createBookProviderLinks(props.book.providerIds, providerLinkSettings.value),
  ...createExternalProviderLinks(props.book.providerIds, props.book.providerLinks, providerLabels.value),
])

const communityRatingBadges = computed(() => {
  const linkByKey = new Map(providerLinks.value.map((link) => [link.key, link]))
  return props.book.communityRatings
    .filter((rating) => rating.rating != null && Number.isFinite(rating.rating))
    .map((rating) => {
      const link = linkByKey.get(rating.provider)
      const meta = communityRatingByProvider.value[rating.provider]
      const label = providerShortLabel(rating.provider, providerLabels.value[rating.provider])
      return {
        key: rating.provider,
        label,
        fallback: label.slice(0, 2).toUpperCase(),
        iconUrl: link?.iconUrl ?? providerIconPathSafe(rating.provider),
        url: link?.url ?? null,
        score: meta?.score ?? '',
        tooltip: meta?.tooltip ?? '',
      }
    })
})

const unlinkedCommunityBadges = computed(() => communityRatingBadges.value.filter((badge) => !badge.url))

const fileProgressRows = computed(() =>
  props.book.files.map((file) => ({
    file,
    progress: fileProgressById.value[file.id] ?? {
      percentage: 0,
      cfi: null,
      pageNumber: null,
      positionSeconds: null,
      mediaOverlayFragment: null,
      mediaOverlaySectionIndex: null,
      updatedAt: null,
    },
  })),
)

function hasMediaOverlayProgress(progress: FileProgress): boolean {
  return (
    (progress.positionSeconds != null && progress.positionSeconds > 0) || !!progress.mediaOverlayFragment || progress.mediaOverlaySectionIndex != null
  )
}

function effectiveFileProgressPercentage(file: BookDetail['files'][number], progress: FileProgress): number {
  if (progress.percentage > 0) return progress.percentage
  const duration = file.mediaOverlay?.durationSeconds
  if (duration != null && duration > 0 && progress.positionSeconds != null && progress.positionSeconds > 0) {
    return (progress.positionSeconds / duration) * 100
  }
  return progress.percentage
}

const detailProgressRows = computed(() =>
  fileProgressRows.value
    .map(({ file, progress }) => ({
      file,
      progress,
      percentage: effectiveFileProgressPercentage(file, progress),
    }))
    .filter(({ progress, percentage }) => percentage > 0 || hasMediaOverlayProgress(progress)),
)

/**
 * One bar per edition: each read file's own progress, and the audiobook's playback position on the
 * audio edition. Two files of one edition keep the further of the two.
 */
const editionProgress = computed<EditionProgress[]>(() => {
  const byKey = new Map<string, EditionProgress>()
  for (const { file, percentage } of detailProgressRows.value) {
    const key = fileFormatKey(file)
    if (!key) continue
    const current = byKey.get(key)
    if (current && current.percentage >= percentage) continue
    byKey.set(key, { key, percentage, finished: percentage >= 100, resetFileId: file.id })
  }
  // One chapter's file says nothing about the volume, and resetting it would reset only that chapter.
  const volume = volumePercentage.value
  if (volume !== null) {
    for (const [key, entry] of byKey) {
      if (isComicFormat(key)) byKey.set(key, { ...entry, percentage: volume, finished: volume >= 100, resetFileId: null })
    }
  }
  const audioEntry = formatEntries.value.find((entry) => entry.audio)
  const audioPercentage = audiobookProgress.value?.percentage ?? 0
  if (audioEntry && audioPercentage > 0) {
    byKey.set(audioEntry.key, { key: audioEntry.key, percentage: audioPercentage, finished: audioPercentage >= 100, resetFileId: -props.book.id })
  }
  return [...byKey.values()]
})

/** The furthest part-read edition, shown beside the reading status. A book marked read or skimmed shows none. */
const heroProgress = computed<number | null>(() => {
  if (localReadStatus.value === 'read' || localReadStatus.value === 'skimmed') return null
  const partial = editionProgress.value.filter((entry) => !entry.finished && entry.percentage > 0)
  return partial.length ? Math.max(...partial.map((entry) => entry.percentage)) : null
})

function handleEditionReset(key: string) {
  const row = editionProgress.value.find((entry) => entry.key === key)
  if (row) void handleResetFileProgress(row)
}

function formatKoboDeviceNames(snapshots: BookKoboState['snapshots']): string {
  const names = snapshots.map((snapshot) => snapshot.deviceName)
  if (names.length === 1) return names.join('')
  if (names.length === 2) return names.join(' and ')
  return `${snapshots.length} devices`
}

const resetHeldDevices = computed(() => (canViewKoreader.value ? (koreaderBookProgress.value?.heldByReset ?? []) : []))

function releaseResetHold(deviceId: string): Promise<boolean> {
  return releaseKoreaderResetHold(props.book.id, deviceId)
}

const koboAnomaly = computed(() => {
  if (!canViewKobo.value) return null
  const snapshots = koboState.value?.snapshots ?? []
  const pendingDelete = snapshots.filter((snapshot) => snapshot.pendingDelete)
  if (pendingDelete.length > 0) {
    return { label: `Pending delete on ${formatKoboDeviceNames(pendingDelete)}`, tooltip: 'Kobo will remove it on the next sync.' }
  }
  const removedByDevice = snapshots.filter((snapshot) => snapshot.removedByDevice)
  if (removedByDevice.length > 0) {
    return { label: `Removed on ${formatKoboDeviceNames(removedByDevice)}`, tooltip: 'Kobo reported this book removed.' }
  }
  const unsynced = snapshots.filter((snapshot) => snapshot.synced === false)
  if (unsynced.length > 0) {
    return { label: `Not synced on ${formatKoboDeviceNames(unsynced)}`, tooltip: 'Queued for the next Kobo sync.' }
  }
  return null
})

const seriesLinks = computed<SeriesDisplayLink[]>(() => {
  const memberships = props.book.seriesMemberships ?? []
  if (memberships.length > 0) {
    return memberships
      .filter((membership) => membership.seriesName.trim().length > 0)
      .slice()
      .sort((a, b) => a.displayOrder - b.displayOrder || a.seriesId - b.seriesId)
      .map((membership) => ({
        key: `${membership.seriesId}-${membership.displayOrder}`,
        seriesId: membership.seriesId,
        label: seriesNameWithPosition(t, membership.seriesName, membership.seriesIndex, membership.unit, membership.volumeIndex),
      }))
  }

  if (!props.book.seriesName) return []
  return [
    {
      key: `primary-${props.book.seriesId ?? 'unknown'}`,
      seriesId: props.book.seriesId ?? null,
      label: seriesNameWithPosition(t, props.book.seriesName, props.book.seriesIndex, null),
    },
  ]
})

function formatAddedDateTime(iso: string): string {
  return formatLocaleDate(new Date(iso), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: userTimeZone.value,
  })
}

function formatDate(iso: string): string {
  return formatLocaleDate(new Date(iso), { year: 'numeric', month: 'short', day: 'numeric', timeZone: userTimeZone.value })
}

function providerLinkStyle(provider: string) {
  const color = getProviderColor(provider)
  return {
    borderColor: `color-mix(in srgb, ${color} 40%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${color} 7%, transparent)`,
  }
}

function handleEditMetadataFromScore() {
  scoreBreakdownOpen.value = false
  router.push({ name: 'book-detail', params: { bookId: props.book.id }, query: { tab: 'edit' } })
}

function handleMoveFromMenu() {
  moreMenuOpen.value = false
  mobileMoreMenuOpen.value = false
  moveToLibraryOpen.value = true
}

function handleMoveOpenChange(open: boolean) {
  moveToLibraryOpen.value = open
}

// The book still exists after a move, it just lives elsewhere, so refresh the
// detail rather than navigating away.
function handleBookMoved() {
  emit('moved')
}

function handleMergeFromMenu() {
  moreMenuOpen.value = false
  mobileMoreMenuOpen.value = false
  mergeRequested.value = true
  mergeOpen.value = true
}

function handleMergeOpenChange(open: boolean) {
  mergeOpen.value = open
}

function handleBooksMerged(event: BookMergedEvent) {
  emit('merged', event)
}

function closeMoreMenus() {
  moreMenuOpen.value = false
  mobileMoreMenuOpen.value = false
}

function handleLinkFromMenu() {
  closeMoreMenus()
  linkSeedIds.value = null
  linkSeedBooks.value = []
  linkRequested.value = true
  linkOpen.value = true
}

/** The blocked merge's books, already chosen: Link lists them instead of asking for them again. */
function handleMergeLinkInstead(bookIds: number[], books: LinkSeedBook[] = []) {
  mergeOpen.value = false
  linkSeedIds.value = bookIds.includes(props.book.id) ? bookIds : [props.book.id, ...bookIds]
  linkSeedBooks.value = books
  linkRequested.value = true
  linkOpen.value = true
}

function handleLinkOpenChange(open: boolean) {
  linkOpen.value = open
}

function handleBooksLinked() {
  emit('links-changed')
}

async function handleUnlinkFromMenu() {
  closeMoreMenus()
  if (await linkActions.unlink(props.book.id)) {
    toast.success(t('book.editions.toast.removed'))
    emit('links-changed')
  } else if (linkActions.error.value) {
    toast.error(linkActions.error.value)
  }
}

async function handleMakeMainFromMenu() {
  closeMoreMenus()
  const groupId = props.book.linkGroupId
  if (groupId == null) return
  if (await linkActions.makeLead(groupId, props.book.id)) {
    toast.success(t('book.editions.toast.madeMain'))
    emit('links-changed')
  } else if (linkActions.error.value) {
    toast.error(linkActions.error.value)
  }
}

function handleShowAllEditions() {
  void discoverRow.value?.showEditions()
}

function editionLabelFor(bookId: number): string {
  return editions.value.find((entry) => entry.summary.bookId === bookId)?.label ?? ''
}

async function handleMakeMainEdition(bookId: number) {
  const groupId = props.book.linkGroupId
  if (groupId == null) return
  if (await linkActions.makeLead(groupId, bookId)) {
    toast.success(
      bookId === props.book.id ? t('book.editions.toast.madeMain') : t('book.editions.toast.madeMainOther', { label: editionLabelFor(bookId) }),
    )
    emit('links-changed')
  } else if (linkActions.error.value) {
    toast.error(linkActions.error.value)
  }
}

async function handleRemoveEdition(bookId: number) {
  const label = editionLabelFor(bookId)
  if (await linkActions.unlink(bookId)) {
    toast.success(bookId === props.book.id ? t('book.editions.toast.removed') : t('book.editions.toast.removedOther', { label }))
    emit('links-changed')
  } else if (linkActions.error.value) {
    toast.error(linkActions.error.value)
  }
}

function handleDeleteFromMenu() {
  moreMenuOpen.value = false
  mobileMoreMenuOpen.value = false
  promptDelete(props.book.id, deleteEditionsChoice(props.book, canDeleteInLibrary))
}

function canDeleteInLibrary(libraryId: number | undefined): boolean {
  return hasLibraryPermission(Permission.LibraryDeleteBooks, libraryId, 'editor')
}

function handleSendFromMenu() {
  moreMenuOpen.value = false
  mobileMoreMenuOpen.value = false
  showSendDialog.value = true
}

function handleOpenResetReadingState() {
  moreMenuOpen.value = false
  mobileMoreMenuOpen.value = false
  openResetReadingStateDialog()
}

async function handleResetReadingState() {
  const result = await resetReadingState()
  if (!result) return

  await loadSupplemental()
  emit('saved', { ...props.book, readStatus: result.readStatus })
  refreshEditionProgress()
}

function handleCoverLoad(ratio: number | null) {
  coverLoaded.value = true
  coverFailed.value = false
  coverImageRatio.value = ratio
}

function handleCoverError() {
  coverLoaded.value = false
  coverFailed.value = true
  coverImageRatio.value = null
}

const canOpenCoverLightbox = computed(() => hasCover.value && coverLoaded.value && !coverFailed.value)

function handleCoverClick() {
  if (!canOpenCoverLightbox.value) return
  coverLightboxMedium.value = undefined
  coverLightboxOpen.value = true
}

function handleCoverStackOpen(medium: CoverMedium) {
  coverLightboxMedium.value = medium
  coverLightboxOpen.value = true
}

function handleCoverLightboxOpenChange(open: boolean) {
  coverLightboxOpen.value = open
}

function openEditCover() {
  if (!canEditMetadata.value) return
  router.push({ name: 'book-detail', params: { bookId: props.book.id }, query: { tab: 'edit' } })
}

function openBookWithMode(mode?: 'peek') {
  if (!readTargetReady.value) return
  const chapter = readsChapters.value ? props.book.files.find((candidate) => candidate.id === resumeChapterFileId.value) : undefined
  const file = chapter ?? primaryFile.value
  if (!file) return
  router.push({
    name: 'reader',
    params: { bookId: props.book.id, fileId: file.id },
    query: mode === 'peek' ? { format: file.format ?? 'epub', mode } : { format: file.format ?? 'epub' },
  })
}

function openBook() {
  openBookWithMode()
}

function peekBook() {
  openBookWithMode('peek')
}

function openBookFile(file: BookDetail['files'][number], mode?: 'peek') {
  readMenuOpen.value = false
  mobileReadMenuOpen.value = false
  router.push({
    name: 'reader',
    params: { bookId: props.book.id, fileId: file.id },
    query: mode === 'peek' ? { format: file.format ?? 'epub', mode } : { format: file.format ?? 'epub' },
  })
}

function isResettingFile(fileId: number | null): boolean {
  return fileId != null && resettingFileIds.value.includes(fileId)
}

function setFileResetting(fileId: number, resetting: boolean): void {
  if (resetting) {
    if (resettingFileIds.value.includes(fileId)) return
    resettingFileIds.value = [...resettingFileIds.value, fileId]
    return
  }
  resettingFileIds.value = resettingFileIds.value.filter((id) => id !== fileId)
}

async function handleResetFileProgress(row: EditionProgress) {
  const fileId = row.resetFileId
  if (fileId == null || isResettingFile(fileId)) return
  if (!window.confirm(t('book.detail.details.resetProgressConfirm', { label: formatKeyName(row.key) }))) return

  setFileResetting(fileId, true)
  try {
    const res =
      fileId < 0 ? await api(`/api/v1/audiobooks/${props.book.id}/playback-state`, { method: 'DELETE' }) : await clearReadingProgress(fileId)
    if (!res.ok) throw new Error('Failed to reset file progress')
    await loadSupplemental()
  } finally {
    setFileResetting(fileId, false)
  }
}

let supplementalRequestId = 0

async function loadSupplemental() {
  const requestId = ++supplementalRequestId
  supplementalLoading.value = true
  chapterProgressLoaded.value = false
  const hasAudio = props.book.files.some((f) => f.format && FORMAT_TO_GROUP[f.format] === 'audio')
  try {
    const progressPromise = fetchBookProgress(props.book.id).catch(() => null)
    const audioProgressPromise = hasAudio ? api(`/api/v1/audiobooks/${props.book.id}/playback-state`).catch(() => null) : Promise.resolve(null)
    const collectionsPromise = api('/api/v1/collections/membership', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookIds: [props.book.id] }),
    })
    const koboPromise = canViewKobo.value ? api(`/api/v1/books/${props.book.id}/kobo-state`) : Promise.resolve(null)
    const koreaderProgressPromise = canViewKoreader.value ? fetchKoreaderProgress(props.book.id) : Promise.resolve()

    const [fetchedProgressRows, audioProgressRes, collectionsRes, koboRes] = await Promise.all([
      progressPromise,
      audioProgressPromise,
      collectionsPromise,
      koboPromise,
    ])
    await koreaderProgressPromise

    if (requestId !== supplementalRequestId) return

    const progressRows: FileProgressRow[] = fetchedProgressRows ?? []
    const progressMap: Record<number, FileProgress> = {}
    for (const row of progressRows) {
      if (!Number.isFinite(row.fileId)) continue
      progressMap[row.fileId] = {
        percentage: typeof row.percentage === 'number' && Number.isFinite(row.percentage) ? row.percentage : 0,
        cfi: row.cfi,
        pageNumber: row.pageNumber,
        positionSeconds: typeof row.positionSeconds === 'number' && Number.isFinite(row.positionSeconds) ? row.positionSeconds : null,
        mediaOverlayFragment: typeof row.mediaOverlayFragment === 'string' ? row.mediaOverlayFragment : null,
        mediaOverlaySectionIndex:
          typeof row.mediaOverlaySectionIndex === 'number' && Number.isFinite(row.mediaOverlaySectionIndex) ? row.mediaOverlaySectionIndex : null,
        updatedAt: row.updatedAt,
        lastReadAt: row.lastReadAt ?? null,
      }
    }
    fileProgressById.value = progressMap

    if (audioProgressRes && audioProgressRes.ok) {
      const data = await audioProgressRes.json()
      audiobookProgress.value = data
        ? {
            percentage: data.percentage,
            assetId: data.assetId,
            positionMs: data.positionMs,
            capturedAt: data.capturedAt,
            revision: data.revision,
          }
        : null
    } else {
      audiobookProgress.value = null
    }

    const fetchedCollections = collectionsRes.ok ? ((await collectionsRes.json()) as CollectionMembership[]) : []
    collections.value = fetchedCollections.filter((collection) => (collection.memberCount ?? 0) > 0)

    if (canViewKobo.value) {
      const fallbackSyncCollections = collections.value.filter((c) => c.syncToKobo && (c.memberCount ?? 0) > 0).map((c) => c.name)
      if (koboRes && koboRes.ok) {
        const data = (await koboRes.json()) as BookKoboState
        koboState.value = {
          ...data,
          syncCollections: data.syncCollections.length > 0 ? data.syncCollections : fallbackSyncCollections,
        }
      } else {
        koboState.value = {
          eligibleForKoboSync: fallbackSyncCollections.length > 0,
          syncCollections: fallbackSyncCollections,
          readingState: null,
          snapshots: [],
        }
      }
    } else {
      koboState.value = null
    }
  } catch {
    if (requestId !== supplementalRequestId) return
    fileProgressById.value = {}
    audiobookProgress.value = null
    collections.value = []
    koboState.value = canViewKobo.value
      ? {
          eligibleForKoboSync: false,
          syncCollections: [],
          readingState: null,
          snapshots: [],
        }
      : null
  } finally {
    if (requestId === supplementalRequestId) {
      supplementalLoading.value = false
      // A failed request still settles here, so Read falls back to the first chapter instead of staying off.
      chapterProgressLoaded.value = true
    }
  }
}

watch(
  () => `${props.book.id}:${props.book.files.map((f) => f.id).join(',')}:${canViewKobo.value ? 'kobo' : 'nokobo'}`,
  () => {
    providerIconErrors.value = {}
    void loadSupplemental()
  },
  { immediate: true },
)
</script>

<template>
  <div v-if="book.status === 'missing'" class="mb-6 flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3">
    <TriangleAlert class="size-4 text-amber-500 shrink-0 mt-0.5" />
    <div>
      <p class="text-sm font-medium text-amber-600 dark:text-amber-400">{{ t('book.detail.details.filesNotFound') }}</p>
      <p class="text-xs text-muted-foreground mt-0.5">
        {{ t('book.detail.details.filesNotFoundDescription') }}
      </p>
    </div>
  </div>

  <!-- Below 46rem of pane width the page is a single column. Above it, the shelf follows the
       natural height of the three-column content instead of being pinned to the viewport bottom. -->
  <div
    ref="detailsLayoutEl"
    data-test="details-layout"
    class="flex flex-col gap-5 @min-[46rem]/book-detail:grid @min-[46rem]/book-detail:content-start @min-[46rem]/book-detail:grid-cols-[clamp(12rem,23cqi,17rem)_minmax(16rem,1fr)_clamp(15rem,26cqi,19.25rem)] @min-[46rem]/book-detail:gap-x-6 @min-[46rem]/book-detail:gap-y-5"
  >
    <!-- Cover column -->
    <div
      ref="coverColumnEl"
      data-test="cover-column"
      class="flex min-w-0 flex-col gap-4 @min-[46rem]/book-detail:col-start-1 @min-[46rem]/book-detail:row-start-1 @min-[46rem]/book-detail:min-h-0 @min-[46rem]/book-detail:self-start"
    >
      <div class="flex items-start gap-4 sm:gap-5 @min-[46rem]/book-detail:block @min-[46rem]/book-detail:min-h-0">
        <div
          class="w-28 shrink-0 sm:w-36 @min-[46rem]/book-detail:flex @min-[46rem]/book-detail:w-full @min-[46rem]/book-detail:items-start @min-[46rem]/book-detail:justify-end"
          :class="!showCoverStack && hasCover && coverLoaded && !coverFailed ? 'cursor-zoom-in' : ''"
        >
          <div
            class="w-full @min-[46rem]/book-detail:max-h-full @min-[46rem]/book-detail:max-w-[var(--detail-cover-max-width)]"
            :style="{ '--detail-cover-max-width': coverMaxWidth }"
          >
            <BookCoverStack
              v-if="showCoverStack"
              :book="book"
              :face="isFaceAudio ? 'audio' : 'ebook'"
              :editable="canEditMetadata"
              @open="handleCoverStackOpen"
              @edit="openEditCover"
            />
            <BookCoverSurface
              v-else
              class="book-cover-surface--spine-fitted group relative w-full overflow-hidden rounded-lg shadow-lg shadow-black/40"
              :disable-spine="isFaceAudio"
              :is-comic="isPrimaryComic"
              :class="hasCover && coverLoaded && !coverFailed ? 'cursor-zoom-in' : ''"
              :style="{ aspectRatio: detailCoverAspectRatio }"
            >
              <button
                v-if="canOpenCoverLightbox"
                type="button"
                class="absolute inset-0 z-[4] cursor-zoom-in rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :aria-label="t('book.detail.details.viewCover')"
                @click="handleCoverClick"
              />
              <Tooltip v-if="canEditMetadata">
                <TooltipTrigger as-child>
                  <button
                    class="absolute top-1.5 right-1.5 z-10 p-1 rounded-xs bg-black/50 text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                    :aria-label="t('book.detail.details.editCover')"
                    @click.stop="openEditCover"
                  >
                    <Pencil class="size-3" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{{ t('book.detail.details.editCover') }}</TooltipContent>
              </Tooltip>
              <BookCoverArtwork
                :src="coverSrc"
                :has-cover="hasCover"
                :title="coverPlaceholderTitle"
                :author-line="book.authors.map((a) => a.name).join(', ') || null"
                :is-audio="isFaceAudio"
                :seed="coverSeed"
                :alt="book.title ?? ''"
                :frame-aspect-ratio="detailCoverAspectRatio"
                loading="eager"
                backdrop-class="blur-lg brightness-50"
                :spine="!isFaceAudio"
                :is-comic="isPrimaryComic"
                :authors="coverAuthors"
                :subtitle="book.subtitle"
                :series-name="book.seriesName"
                :series-index="book.seriesIndex"
                :genres="book.genres"
                @load="handleCoverLoad"
                @error="handleCoverError"
              />
            </BookCoverSurface>
          </div>
        </div>

        <!-- Compact identity, replaced by the full block in column two from 46rem -->
        <div class="min-w-0 flex-1 @min-[46rem]/book-detail:hidden">
          <h1 class="text-lg font-bold leading-snug break-words sm:text-xl">{{ book.title ?? t('book.detail.details.untitled') }}</h1>
          <p v-if="book.subtitle" class="mt-1 text-sm leading-snug text-muted-foreground break-words">{{ book.subtitle }}</p>
          <p v-if="authorLinks.length" class="mt-2 text-[13px] break-words">
            <span class="text-muted-foreground">{{ t('book.detail.details.by') }}</span>
            <span class="ml-1 font-semibold">
              <template v-for="(author, index) in authorLinks" :key="`m-${author.id}-${index}`">
                <RouterLink
                  :to="{ name: 'author-detail', params: { id: author.id } }"
                  class="transition-colors hover:text-primary hover:underline underline-offset-2"
                  >{{ author.name }}</RouterLink><span v-if="index < authorLinks.length - 1">, </span>
              </template>
            </span>
          </p>
          <p v-if="narratorLine" class="mt-1 text-[13px] break-words">
            <span class="text-muted-foreground">{{ t('book.detail.details.narratedBy') }}</span>
            <span class="ml-1 font-semibold">{{ narratorLine }}</span>
          </p>
          <div v-if="seriesLinks.length" class="mt-2 flex flex-wrap gap-1.5">
            <template v-for="series in seriesLinks" :key="`m-${series.key}`">
              <RouterLink
                v-if="series.seriesId != null"
                :to="{ name: 'series-detail', params: { seriesId: series.seriesId } }"
                class="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium transition-colors hover:bg-muted/80"
                >{{ series.label }}</RouterLink
              >
              <span v-else class="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium">{{ series.label }}</span>
            </template>
          </div>
          <div class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <button class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
                  <component :is="STATUS_ICONS[localReadStatus ?? 'unread']" class="size-3.5" :class="STATUS_COLORS[localReadStatus ?? 'unread']" />
                  {{ readStatusLabel(localReadStatus ?? 'unread') }}
                  <ChevronDown class="size-3 opacity-60" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem v-for="status in READ_STATUSES" :key="status" @click="handleSetReadStatus(status)">
                  <component :is="STATUS_ICONS[status]" class="mr-2 size-4" :class="STATUS_COLORS[status]" />
                  {{ readStatusLabel(status) }}
                  <Check v-if="localReadStatus === status" class="ml-auto size-3 text-primary" />
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <HeroReadingProgress v-if="heroProgress !== null" :percentage="heroProgress" />
            <PersonalReviewToggle
              :expanded="showPersonalReview"
              :controls="personalReviewId"
              :has-review="hasPersonalNote"
              @toggle="togglePersonalReview"
            />
          </div>
        </div>
      </div>

      <EditionStrip
        v-if="editions.length > 1"
        :editions="editions"
        layout="scroll"
        class="mt-3 @min-[46rem]/book-detail:hidden"
        @show-all="handleShowAllEditions"
      />

      <div ref="coverActionsEl" data-test="cover-actions">
        <div class="space-y-2">
          <div class="flex gap-2">
            <!-- Read/Play button: split when multiple files, plain when single -->
            <div v-if="hasMultipleFiles" class="flex flex-1 h-9 rounded-md overflow-hidden">
              <button
                class="flex flex-1 items-center justify-center gap-2 bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
                :disabled="!primaryFile || !readTargetReady"
                @click="openBook"
              >
                <Headphones v-if="isPrimaryAudio" class="size-4" />
                <BookOpen v-else class="size-4" />
                {{ isPrimaryAudio ? t('book.detail.details.listen') : t('book.detail.details.read') }}
              </button>
              <div class="w-px bg-primary-foreground/20 shrink-0" />
              <Popover :open="readMenuOpen" @update:open="(v) => (readMenuOpen = v)">
                <PopoverTrigger as-child>
                  <button
                    class="w-8 shrink-0 flex items-center justify-center bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                    :title="t('book.detail.details.chooseFormat')"
                  >
                    <ChevronDown class="size-3.5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent class="w-52 p-1" align="end">
                  <button
                    v-for="file in openableFiles"
                    :key="file.id"
                    class="flex w-full items-center gap-2.5 px-2 py-1.5 rounded-xs text-sm hover:bg-muted transition-colors"
                    @click="openBookFile(file)"
                  >
                    <BookFormatChip :format-key="fileFormatKey(file) ?? '?'" class="shrink-0 rounded-xs px-1.5 py-0.5 text-[10px] tracking-wider" />
                    <span class="flex-1 text-left text-muted-foreground text-xs truncate">
                      <template v-if="isMultiTrackAudio && FORMAT_TO_GROUP[file.format!] === 'audio'">{{
                        t('book.detail.details.audiobook')
                      }}</template>
                      <template v-else>{{ formatFileSize(file.sizeBytes) }}</template>
                    </span>
                    <span v-if="file.role === 'primary' && !isMultiTrackAudio" class="text-[10px] text-primary font-medium shrink-0">{{
                      t('book.detail.details.primary')
                    }}</span>
                  </button>
                </PopoverContent>
              </Popover>
            </div>
            <button
              v-else
              class="flex flex-1 items-center justify-center gap-2 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
              :disabled="!primaryFile || !readTargetReady"
              @click="openBook"
            >
              <Headphones v-if="isPrimaryAudio" class="size-4" />
              <BookOpen v-else class="size-4" />
              {{ isPrimaryAudio ? t('book.detail.details.listen') : t('book.detail.details.read') }}
            </button>

            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center h-9 w-12 shrink-0 rounded-md border border-input bg-background hover:bg-muted transition-colors disabled:opacity-50"
                  :disabled="!primaryFile || !readTargetReady"
                  :aria-label="t('book.detail.details.peek')"
                  @click="peekBook"
                >
                  <Eye class="size-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ t('book.detail.details.peek') }}</TooltipContent>
            </Tooltip>
          </div>

          <div class="flex gap-2">
            <div v-if="hasPermission('library_download')" class="flex-1">
              <BookDownloadButton :files="book.files" :book-id="book.id" :format-priority="book.formatPriority" />
            </div>
            <button
              class="flex flex-1 items-center justify-center h-9 rounded-md border border-input bg-background text-sm hover:bg-muted transition-colors"
              @click="addToCollectionOpen = true"
            >
              <Library class="size-3.5" />
            </button>
            <button
              v-if="hasPermission('email_send')"
              class="flex flex-1 items-center justify-center h-9 rounded-md border border-input bg-background text-sm hover:bg-muted transition-colors"
              :aria-label="t('book.detail.details.sendViaEmail')"
              @click="handleSendFromMenu"
            >
              <Send class="size-3.5" />
            </button>
            <Popover
              v-if="canManageReadingState || canEditMetadata || canMergeBook || canLinkBook || canUnlinkBook || canDeleteBook"
              v-model:open="moreMenuOpen"
            >
              <PopoverTrigger as-child>
                <button
                  class="flex flex-1 items-center justify-center h-9 rounded-md border border-border bg-background text-foreground hover:bg-muted transition-colors"
                  :aria-label="t('book.detail.details.moreActions')"
                >
                  <MoreVertical class="size-3.5" aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverContent class="w-max min-w-44 max-w-[min(18rem,calc(100vw-2rem))] p-1" align="end">
                <button
                  v-if="canManageReadingState"
                  class="flex w-full items-center gap-2 px-2 py-1.5 text-start rounded-xs text-sm text-foreground hover:bg-muted transition-colors"
                  @click="handleOpenResetReadingState"
                >
                  <RotateCcw class="size-3.5 shrink-0" />
                  Reset reading state
                </button>
                <button
                  v-if="canEditMetadata"
                  class="flex w-full items-center gap-2 px-2 py-1.5 text-start rounded-xs text-sm hover:bg-muted transition-colors"
                  :disabled="book?.libraryReadOnly"
                  :title="book?.libraryReadOnly ? t('library.readOnly.reason') : undefined"
                  @click="handleMoveFromMenu"
                >
                  <FolderInput class="size-3.5 shrink-0" />
                  {{ t('book.move.action') }}
                </button>
                <button
                  v-if="canMergeBook"
                  class="flex w-full items-center gap-2 px-2 py-1.5 text-start rounded-xs text-sm text-foreground hover:bg-muted transition-colors"
                  data-testid="detail-merge-book"
                  :disabled="book?.libraryReadOnly"
                  :title="book?.libraryReadOnly ? t('library.readOnly.reason') : undefined"
                  @click="handleMergeFromMenu"
                >
                  <Combine class="size-3.5 shrink-0" aria-hidden="true" />
                  {{ t('book.merge.detailAction') }}
                </button>
                <button
                  v-if="canLinkBook"
                  class="flex w-full items-center gap-2 px-2 py-1.5 text-start rounded-xs text-sm text-foreground hover:bg-muted transition-colors"
                  data-testid="detail-link-book"
                  @click="handleLinkFromMenu"
                >
                  <Link2 class="size-3.5 shrink-0" aria-hidden="true" />
                  {{ t('book.editions.addAction') }}
                </button>
                <button
                  v-if="canMakeMainBook"
                  class="flex w-full items-center gap-2 px-2 py-1.5 text-start rounded-xs text-sm text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                  :disabled="linkActions.pending.value"
                  data-testid="detail-make-main-book"
                  @click="handleMakeMainFromMenu"
                >
                  <Crown class="size-3.5 shrink-0" aria-hidden="true" />
                  {{ t('book.editions.makeMain') }}
                </button>
                <button
                  v-if="canUnlinkBook"
                  class="flex w-full items-center gap-2 px-2 py-1.5 text-start rounded-xs text-sm text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                  :disabled="linkActions.pending.value"
                  data-testid="detail-unlink-book"
                  @click="handleUnlinkFromMenu"
                >
                  <Unlink class="size-3.5 shrink-0" aria-hidden="true" />
                  {{ t('book.editions.remove') }}
                </button>
                <button
                  v-if="canDeleteBook"
                  class="flex w-full items-center gap-2 px-2 py-1.5 text-start rounded-xs text-sm text-destructive hover:bg-destructive/10 transition-colors"
                  @click="handleDeleteFromMenu"
                >
                  <Trash2 class="size-3.5 shrink-0" />
                  Delete book
                </button>
              </PopoverContent>
            </Popover>
          </div>
        </div>

        <KoreaderResetHoldNotice v-if="resetHeldDevices.length > 0" class="mt-2" :held="resetHeldDevices" :release="releaseResetHold" />
        <Tooltip v-if="koboAnomaly">
          <TooltipTrigger as-child>
            <div class="mt-2 flex items-center gap-1.5 cursor-help" tabindex="0">
              <TriangleAlert class="size-3 text-amber-500 shrink-0" />
              <p class="text-[11px] text-amber-500">{{ koboAnomaly.label }}</p>
            </div>
          </TooltipTrigger>
          <TooltipContent>{{ koboAnomaly.tooltip }}</TooltipContent>
        </Tooltip>
      </div>

      <StoryGuideCard v-if="storyGuideBesideCover === true" :book-id="book.id" :book-title="book.title" />
    </div>

    <!-- Main column -->
    <div
      class="flex min-w-0 flex-col gap-2.5 @min-[46rem]/book-detail:col-start-2 @min-[46rem]/book-detail:row-start-1 @min-[46rem]/book-detail:min-h-0 @min-[46rem]/book-detail:self-start @min-[46rem]/book-detail:overflow-y-auto"
    >
      <div class="hidden @min-[46rem]/book-detail:block">
        <!-- Identity block -->
        <h1 class="-mt-1 text-2xl font-bold leading-tight">{{ book.title ?? t('book.detail.details.untitled') }}</h1>
        <p v-if="book.subtitle" class="text-base text-muted-foreground mt-1 leading-snug">{{ book.subtitle }}</p>
        <EditionStrip v-if="editions.length > 1" :editions="editions" class="mt-2" @show-all="handleShowAllEditions" />

        <div class="flex items-baseline flex-wrap gap-x-2 gap-y-1 mt-3">
          <p v-if="authorLinks.length" class="text-sm">
            <span class="text-muted-foreground">{{ t('book.detail.details.by') }}</span>
            <span class="ml-1 font-medium text-foreground">
              <template v-for="(author, index) in authorLinks" :key="`${author.id}-${index}`">
                <RouterLink
                  :to="{ name: 'author-detail', params: { id: author.id } }"
                  class="hover:text-primary hover:underline underline-offset-2 transition-colors"
                  >{{ author.name }}</RouterLink><span v-if="index < authorLinks.length - 1">, </span>
              </template>
            </span>
          </p>
          <p v-if="narratorLine" class="text-sm">
            <span class="text-muted-foreground">{{ t('book.detail.details.narratedBy') }}</span>
            <span class="ml-1 font-medium text-foreground">{{ narratorLine }}</span>
          </p>
          <template v-if="seriesLinks.length">
            <span class="text-muted-foreground text-xs">·</span>
            <span class="inline-flex flex-wrap items-center gap-1">
              <template v-for="series in seriesLinks" :key="series.key">
                <RouterLink
                  v-if="series.seriesId != null"
                  :to="{ name: 'series-detail', params: { seriesId: series.seriesId } }"
                  class="text-xs px-2 py-0.5 rounded-xs bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
                  >{{ series.label }}</RouterLink
                >
                <span v-else class="text-xs px-2 py-0.5 rounded-xs bg-muted text-muted-foreground">{{ series.label }}</span>
              </template>
            </span>
          </template>
        </div>

        <div class="mt-3 flex flex-wrap items-center gap-x-1 gap-y-1.5">
          <div class="flex items-center gap-1">
            <PersonalRatingStars :rating="localRating" :interactive="!isRatingLocked" :disabled="isSavingRating" :size="18" @rate="setRating" />
            <span v-if="localRating !== null" class="text-xs tabular-nums text-muted-foreground">{{ formatNumber(localRating) }}</span>
          </div>

          <template v-if="isRatingLocked">
            <Tooltip>
              <TooltipTrigger as-child>
                <div class="ml-1 p-1 rounded-full bg-primary/10 text-primary">
                  <Lock class="size-3" />
                </div>
              </TooltipTrigger>
              <TooltipContent>{{ t('book.detail.details.ratingLocked') }}</TooltipContent>
            </Tooltip>
          </template>

          <div class="w-px h-3.5 bg-border mx-1.5" />

          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <button class="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                <component :is="STATUS_ICONS[localReadStatus ?? 'unread']" class="size-3.5" :class="STATUS_COLORS[localReadStatus ?? 'unread']" />
                {{ readStatusLabel(localReadStatus ?? 'unread') }}
                <ChevronDown class="size-3 opacity-60" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem v-for="status in READ_STATUSES" :key="status" @click="handleSetReadStatus(status)">
                <component :is="STATUS_ICONS[status]" class="size-4 mr-2" :class="STATUS_COLORS[status]" />
                {{ readStatusLabel(status) }}
                <Check v-if="localReadStatus === status" class="size-3 ml-auto text-primary" />
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <HeroReadingProgress v-if="heroProgress !== null" :percentage="heroProgress" class="ms-2" />

          <div class="w-px h-3.5 bg-border mx-1.5" />

          <PersonalReviewToggle
            :expanded="showPersonalReview"
            :controls="personalReviewId"
            :has-review="hasPersonalNote"
            @toggle="togglePersonalReview"
          />
        </div>
      </div>

      <!-- Format badges + provider links -->
      <div v-if="formatEntries.length || providerLinks.length || unlinkedCommunityBadges.length" class="flex flex-wrap items-center gap-2">
        <BookFormatChip
          v-for="entry in formatEntries"
          :key="entry.key"
          :format-key="entry.key"
          :primary="entry.primary"
          class="rounded-xs px-2 py-0.5 text-[10px] tracking-wider"
        />
        <ReadAloudInviteChip v-if="readAloudInvite" @create="handleCreateReadAloud" />
        <Popover v-if="showReadAloudSync">
          <PopoverTrigger as-child>
            <button
              type="button"
              data-test="read-aloud-sync-trigger"
              class="inline-flex h-6 items-center overflow-hidden rounded-md border border-border text-[11px] font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              :aria-label="readAloudSyncChipAria"
              :title="readAloudSyncChipAria"
            >
              <span class="flex size-6 items-center justify-center">
                <ReadAloudSyncMeter :aligned="readAloudSyncAligned" :muted="readAloudSync.state === 'disabled'" />
              </span>
              <span class="flex h-full items-center gap-1.5 border-l border-border/60 bg-background/50 pl-1.5 pr-1">
                {{ readAloudSyncChipLabel }}
                <span v-if="readAloudSyncNeedsAttention" data-test="read-aloud-sync-attention" class="size-1.5 shrink-0 rounded-full bg-warning" />
                <ChevronDown class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              </span>
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" class="w-80 max-w-[calc(100vw-2rem)] p-3">
            <div data-test="read-aloud-sync">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p class="text-xs font-semibold text-foreground">{{ t('book.detail.details.readAloudSync.title') }}</p>
                <span class="text-[11px] text-muted-foreground">{{ readAloudSyncStatus }}</span>
              </div>
              <p class="mt-1 text-xs text-muted-foreground">
                {{ offersReadAloudInSync ? t('book.detail.details.readAloudSync.noneYet') : readAloudSyncDescription }}
              </p>
              <p v-if="readAloudSyncAudiobookNote" data-test="read-aloud-sync-audiobook-note" class="mt-1 text-xs text-muted-foreground">
                {{ readAloudSyncAudiobookNote }}
              </p>
              <p v-if="readAloudSyncError" class="mt-1 text-xs text-destructive" role="status" aria-live="polite">
                {{ readAloudSyncError }}
              </p>
              <div class="mt-3 flex justify-end">
                <button
                  v-if="offersReadAloudInSync"
                  type="button"
                  data-test="read-aloud-sync-create"
                  class="inline-flex items-center gap-1.5 rounded-md border border-primary/60 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-foreground transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  @click="handleCreateReadAloud"
                >
                  <ReadAloudSparkles class="size-3.5 text-primary" />
                  {{ t('book.detail.files.readAloud.action') }}
                </button>
                <button
                  v-else
                  type="button"
                  data-test="read-aloud-sync-toggle"
                  class="rounded-md border border-input px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  :disabled="readAloudSyncSaving"
                  @click="handleToggleReadAloudSync"
                >
                  {{ readAloudSyncToggleLabel }}
                </button>
              </div>
            </div>
          </PopoverContent>
        </Popover>
        <div v-if="providerLinks.length || unlinkedCommunityBadges.length" class="flex items-center flex-wrap gap-2 w-full sm:w-auto sm:shrink-0">
          <div class="hidden sm:block w-px h-3.5 bg-border" />
          <a
            v-for="link in providerLinks"
            :key="link.key"
            :href="link.url"
            target="_blank"
            rel="noopener noreferrer"
            :title="communityRatingByProvider[link.key]?.tooltip ?? t('book.detail.details.openIn', { provider: link.label })"
            class="inline-flex h-6 items-center overflow-hidden rounded-md border transition-colors hover:bg-muted/60"
            :style="providerLinkStyle(link.key)"
          >
            <span class="flex size-6 items-center justify-center">
              <img
                v-if="link.iconUrl && !providerIconErrors[link.key]"
                :src="link.iconUrl"
                :alt="link.label"
                class="size-3.5 rounded-[2px] object-contain"
                loading="lazy"
                @error="providerIconErrors[link.key] = true"
              />
              <span v-else class="text-[8px] font-bold leading-none text-foreground">{{ link.fallback }}</span>
            </span>
            <span
              v-if="communityRatingByProvider[link.key]"
              class="flex h-full items-center border-l border-border/60 bg-background/50 px-1.5 text-[11px] font-semibold tabular-nums text-foreground"
            >
              {{ communityRatingByProvider[link.key]?.score }}
            </span>
          </a>
          <span
            v-for="badge in unlinkedCommunityBadges"
            :key="badge.key"
            :title="badge.tooltip"
            class="inline-flex h-6 items-center overflow-hidden rounded-md border"
            :style="providerLinkStyle(badge.key)"
          >
            <span class="flex size-6 items-center justify-center">
              <img
                v-if="!providerIconErrors[badge.key]"
                :src="badge.iconUrl ?? undefined"
                :alt="badge.label"
                class="size-3.5 rounded-[2px] object-contain"
                loading="lazy"
                @error="providerIconErrors[badge.key] = true"
              />
              <span v-else class="text-[8px] font-bold leading-none text-foreground">{{ badge.fallback }}</span>
            </span>
            <span
              class="flex h-full items-center border-l border-border/60 bg-background/50 px-1.5 text-[11px] font-semibold tabular-nums text-foreground"
            >
              {{ badge.score }}
            </span>
          </span>
        </div>
      </div>

      <!-- Genres + Tags -->
      <div v-if="book.genres.length || book.tags.length" class="space-y-1">
        <div v-if="book.genres.length" class="relative">
          <div data-test="genre-row" class="-m-1 flex min-w-0 items-center gap-1.5 overflow-hidden p-1 whitespace-nowrap">
            <BookTaxonomyPill
              v-for="(genre, index) in displayedGenres"
              :key="`${genre}-${index}`"
              data-test="visible-genre"
              kind="genre"
              :name="genre"
              :id="genreIds.get(genre)"
            />
            <Popover v-if="genreHiddenCount > 0" v-model:open="hiddenGenresOpen">
              <PopoverTrigger as-child>
                <button
                  type="button"
                  data-test="genre-overflow-trigger"
                  class="shrink-0 whitespace-nowrap rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  :aria-label="t('book.detail.details.moreCount', { count: genreHiddenCount })"
                >
                  +{{ genreHiddenCount }}
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" class="w-80 max-w-[calc(100vw-2rem)] p-3">
                <div data-test="hidden-genres" class="flex flex-wrap gap-1.5">
                  <BookTaxonomyPill
                    v-for="(genre, index) in hiddenGenres"
                    :key="`hidden-${genre}-${index}`"
                    kind="genre"
                    :name="genre"
                    :id="genreIds.get(genre)"
                    @navigate="closeHiddenGenres"
                  />
                </div>
              </PopoverContent>
            </Popover>
          </div>
          <div
            ref="genreMeasureContainer"
            aria-hidden="true"
            class="pointer-events-none invisible absolute left-0 top-0 -z-10 flex w-full items-center gap-1.5 overflow-hidden whitespace-nowrap"
          >
            <BookTaxonomyPill
              v-for="(genre, index) in book.genres"
              :key="`measure-${genre}-${index}`"
              data-genre-pill="true"
              kind="genre"
              :name="genre"
            />
            <button
              type="button"
              tabindex="-1"
              data-genre-more-measure="true"
              class="shrink-0 whitespace-nowrap rounded-md border border-border px-2 py-0.5 text-[11px] font-medium"
            >
              +{{ book.genres.length }}
            </button>
          </div>
        </div>

        <div v-if="book.tags.length" class="flex flex-wrap gap-1.5">
          <BookTaxonomyPill v-for="tag in book.tags" :key="tag" kind="tag" :name="tag" :id="tagIds.get(tag)" />
        </div>
      </div>

      <section
        v-show="showPersonalReview"
        :id="personalReviewId"
        :aria-labelledby="`${personalReviewId}-heading`"
        class="min-w-0 rounded-lg border border-border bg-card px-3 py-2.5"
      >
        <div class="mb-1.5 flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h2
              :id="`${personalReviewId}-heading`"
              ref="personalReviewHeading"
              tabindex="-1"
              class="rounded-sm text-[11px] font-semibold tracking-wider text-muted-foreground uppercase focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {{ t('book.detail.details.personalReview.title') }}
            </h2>
            <p v-if="personalNoteUpdatedLabel && !personalNoteEditing && hasPersonalNote" class="mt-0.5 text-[11px] text-muted-foreground">
              {{ t('book.detail.details.personalReview.updated', { date: personalNoteUpdatedLabel }) }}
            </p>
          </div>
          <Tooltip v-if="!personalNoteEditing">
            <TooltipTrigger as-child>
              <button
                ref="personalReviewEditButton"
                type="button"
                class="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-input text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:size-11"
                :aria-label="t('book.detail.details.personalReview.editAria')"
                @click="handleEditPersonalReview"
              >
                <Pencil class="size-3.5" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{{ t('book.detail.details.personalReview.editAria') }}</TooltipContent>
          </Tooltip>
        </div>

        <template v-if="personalNoteEditing">
          <textarea
            ref="personalReviewEditor"
            v-model="personalNoteDraft"
            class="min-h-24 max-h-72 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-base leading-relaxed text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary sm:text-sm"
            rows="4"
            dir="auto"
            :aria-labelledby="`${personalReviewId}-heading`"
            :maxlength="PERSONAL_NOTE_MAX_LENGTH"
            :placeholder="t('book.detail.details.personalReview.placeholder')"
          />
          <div class="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p class="text-[11px] text-muted-foreground">{{ formatNumber(personalNoteCharCount) }}/{{ formatNumber(PERSONAL_NOTE_MAX_LENGTH) }}</p>
            <div class="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    class="inline-flex h-8 w-8 items-center justify-center rounded-xs border border-input text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    :aria-label="t('book.detail.details.personalReview.clearAria')"
                    :disabled="!canClearPersonalNoteDraft || personalNoteSaving"
                    @click="clearPersonalNoteDraft"
                  >
                    <Trash2 class="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{{ t('book.detail.details.personalReview.clearAria') }}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    type="button"
                    class="inline-flex h-8 w-8 items-center justify-center rounded-xs border border-input text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    :aria-label="t('book.detail.details.personalReview.cancelEditAria')"
                    :disabled="personalNoteSaving"
                    @click="handleCancelPersonalReview"
                  >
                    <X class="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{{ t('common.cancel') }}</TooltipContent>
              </Tooltip>
              <button
                type="button"
                class="inline-flex h-8 items-center gap-1.5 rounded-xs bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="!canSavePersonalNote"
                @click="savePersonalNote"
              >
                <Check class="size-3.5" />
                {{ personalNoteSaving ? t('book.detail.details.saving') : t('common.save') }}
              </button>
            </div>
          </div>
          <p v-if="personalNoteError" class="mt-2 text-xs text-destructive" role="alert">
            {{ t('book.detail.details.personalReview.saveFailed') }}
          </p>
        </template>
        <PersonalReviewText v-else-if="hasPersonalNote" v-model:expanded="personalReviewExpanded" :text="personalNotePreview" />
        <button
          v-else
          type="button"
          class="inline-flex items-center gap-1.5 rounded-md border border-dashed border-input px-3 py-2 text-sm text-foreground transition-colors hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11"
          @click="handleEditPersonalReview"
        >
          <Pencil class="size-3.5" aria-hidden="true" />
          {{ t('book.detail.details.personalReview.add') }}
        </button>
      </section>

      <section class="@container/review-summary rounded-xl border border-border bg-card px-4 py-3.5">
        <div>
          <div class="flex items-baseline gap-3">
            <p class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {{ t('book.detail.details.synopsis') }}
            </p>
            <button
              v-if="book.description"
              type="button"
              class="ml-auto shrink-0 text-[11px] font-semibold text-primary transition-colors hover:underline"
              :aria-controls="`book-${book.id}-synopsis`"
              :aria-expanded="descriptionExpanded"
              @click="toggleDescription"
            >
              {{ descriptionExpanded ? t('book.detail.details.showLess') : t('book.detail.details.showMore') }}
            </button>
          </div>
          <div
            v-if="book.description"
            :id="`book-${book.id}-synopsis`"
            data-test="synopsis-copy"
            class="description-content mt-2 text-sm leading-relaxed text-foreground"
            :class="{ 'synopsis-copy--clamped': !descriptionExpanded }"
            v-html="safeDescription"
          />
          <p v-else class="mt-2 text-sm italic text-muted-foreground">{{ t('book.detail.details.noDescription') }}</p>
        </div>
        <div
          class="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1.5 border-t border-border pt-3 @min-[24rem]/review-summary:grid-cols-[auto_minmax(0,1fr)_auto]"
        >
          <p class="col-span-full text-[10px] font-semibold tracking-wider text-muted-foreground uppercase @min-[24rem]/review-summary:col-span-1">
            {{ t('book.detail.details.yourReview') }}
          </p>
          <p dir="auto" class="min-w-0 truncate text-start text-[11px] text-muted-foreground">
            {{ hasPersonalNote ? personalNotePreview : t('book.detail.details.reviewNotWritten') }}
          </p>
          <button
            v-if="hasPersonalNote"
            type="button"
            class="min-h-7 max-w-40 rounded-md border border-input px-2.5 text-xs font-medium wrap-anywhere text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 pointer-coarse:min-h-11"
            :aria-controls="personalReviewId"
            :disabled="personalNoteEditing"
            @click="handleReadPersonalReview"
          >
            {{ t('book.detail.details.personalReview.read') }}
          </button>
          <button
            v-else
            type="button"
            class="inline-flex min-h-7 max-w-40 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs font-medium wrap-anywhere text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11"
            :aria-controls="personalReviewId"
            @click="handleEditPersonalReview"
          >
            <Pencil class="size-3 shrink-0" aria-hidden="true" />
            {{ t('book.detail.details.writeReview') }}
          </button>
        </div>
      </section>

      <BookComicChaptersCard
        v-if="comicChapterRows.length > 0"
        :book-id="book.id"
        :view-key="comicChapterViewKey(book.seriesId, book.id)"
        :chapters="comicChapterRows"
        :resume-file-id="resumeChapterFileId"
      />

      <BookReadingActivityCard :stats="activityStats" :sessions="readingSessions" :loading="readingLogLoading" />
    </div>

    <!-- Detail rail -->
    <div
      class="flex min-w-0 flex-col gap-3 @min-[46rem]/book-detail:col-start-3 @min-[46rem]/book-detail:row-start-1 @min-[46rem]/book-detail:min-h-0 @min-[46rem]/book-detail:self-start @min-[46rem]/book-detail:overflow-y-auto"
    >
      <section
        class="flex min-h-0 flex-col rounded-xl border border-border bg-card px-4 pt-3 pb-2"
        :aria-label="t('book.detail.details.detailsHeading')"
      >
        <div class="mb-1 flex items-center justify-between gap-3">
          <h3 class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {{ t('book.detail.details.detailsHeading') }}
          </h3>
          <Popover v-if="book.metadataScore !== null" v-model:open="scoreBreakdownOpen">
            <PopoverTrigger as-child>
              <MetadataScoreBadge :score="book.metadataScore" class="-me-1.5" />
            </PopoverTrigger>
            <PopoverContent class="w-72 p-4" align="end">
              <p class="mb-3 text-sm font-semibold">{{ t('book.detail.details.metadataScore') }}</p>
              <MetadataScoreBreakdown :book="book" :weights="scoreWeights" @edit-metadata="handleEditMetadataFromScore" />
            </PopoverContent>
          </Popover>
        </div>

        <dl class="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.publisher') }}</dt>
            <template v-if="book.publisher">
              <Tooltip>
                <TooltipTrigger as-child>
                  <dd class="truncate text-[13px] font-medium cursor-default">{{ book.publisher }}</dd>
                </TooltipTrigger>
                <TooltipContent>{{ book.publisher }}</TooltipContent>
              </Tooltip>
            </template>
            <dd v-else class="truncate text-[13px] font-medium">-</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.published') }}</dt>
            <dd class="truncate text-[13px] font-medium">
              {{ book.publishedDate ? formatDisplayDate(book.publishedDate) : book.publishedYear || '-' }}
            </dd>
          </div>
          <div
            v-if="showFirstPublished"
            class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0"
            data-testid="details-first-published"
          >
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.firstPublished') }}</dt>
            <dd class="truncate text-[13px] font-medium">{{ book.originalPublishedYear }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.language') }}</dt>
            <dd class="truncate text-[13px] font-medium capitalize">{{ book.language || '-' }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.pages') }}</dt>
            <dd class="truncate text-[13px] font-medium">{{ book.pageCount || '-' }}</dd>
          </div>
          <div
            v-if="book.audioMetadata?.durationSeconds != null"
            class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0"
          >
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.duration') }}</dt>
            <dd class="truncate text-[13px] font-medium">{{ formatDuration(book.audioMetadata.durationSeconds) }}</dd>
          </div>
          <div
            v-if="book.audioMetadata?.durationSeconds != null"
            class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0"
          >
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.edition') }}</dt>
            <dd class="truncate text-[13px] font-medium">
              {{ book.audioMetadata.abridged ? t('book.detail.details.abridged') : t('book.detail.details.unabridged') }}
            </dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.isbn') }}</dt>
            <dd v-if="book.isbn13 || book.isbn10" class="truncate text-right text-[13px] font-medium font-mono">
              <div v-if="book.isbn13">{{ book.isbn13 }}</div>
              <div v-if="book.isbn10" :class="book.isbn13 ? 'text-xs text-muted-foreground' : ''">{{ book.isbn10 }}</div>
            </dd>
            <dd v-else class="truncate text-[13px] font-medium">-</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.fileSize') }}</dt>
            <dd class="truncate text-[13px] font-medium">{{ formatFileSize(primaryFile?.sizeBytes) }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.library') }}</dt>
            <dd class="truncate text-[13px] font-medium">{{ book.libraryName || '-' }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.added') }}</dt>
            <template v-if="editingAddedDate">
              <dd class="mt-1">
                <div class="flex items-center gap-1.5">
                  <input
                    ref="addedDateInput"
                    v-model="draftAddedDate"
                    type="date"
                    required
                    :max="todayDateInput"
                    :aria-label="t('book.detail.details.added')"
                    :aria-invalid="addedDateError ? 'true' : undefined"
                    :aria-describedby="addedDateError ? 'added-date-error' : undefined"
                    class="w-full rounded-xs border border-input bg-background px-2 py-1 text-xs text-foreground"
                    @input="clearAddedDateError"
                  />
                  <button
                    class="h-6 rounded-xs bg-primary px-2 text-[10px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                    :disabled="!canSaveAddedDate"
                    @click="saveAddedDate"
                  >
                    {{ savingAddedDate ? t('book.detail.details.saving') : t('common.save') }}
                  </button>
                  <button
                    class="inline-flex h-6 w-6 items-center justify-center rounded-xs border border-destructive/30 text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
                    :title="t('book.detail.details.cancelDateAddedEdit')"
                    :aria-label="t('book.detail.details.cancelDateAddedEdit')"
                    :disabled="savingAddedDate"
                    @click="cancelAddedDateEdit"
                  >
                    <X class="size-3" />
                  </button>
                </div>
                <p v-if="addedDateError" id="added-date-error" role="alert" class="mt-1 text-[10px] text-destructive">{{ addedDateError }}</p>
              </dd>
            </template>
            <dd v-else class="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger as-child>
                  <span class="truncate text-[13px] font-medium cursor-default">{{ formatDate(book.addedAt) }}</span>
                </TooltipTrigger>
                <TooltipContent>{{ formatAddedDateTime(book.addedAt) }}</TooltipContent>
              </Tooltip>
              <button
                v-if="canEditMetadata"
                ref="addedDateEditButton"
                class="p-0.5 rounded-xs text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                :title="t('book.detail.details.editDateAdded')"
                :aria-label="t('book.detail.details.editDateAdded')"
                :disabled="isEditingAnyDate || savingAddedDate || savingReadingDates"
                @click="startEditingAddedDate"
              >
                <Pencil class="size-3" />
              </button>
            </dd>
          </div>
          <HardcoverBookSyncGridItem :book-id="book.id" />
          <StorygraphBookSyncGridItem :book-id="book.id" />
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.dateStarted') }}</dt>
            <template v-if="isEditingReadingDate('startedAt')">
              <dd class="mt-1">
                <div class="flex items-center gap-1.5">
                  <input
                    v-model="draftReadingDates.startedAt"
                    type="date"
                    :max="todayDateInput"
                    class="w-full rounded-xs border border-input bg-background px-2 py-1 text-xs text-foreground"
                  />
                  <button
                    class="h-6 rounded-xs bg-primary px-2 text-[10px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                    :disabled="!hasReadingDateFieldChanges('startedAt') || savingReadingDates"
                    @click="saveReadingDateField('startedAt')"
                  >
                    {{ savingReadingDates ? t('book.detail.details.saving') : t('common.save') }}
                  </button>
                  <button
                    class="inline-flex h-6 w-6 items-center justify-center rounded-xs border border-destructive/30 text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
                    :title="t('book.detail.details.cancelDateStartedEdit')"
                    :aria-label="t('book.detail.details.cancelDateStartedEdit')"
                    :disabled="savingReadingDates"
                    @click="cancelReadingDateEdit('startedAt')"
                  >
                    <X class="size-3" />
                  </button>
                </div>
                <p v-if="readingDatesError" class="mt-1 text-[10px] text-rose-500">{{ readingDatesError }}</p>
              </dd>
            </template>
            <dd v-else class="flex items-center gap-1.5">
              <span class="text-[13px] font-medium">{{ formatDisplayDate(savedReadingDates.startedAt) }}</span>
              <button
                class="p-0.5 rounded-xs text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                :title="t('book.detail.details.editDateStarted')"
                :disabled="isEditingAnyDate || savingReadingDates"
                @click="startEditingReadingDate('startedAt')"
              >
                <Pencil class="size-3" />
              </button>
            </dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border py-[6px] last:border-b-0">
            <dt class="shrink-0 text-[11px] font-medium text-muted-foreground">{{ t('book.detail.details.dateFinished') }}</dt>
            <template v-if="isEditingReadingDate('finishedAt')">
              <dd class="mt-1">
                <div class="flex items-center gap-1.5">
                  <input
                    v-model="draftReadingDates.finishedAt"
                    type="date"
                    :max="todayDateInput"
                    class="w-full rounded-xs border border-input bg-background px-2 py-1 text-xs text-foreground"
                  />
                  <button
                    class="h-6 rounded-xs bg-primary px-2 text-[10px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                    :disabled="!hasReadingDateFieldChanges('finishedAt') || savingReadingDates"
                    @click="saveReadingDateField('finishedAt')"
                  >
                    {{ savingReadingDates ? t('book.detail.details.saving') : t('common.save') }}
                  </button>
                  <button
                    class="inline-flex h-6 w-6 items-center justify-center rounded-xs border border-destructive/30 text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
                    :title="t('book.detail.details.cancelDateFinishedEdit')"
                    :aria-label="t('book.detail.details.cancelDateFinishedEdit')"
                    :disabled="savingReadingDates"
                    @click="cancelReadingDateEdit('finishedAt')"
                  >
                    <X class="size-3" />
                  </button>
                </div>
                <p v-if="readingDatesError" class="mt-1 text-[10px] text-rose-500">{{ readingDatesError }}</p>
              </dd>
            </template>
            <dd v-else class="flex items-center gap-1.5">
              <span class="text-[13px] font-medium">{{ formatDisplayDate(savedReadingDates.finishedAt) }}</span>
              <button
                class="p-0.5 rounded-xs text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                :title="t('book.detail.details.editDateFinished')"
                :disabled="isEditingAnyDate || savingReadingDates"
                @click="startEditingReadingDate('finishedAt')"
              >
                <Pencil class="size-3" />
              </button>
            </dd>
          </div>
        </dl>
      </section>

      <BookEditionsCard :book="book" :progress="editionProgress" :resetting-file-ids="resettingFileIds" @reset-progress="handleEditionReset">
        <template #missing>
          <BookMissingFormatRequest :book="book" />
        </template>
      </BookEditionsCard>

      <StoryGuideCard v-if="storyGuideBesideCover === false" :book-id="book.id" :book-title="book.title" />

      <div v-if="filledCustomMetadata.length > 0" class="mt-6 pt-5 border-t border-border">
        <p class="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground mb-3">{{ t('book.detail.details.customMetadata') }}</p>
        <dl class="grid gap-3 sm:grid-cols-2">
          <div v-for="field in filledCustomMetadata" :key="field.fieldId" class="min-w-0">
            <dt class="text-[10px] uppercase tracking-wider font-medium text-muted-foreground">{{ field.label }}</dt>
            <dd class="mt-1 text-sm text-foreground break-words">
              <a
                v-if="field.type === 'url' && typeof field.value === 'string'"
                :href="field.value"
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary hover:underline"
              >
                {{ field.value }}
              </a>
              <span v-else>{{ formatCustomMetadataValue(field) }}</span>
            </dd>
          </div>
        </dl>
      </div>
    </div>

    <!-- Discovery shelf -->
    <div data-test="discovery-shelf" class="min-w-0 @min-[46rem]/book-detail:col-span-3 @min-[46rem]/book-detail:row-start-2">
      <DiscoverRow
        ref="discoverRow"
        class="h-full"
        :book-id="book.id"
        :series-name="book.seriesName"
        :author-count="book.authors.length"
        size="lg"
        flush
        :editions="editions"
        :can-add-edition="canLinkBook"
        :can-make-main-edition="canChangeMainEdition"
        :removable-edition-ids="removableEditionIds"
        :editions-pending="linkActions.pending.value"
        @add-edition="handleLinkFromMenu"
        @make-main-edition="handleMakeMainEdition"
        @remove-edition="handleRemoveEdition"
      />
    </div>
  </div>

  <AddToCollectionSheet
    :open="addToCollectionOpen"
    :selection-payload="{ bookIds: [book.id] }"
    :selected-count="1"
    @update:open="addToCollectionOpen = $event"
    @done="void loadSupplemental()"
  />

  <SendBookDialog
    v-model:open="showSendDialog"
    :selection-payload="{ bookIds: [book.id] }"
    :selected-count="1"
    :book-title="book.title ?? undefined"
    :book-authors="authorLinks.map((a) => a.name).join(', ') || undefined"
    :book-files="book.files"
  />

  <DeleteBookDialog
    :open="deleteBookId !== null"
    :deleting="deletingBook"
    :linked="isLinked"
    :editions="deleteEditions"
    @confirm="confirmDelete"
    @cancel="cancelDelete"
  />

  <MoveToLibrarySheet
    :open="moveToLibraryOpen"
    :selection-payload="{ bookIds: [book.id] }"
    :selected-count="1"
    :current-library-id="book.libraryId"
    @update:open="handleMoveOpenChange"
    @moved="handleBookMoved"
  />

  <LinkBooksSheet
    v-if="linkRequested"
    :open="linkOpen"
    :book-ids="linkBookIds"
    :seed-books="linkSeedBooks"
    :exclude-ids="linkExcludedIds"
    :picker="linkSeedIds === null"
    @update:open="handleLinkOpenChange"
    @linked="handleBooksLinked"
  />

  <MergeBooksSheet
    v-if="mergeRequested"
    :open="mergeOpen"
    :book-ids="mergeBookIds"
    :keeper-id="book.id"
    :picker-library-id="book.libraryId"
    @update:open="handleMergeOpenChange"
    @merged="handleBooksMerged"
    @link-instead="handleMergeLinkInstead"
  />

  <ResetReadingStateDialog
    :open="resetReadingStateDialogOpen"
    :resetting="resettingReadingState"
    :error="resetReadingStateError"
    @close="closeResetReadingStateDialog"
    @confirm="handleResetReadingState"
  />

  <BookCoverLightbox :open="coverLightboxOpen" :book="book" :medium="coverLightboxMedium" @update:open="handleCoverLightboxOpenChange" />
</template>

<style scoped>
.synopsis-copy--clamped {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
}

@media (min-height: 56rem) {
  .synopsis-copy--clamped {
    -webkit-line-clamp: 6;
  }
}

@media (min-height: 80rem) {
  .synopsis-copy--clamped {
    -webkit-line-clamp: 10;
  }
}
</style>
