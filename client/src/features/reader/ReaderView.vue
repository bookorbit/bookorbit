<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useLocalStorage } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { useFoliate, type RelocateDetail } from './epub/composables/useFoliate'
import { getSelectionAnchor, type SelectionDetail } from './epub/composables/useFoliateSelection'
import { useReaderProgress } from './shared/composables/useReaderProgress'
import { useReadingSession } from './shared/composables/useReadingSession'
import { useReaderPageTitle } from './shared/composables/useReaderPageTitle'
import { useReaderState } from './epub/composables/useReaderState'
import { useReaderSettings } from './shared/composables/useReaderSettings'
import { useCustomFonts } from './epub/composables/useCustomFonts'
import { useVisibility } from './shared/composables/useVisibility'
import { useWakeLock } from './shared/composables/useWakeLock'
import { useFullscreen } from './shared/composables/useFullscreen'
import { useBookmarks } from './epub/composables/useBookmarks'
import { useAnnotations } from './epub/composables/useAnnotations'
import { useReaderAnnotationActions } from './epub/composables/useReaderAnnotationActions'
import { useNewerPosition } from './epub/composables/useNewerPosition'
import { useReaderMarksRefresh } from './epub/composables/useReaderMarksRefresh'
import { useToc } from './epub/composables/useToc'
import { useSearch, type FoliateView } from './epub/composables/useSearch'
import { useReaderSelection } from './epub/composables/useReaderSelection'
import { useReaderSidebarPin } from './epub/composables/useReaderSidebarPin'
import { useReaderKeyboardShortcuts } from './epub/composables/useReaderKeyboardShortcuts'
import { useTtsMiniPlayerUi } from '@/features/tts/composables/useTtsMiniPlayerUi'
import { useFollowAlong } from './follow-along/composables/useFollowAlong'
import FollowAlongReturn from './follow-along/components/FollowAlongReturn.vue'
import { useEmbeddedNarration } from './listen/useEmbeddedNarration'
import { useListenBook } from './listen/useListenBook'
import { useListenSource } from './listen/useListenSource'
import { useSynthesizedSpeech } from './listen/useSynthesizedSpeech'
import TtsResumePrompt from '@/features/tts/components/TtsResumePrompt.vue'
import ReaderHeader from './epub/components/ReaderHeader.vue'
import ReaderFooter from './epub/components/ReaderFooter.vue'
import ReaderSidebar from './epub/components/ReaderSidebar.vue'
import ReaderSettingsPanel from './epub/components/ReaderSettingsPanel.vue'
import NewerPositionDialog from './epub/components/NewerPositionDialog.vue'
import SelectionPopup from './epub/components/SelectionPopup.vue'
import ReaderSearchPanel from './epub/components/ReaderSearchPanel.vue'
import NoteDialog from './shared/components/NoteDialog.vue'
import DictionaryPopover from './epub/components/DictionaryPopover.vue'
import TranslationPopover from './epub/components/TranslationPopover.vue'
import TranslationSheet from './epub/components/TranslationSheet.vue'
import KeyboardShortcutsModal from './epub/components/KeyboardShortcutsModal.vue'
import PdfLoading from './pdf-v4/components/PdfLoading.vue'
import CbzReaderView from './cbz/CbzReaderView.vue'
import AudiobookPlayerView from '@/features/audio-player/components/AudiobookPlayerView.vue'
import type { ReaderState } from './epub/composables/useReaderState'
import type { FoliateLocationContext, FoliateRenderer } from './epub/composables/useFoliate'
import type { EpubReaderSettings } from '@bookorbit/types'
import { findMatchingCfiRange } from './epub/utils'
import { getFormatGroup } from '@bookorbit/types'
import { resolveReaderResumeTarget } from '@/lib/reading-checkpoint'
import { useAuth } from '@/features/auth/composables/useAuth'

const PdfV4ReaderView = defineAsyncComponent({
  loader: () => import('./pdf-v4/PdfV4ReaderView.vue'),
  loadingComponent: PdfLoading,
  delay: 0,
})

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const bookId = Number(route.params.bookId)
const fileId = Number(route.params.fileId)
const fileFormat = (route.query.format as string) || 'epub'
const bookMeta = useReaderPageTitle(bookId)
const normalizedFileFormat = fileFormat.toLowerCase()
const isAudioFormat = getFormatGroup(fileFormat) === 'audio'
const isPdfFormat = fileFormat === 'pdf'
const isDjvuFormat = normalizedFileFormat === 'djvu'
const isComicFormat = fileFormat === 'cbz' || fileFormat === 'cbr' || fileFormat === 'cb7' || isDjvuFormat
// PDF, comic and audiobook files open in their own readers, which own their lifecycle and their keys.
const isSpecializedReader = isAudioFormat || isPdfFormat || isComicFormat
const pageImageSource = isDjvuFormat ? 'djvu' : 'cbz'
const isPeekMode = computed(() => {
  const mode = route.query.mode
  return (Array.isArray(mode) ? mode[0] : mode) === 'peek'
})
const trackingEnabled = computed(() => !isPeekMode.value)
const isTtsAvailable = normalizedFileFormat === 'epub'

const containerRef = ref<HTMLElement | null>(null)
const showSidebar = ref(false)
const showSettings = ref(false)
const showSearch = ref(false)
const showTapZones = ref(false)
const searchInitialQuery = ref('')
const sectionFractions = ref<number[]>([])
const sidebarLocationMetaByCfi = ref<Record<string, { chapterTitle: string | null; percentage: number | null }>>({})
let sidebarLocationResolveSeq = 0

const bookSettings = useReaderSettings(fileId, fileFormat)
// False when overrideBookFormatting is off and the book has no per-book delta.
// Prevents injecting any CSS so the book renders with its own embedded styles.
const shouldApplyStyles = ref(true)

const readerState = useReaderState()
const {
  state,
  activeMode,
  isDark,
  applyToRenderer,
  setFontSize,
  setLineHeight,
  setParagraphSpacing,
  setLetterSpacing,
  setWordSpacing,
  setTextIndent,
  setFontFamily,
  setFontWeight,
  setFontStyle,
  setMaxColumnCount,
  setGap,
  setMaxInlineSize,
  setMaxBlockSize,
  setJustify,
  setHyphenate,
  setIsDark,
  setThemeName,
  setFlow,
  setFixedLayoutSpread,
  setFontFaceCSS,
} = readerState

const customFonts = useCustomFonts()

const { onActivity, endSession, elapsedMinutes } = useReadingSession(
  fileId,
  () => ({
    percentage: progress.percentage.value,
    cfi: progress.cfi.value,
    pageNumber: progress.pageNumber.value,
  }),
  { trackingEnabled },
)

const progress = useReaderProgress(bookId, fileId, elapsedMinutes, 0, {
  trackingEnabled,
  narrationSeconds: (fragment, section) => narration.secondsAt(fragment, section),
  onNarrationMovedBack: (position) => newerPosition.askOverNarration(position),
})
const { cfi, chapterTitle, sectionIndex, totalSections, fraction, locationTotal, footerMode, cycleFooterMode, updateHeadsFeet } = progress

const { user } = useAuth()
const toolbarPinnedByDefault = useLocalStorage(
  computed(() => `reader:epub:toolbar-pinned-by-default:${user.value?.id}`),
  false,
  { writeDefaults: false },
)
const visibility = useVisibility(!isSpecializedReader && toolbarPinnedByDefault.value)
const { headerVisible, footerVisible, isPinned, handleMiddleTap, togglePinned, hideOverlays, setVisibilityLock } = visibility
const showReaderHeader = computed(() => headerVisible.value && !showTapZones.value)

function setToolbarPinnedByDefault(pinned: boolean) {
  toolbarPinnedByDefault.value = pinned
}
const { toggleFullscreen } = useFullscreen()

useWakeLock()

const bookmarks = useBookmarks()
const annotations = useAnnotations()

const toc = useToc()
const { chapters, expandedHrefs, activeHref, setChapters, toggleExpand } = toc

const search = useSearch()
const { results: searchResults, isSearching, search: doSearch, clear: clearSearch } = search

const selection = useReaderSelection()
const { canPinSidebar, isSidebarPinned, toggleSidebarPinned, shouldCloseAfterNavigation } = useReaderSidebarPin(fileId)

function toggleSidebar() {
  showSidebar.value = !showSidebar.value
}

function closeSidebar() {
  showSidebar.value = false
}

function goBack() {
  router.back()
}

function toggleSearch() {
  showSearch.value = !showSearch.value
}

function toggleTapZones() {
  showTapZones.value = !showTapZones.value
}

async function toggleBookmark() {
  const wasBookmarked = bookmarks.isCurrentCfiBookmarked.value
  const saved = await bookmarks.toggle(bookId, cfi.value ?? '', chapterTitle.value, fileId)
  if (!saved) toast.error(t(wasBookmarked ? 'reader.toast.bookmarkDeleteFailed' : 'reader.toast.bookmarkSaveFailed'))
}

function handleToggleBookmark() {
  void toggleBookmark()
}

function closeAnyPanel() {
  if (showTapZones.value) {
    showTapZones.value = false
  } else if (showSearch.value) {
    closeSearch()
  } else if (showSidebar.value) {
    closeSidebar()
  } else if (showSettings.value) {
    showSettings.value = false
  } else {
    handleMiddleTap()
  }
}

const { showHelpModal } = useReaderKeyboardShortcuts(
  {
    toggleSidebar,
    toggleSearch,
    toggleBookmark: handleToggleBookmark,
    toggleFullscreen,
    cycleFooterMode,
    closePanel: closeAnyPanel,
    goToStart: () => navigateToFraction(0),
    goToEnd: () => navigateToFraction(1),
  },
  { enabled: !isSpecializedReader },
)

function toggleHelpModal() {
  showHelpModal.value = !showHelpModal.value
}

async function startTrackedReading() {
  const query = { ...route.query }
  delete query.mode
  await router.replace({ name: 'reader', params: route.params, query })
  await nextTick()
  await progress.save()
  onActivity()
}

const chapterStartFraction = computed(() => {
  const fracs = sectionFractions.value
  const idx = sectionIndex.value
  return fracs[idx] ?? 0
})

const chapterEndFraction = computed(() => {
  const fracs = sectionFractions.value
  const idx = sectionIndex.value
  return fracs[idx + 1] ?? 1
})

const showDictionary = ref(false)
const dictionaryWord = ref('')
const dictionaryPosition = ref({ x: 0, y: 0, showBelow: false })

const showTranslation = ref(false)
const translationText = ref('')
const translationPosition = ref({ x: 0, y: 0, showBelow: false })
const isMobile = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0)

function getLookupPosition() {
  const { x, top, bottom } = selection.getAnchor.value?.() ?? getSelectionAnchor()
  const showBelow = top < 120
  return { x: Math.max(100, Math.min(x, window.innerWidth - 150)), y: showBelow ? bottom + 10 : top - 50, showBelow }
}

function handleDefine() {
  dictionaryWord.value = selection.text.value
  dictionaryPosition.value = getLookupPosition()
  selection.dismiss()
  showDictionary.value = true
}

function handleTranslate() {
  translationText.value = selection.text.value
  translationPosition.value = getLookupPosition()
  selection.dismiss()
  showTranslation.value = true
}

const initialNavigationPending = ref(true)

const { setReaderFooterVisible } = useTtsMiniPlayerUi()
const isNavigationLocked = computed(() => initialNavigationPending.value || listen.pageLock.value !== null)
const isOverlayFooterVisible = computed(() => footerVisible.value && !showTapZones.value)
const lastNavigationBlockedToastAt = ref(0)

function clearPageForListening() {
  showSettings.value = false
  showTapZones.value = false
  hideOverlays(true)
}

function handleReadFromHere() {
  const range = selection.selectionRange.value
  selection.dismiss()
  void listen.playFrom(range)
}

function onChapterLoadHandler(doc: Document, viewEl: HTMLElement) {
  speech.onChapterLoad(doc, viewEl)
  narration.onChapterLoad(doc)
}

function onRelocateHandler(detail: RelocateDetail) {
  progress.onRelocate(detail, listen.relocationSource())
  followAlong.onRelocate(detail)
  if (!followAlong.isSpeaking.value) onActivity()
  bookmarks.setCfi(detail?.cfi ?? null)
  toc.setActiveHref(detail?.tocItem?.href ?? '')
  const renderer = getRenderer()
  if (renderer) {
    updateHeadsFeet(renderer, activeMode.value)
  }
}

function onApplyStylesHandler(renderer: FoliateRenderer) {
  if (shouldApplyStyles.value) {
    applyToRenderer(renderer, isFixedLayout.value ? { flow: 'paginated' } : undefined)
  }
}

function handleReaderReturn() {
  if (document.visibilityState === 'visible') void refreshMarks()
}

onMounted(() => {
  document.addEventListener('visibilitychange', handleReaderReturn)
  window.addEventListener('focus', handleReaderReturn)
})

function onMiddleTapHandler() {
  handleMiddleTap()
}

function canRunManualNavigation(): boolean {
  if (initialNavigationPending.value) return false

  const lockMessage = listen.pageLock.value
  if (lockMessage === null) {
    listen.pageTurnedByHand()
    return true
  }

  const now = Date.now()
  if (now - lastNavigationBlockedToastAt.value >= 1200) {
    lastNavigationBlockedToastAt.value = now
    toast.info(lockMessage)
  }

  return false
}

function handleBlockedPageInteraction() {
  canRunManualNavigation()
}

const {
  loading,
  error,
  open,
  goTo,
  isShowing,
  goToFraction,
  goToSection,
  getSectionFractions,
  getChapters,
  getLocationContext,
  getRenderer,
  addAnnotation,
  addAnnotations,
  deleteAnnotation,
  redrawAnnotation,
  setTextSelectedHandler,
  setSelectionInteractionStartHandler,
  setAnnotationClickHandler,
  setKeyInterceptor,
  view: foliateView,
  bookLanguage,
  isFixedLayout,
  hasMediaOverlay,
  getMediaOverlay,
  getMediaActiveClass,
} = useFoliate(() => containerRef.value, onRelocateHandler, onApplyStylesHandler, onMiddleTapHandler, onChapterLoadHandler, canRunManualNavigation)

const { describe: describeBook } = useListenBook({ bookId, fileId, meta: bookMeta, chapterTitle, totalSections })
const speech = useSynthesizedSpeech({
  bookId,
  fileId,
  isEpub: isTtsAvailable,
  sectionIndex,
  goToSection,
  describeBook,
  clearPage: clearPageForListening,
})
const narration = useEmbeddedNarration({
  bookId,
  fileId,
  isEpub: isTtsAvailable,
  hasMediaOverlay,
  getMediaOverlay,
  getMediaActiveClass,
  getVisibleRange: speech.getVisibleRange,
  progress,
  describeBook,
  clearPage: clearPageForListening,
})
const followAlong = useFollowAlong({
  bookId,
  fileId,
  isWanted: computed(() => isTtsAvailable && narration.isAbsent.value),
  isOpen: computed(() => !initialNavigationPending.value),
  trackingEnabled,
  getView: () => foliateView.value,
  progress,
  clearPage: clearPageForListening,
  // The player counts the time as listening from here on.
  onVoiceStarts: () => endSession(),
})
setKeyInterceptor(followAlong.handleKey)
const listen = useListenSource([narration.source, followAlong.source, speech.source])

const newerPosition = useNewerPosition({
  progress,
  canAsk: () => !initialNavigationPending.value && !listen.holdsPlace.value,
  isShowing,
  goTo,
  goToFraction,
  narration,
  onLeave: leaveNarrationForNewerPosition,
  onAdopted: narration.rememberSavedPlace,
  onKept: followAlong.keepPlace,
})

// A paused narration resumes from its own sentence, so it gives way to the one adopted.
function leaveNarrationForNewerPosition() {
  narration.pageTurnedByHand()
  if (narration.isActive.value) narration.stop()
}

const {
  isSaving: isSavingAnnotation,
  handleHighlight,
  handleOpenNoteDialog,
  handleSaveNote,
  handleDeleteAnnotation: deleteReaderAnnotation,
} = useReaderAnnotationActions({
  bookId,
  fileId,
  chapterTitle,
  annotations,
  selection,
  addAnnotation,
  redrawAnnotation,
  deleteAnnotation,
})

const marksDrawn = ref(false)
const { refreshMarks } = useReaderMarksRefresh({
  bookId,
  fileId,
  annotations,
  bookmarks,
  canRefresh: () => marksDrawn.value && !isSavingAnnotation.value && !initialNavigationPending.value,
  addAnnotation,
  redrawAnnotation,
  deleteAnnotation,
})

function handleTextSelected(detail: SelectionDetail) {
  const match = findMatchingCfiRange(annotations.annotations.value, detail.cfi)
  selection.show(detail, match?.id ?? null)
}

function handleAnnotationClick(cfi: string, getAnchor: SelectionDetail['getAnchor']) {
  const ann = annotations.annotations.value.find((a) => a.cfi === cfi)
  if (!ann) return
  selection.show({ text: ann.text, cfi, range: null, getAnchor }, ann.id)
}

setTextSelectedHandler(handleTextSelected)
setSelectionInteractionStartHandler(selection.dismiss)
setAnnotationClickHandler(handleAnnotationClick)

onMounted(async () => {
  if (isSpecializedReader) return

  speech.loadPreferences()
  void followAlong.prepare()

  await customFonts.fetchAllFonts()
  await refreshFontFaces()

  await progress.load()

  await bookSettings.load()
  const effective = bookSettings.effective.value as EpubReaderSettings
  if (effective.footerDisplayMode !== undefined) {
    footerMode.value = effective.footerDisplayMode
  }
  if (effective.overrideBookFormatting) {
    shouldApplyStyles.value = true
    seedState(effective)
  } else if (bookSettings.isCustomized.value) {
    shouldApplyStyles.value = true
    seedState(bookSettings.bookDelta.value as Partial<ReaderState>)
  } else {
    shouldApplyStyles.value = false
  }

  const deepLinkCfi = typeof route.query.cfi === 'string' ? route.query.cfi : null
  const hadProgress = progress.percentage.value > 0
  const resumeTarget = resolveReaderResumeTarget(deepLinkCfi ? undefined : route.query.checkpoint, progress.cfi.value, progress.percentage.value)
  const savedNarration = await narration.resolveSavedPlace()
  await open(bookId, fileId, fileFormat, {
    cfi: resumeTarget.cfi,
    fallbackFraction: resumeTarget.fraction,
    fixedLayoutSpread: state.value.fixedLayoutSpread,
    mediaOverlayFragment: savedNarration?.fragment,
    mediaOverlaySectionIndex: savedNarration?.section,
  })
  setChapters(getChapters())
  sectionFractions.value = getSectionFractions()
  await bookmarks.load(bookId, fileId)
  await annotations.load(bookId, fileId)
  if (bookmarks.loadError.value || annotations.loadError.value) toast.error(t('reader.toast.marksLoadFailed'))
  const drawableAnnotations = annotations.annotations.value.filter((a): a is typeof a & { cfi: string } => a.cfi != null)
  if (drawableAnnotations.length > 0) {
    addAnnotations(
      drawableAnnotations.map((a) => ({
        cfi: a.cfi,
        color: a.color,
        style: a.style,
      })),
    )
  }
  marksDrawn.value = true
  void hydrateSidebarLocationMeta()

  if (deepLinkCfi) {
    try {
      await goTo(deepLinkCfi)
    } catch {
      toast.error(t('reader.toast.linkedHighlightError'))
    }
  }

  initialNavigationPending.value = error.value !== null

  const resumedPercentage = resumeTarget.checkpointPercentage ?? (hadProgress ? progress.percentage.value : null)
  if (resumedPercentage !== null) {
    const pct = Math.round(resumedPercentage)
    const label = chapterTitle.value || t('reader.chapterNumber', { number: sectionIndex.value + 1 })
    toast.info(t('reader.toast.resumed', { pct, label }), { duration: 2500 })
  }

  // A voice of its own leaves the mark of a synthesized one without a use.
  await followAlong.prepare()
  if (!followAlong.isAvailable.value) await speech.showSavedPosition()
})

const epubSetters: Record<string, (v: unknown) => void> = {
  fontSize: (v) => setFontSize(v as number),
  lineHeight: (v) => setLineHeight(v as number),
  paragraphSpacing: (v) => setParagraphSpacing(v as number),
  letterSpacing: (v) => setLetterSpacing(v as number | null),
  wordSpacing: (v) => setWordSpacing(v as number | null),
  textIndent: (v) => setTextIndent(v as number | null),
  fontFamily: (v) => setFontFamily(v as string | null),
  fontWeight: (v) => setFontWeight(v as number),
  fontStyle: (v) => setFontStyle(v as EpubReaderSettings['fontStyle']),
  maxColumnCount: (v) => setMaxColumnCount(v as number),
  gap: (v) => setGap(v as number),
  maxInlineSize: (v) => setMaxInlineSize(v as number),
  maxBlockSize: (v) => setMaxBlockSize(v as number),
  justify: (v) => setJustify(v as boolean),
  hyphenate: (v) => setHyphenate(v as boolean),
  isDark: (v) => setIsDark(v as boolean),
  themeName: (v) => setThemeName(v as string),
  flow: (v) => setFlow(v as 'paginated' | 'scrolled'),
  fixedLayoutSpread: (v) => setFixedLayoutSpread(v as EpubReaderSettings['fixedLayoutSpread']),
}

// Applies settings to reactive refs (and renderer if open) without touching the delta.
// Used for initial seeding on mount.
function seedState(partial: Partial<ReaderState>) {
  for (const [key, value] of Object.entries(partial)) {
    epubSetters[key]?.(value)
  }
  const renderer = getRenderer()
  if (renderer) applyToRenderer(renderer, isFixedLayout.value ? { flow: 'paginated' } : undefined)
}

async function reopenEpubAtCurrentLocation() {
  const fallbackFraction = fraction.value > 0 ? fraction.value : progress.percentage.value > 0 ? progress.percentage.value / 100 : undefined
  await open(bookId, fileId, fileFormat, null, fallbackFraction, {
    fixedLayoutSpread: state.value.fixedLayoutSpread,
  })
  setChapters(getChapters())
  sectionFractions.value = getSectionFractions()
}

// Applies a user-initiated change: updates reactive refs AND saves the changed field to delta.
// Also enables style injection from this point forward (user has opted in by changing something).
async function applyUpdate(partial: Partial<ReaderState>) {
  const shouldReopenForSpread = partial.fixedLayoutSpread !== undefined && partial.fixedLayoutSpread !== state.value.fixedLayoutSpread
  shouldApplyStyles.value = true
  seedState(partial)
  bookSettings.updateBookSettings(partial)
  if (shouldReopenForSpread) {
    await reopenEpubAtCurrentLocation()
  }
}

// Drops this book's overrides and falls back to the reader defaults. The renderer keeps
// injecting styles so the change is visible immediately rather than only after a reopen.
async function resetSettings() {
  const previousSpread = state.value.fixedLayoutSpread
  bookSettings.resetBookSettings()
  shouldApplyStyles.value = true
  seedState(bookSettings.effective.value as EpubReaderSettings)
  if (state.value.fixedLayoutSpread !== previousSpread) {
    await reopenEpubAtCurrentLocation()
  }
}

watch(
  () => footerMode.value,
  (mode) => {
    bookSettings.updateBookSettings({ footerDisplayMode: mode })
    const renderer = getRenderer()
    if (renderer) {
      updateHeadsFeet(renderer, activeMode.value)
    }
  },
)

function setSettingsOpen(open: boolean) {
  showSettings.value = open
}

watch(showSettings, (open) => {
  setVisibilityLock(open)
})

watch(
  () => isNavigationLocked.value,
  (locked) => {
    if (!locked) return
    selection.dismiss()
    showDictionary.value = false
    showTranslation.value = false
  },
)

watch(
  () => isOverlayFooterVisible.value,
  (visible) => {
    setReaderFooterVisible(visible)
  },
  { immediate: true },
)

// Only the selected family is held in memory, so the blob URLs backing the injected
// CSS have to be refreshed whenever either the selection or the font list changes.
async function refreshFontFaces() {
  await customFonts.ensureCssFamilyLoaded(state.value.fontFamily)
  setFontFaceCSS(customFonts.generateFontFaceCSS())
  const renderer = getRenderer()
  if (renderer && shouldApplyStyles.value) applyToRenderer(renderer, isFixedLayout.value ? { flow: 'paginated' } : undefined)
}

watch(() => [customFonts.fonts.value, customFonts.serverFonts.value], refreshFontFaces)

watch(() => state.value.fontFamily, refreshFontFaces)

function handleDeleteAnnotation(id: number) {
  void deleteReaderAnnotation(id)
  selection.dismiss()
}

function handleSidebarDeleteAnnotation(id: number) {
  void deleteReaderAnnotation(id)
}

async function handleSidebarDeleteBookmark(id: number) {
  if (!(await bookmarks.remove(bookId, id))) toast.error(t('reader.toast.bookmarkDeleteFailed'))
}

async function handleSidebarEditBookmark(id: number, title: string, note: string | null) {
  if (!(await bookmarks.update(bookId, id, { title, note }))) toast.error(t('reader.toast.bookmarkUpdateFailed'))
}

function getSidebarCfiTargets(): string[] {
  const targets = new Set<string>()
  for (const bm of bookmarks.bookmarks.value) {
    if (bm.cfi) targets.add(bm.cfi)
  }
  for (const ann of annotations.annotations.value) {
    if (ann.cfi) targets.add(ann.cfi)
  }
  return Array.from(targets)
}

function pruneSidebarLocationMeta(targets: string[]) {
  const targetSet = new Set(targets)
  const next: Record<string, { chapterTitle: string | null; percentage: number | null }> = {}
  for (const [cfiKey, meta] of Object.entries(sidebarLocationMetaByCfi.value)) {
    if (targetSet.has(cfiKey)) {
      next[cfiKey] = meta
    }
  }
  if (Object.keys(next).length === Object.keys(sidebarLocationMetaByCfi.value).length) return
  sidebarLocationMetaByCfi.value = next
}

function toSidebarLocationMeta(context: FoliateLocationContext): {
  chapterTitle: string | null
  percentage: number | null
} {
  const percentage =
    typeof context.fraction === 'number' && Number.isFinite(context.fraction) ? Math.max(0, Math.min(100, Math.round(context.fraction * 100))) : null
  return { chapterTitle: context.chapterTitle, percentage }
}

async function hydrateSidebarLocationMeta() {
  const targets = getSidebarCfiTargets()
  pruneSidebarLocationMeta(targets)
  if (targets.length === 0) return

  const unresolved = targets.filter((target) => !sidebarLocationMetaByCfi.value[target])
  if (unresolved.length === 0) return

  const requestSeq = ++sidebarLocationResolveSeq
  const entries = await Promise.all(
    unresolved.map(async (target) => {
      try {
        const context = await getLocationContext(target)
        return [target, toSidebarLocationMeta(context)] as const
      } catch {
        return [target, { chapterTitle: null, percentage: null }] as const
      }
    }),
  )

  if (requestSeq !== sidebarLocationResolveSeq) return
  sidebarLocationMetaByCfi.value = {
    ...sidebarLocationMetaByCfi.value,
    ...Object.fromEntries(entries),
  }
}

function onSearchQuery(q: string) {
  if (!foliateView.value) return
  doSearch(foliateView.value as FoliateView, q)
}

async function openSearchWithText(text: string) {
  selection.dismiss()
  searchInitialQuery.value = text
  showSearch.value = true
  await nextTick()
  onSearchQuery(text)
}

function onSearchClear() {
  clearSearch(foliateView.value as FoliateView | null)
}

function navigateToTarget(target: string | number) {
  if (!canRunManualNavigation()) return undefined
  return goTo(target)
}

function navigateToFraction(targetFraction: number) {
  if (!canRunManualNavigation()) return undefined
  return goToFraction(targetFraction)
}

function navigateToSection(targetSection: number) {
  if (!canRunManualNavigation()) return undefined
  return goToSection(targetSection)
}

function navigatePreviousSection() {
  navigateToSection(sectionIndex.value - 1)
}

function navigateNextSection() {
  navigateToSection(sectionIndex.value + 1)
}

function navigateSearch(cfiTarget: string) {
  navigateToTarget(cfiTarget)
}

function closeSidebarAfterNavigation() {
  if (shouldCloseAfterNavigation()) {
    closeSidebar()
  }
}

async function navigateFromSidebar(cfiTarget: string) {
  const goToPromise = navigateToTarget(cfiTarget)
  if (!goToPromise) return
  const navigated = await Promise.resolve(goToPromise)
    .then(() => true)
    .catch(() => false)
  if (!navigated) return
  closeSidebarAfterNavigation()
}

function navigateAnnotationChapterFromSidebar(chapterIndex: number) {
  const goToPromise = navigateToSection(chapterIndex)
  if (!goToPromise) return
  void Promise.resolve(goToPromise)
    .then(() => {
      closeSidebarAfterNavigation()
    })
    .catch(() => undefined)
}

function navigateChapterFromSidebar(href: string) {
  void navigateFromSidebar(href)
}

function closeSearch() {
  onSearchClear()
  searchInitialQuery.value = ''
  showSearch.value = false
}

watch(showSidebar, (open) => {
  if (open) {
    void hydrateSidebarLocationMeta()
  }
})

watch(isSidebarPinned, (pinned, wasPinned) => {
  if (wasPinned && !pinned && !canPinSidebar.value) closeSidebar()
})

watch(
  () => [bookmarks.bookmarks.value.map((bm) => bm.cfi).join('|'), annotations.annotations.value.map((ann) => ann.cfi).join('|')],
  () => {
    if (showSidebar.value) {
      void hydrateSidebarLocationMeta()
    }
  },
)

onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleReaderReturn)
  window.removeEventListener('focus', handleReaderReturn)
  setReaderFooterVisible(false)
})
</script>

<template>
  <PdfV4ReaderView v-if="isPdfFormat" :bookId="bookId" :fileId="fileId" :peek-mode="isPeekMode" />
  <CbzReaderView v-else-if="isComicFormat" :bookId="bookId" :fileId="fileId" :peek-mode="isPeekMode" :source="pageImageSource" />
  <AudiobookPlayerView v-else-if="isAudioFormat" :book-id="bookId" :file-id="fileId" :peek-mode="isPeekMode" />
  <div
    v-else
    class="fixed inset-0 flex overflow-hidden"
    :style="
      shouldApplyStyles ? { background: activeMode.bg, colorScheme: isDark ? 'dark' : 'light' } : { background: '#ffffff', colorScheme: 'light' }
    "
  >
    <div class="relative isolate flex min-w-0 flex-1 flex-col">
      <ReaderHeader
        :chapterTitle="chapterTitle"
        :isBookmarked="bookmarks.isCurrentCfiBookmarked.value"
        :settings-open="showSettings"
        :footerMode="footerMode"
        :peek-mode="isPeekMode"
        :isTtsActive="listen.isSpeaking.value"
        :isTtsAvailable="isTtsAvailable"
        :isMediaOverlay="listen.isRecorded.value"
        :isPinned="isPinned"
        :showTapZones="showTapZones"
        class="transition-all duration-300 motion-reduce:transition-none"
        :class="showReaderHeader ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-full pointer-events-none'"
        :inert="!showReaderHeader"
        @back="goBack"
        @toggleSidebar="toggleSidebar"
        @toggleSearch="toggleSearch"
        @toggleBookmark="handleToggleBookmark"
        @update:settings-open="setSettingsOpen"
        @toggleFullscreen="toggleFullscreen"
        @toggleHelp="toggleHelpModal"
        @cycleFooterMode="cycleFooterMode"
        @startReading="startTrackedReading"
        @startTts="listen.toggle"
        @togglePin="togglePinned"
        @toggleTapZones="toggleTapZones"
      >
        <template #settingsPanel>
          <ReaderSettingsPanel
            :state="state"
            :customFonts="customFonts"
            :is-fixed-layout="isFixedLayout"
            :can-reset="bookSettings.isCustomized.value"
            :toolbar-pinned-by-default="toolbarPinnedByDefault"
            :toolbar-pinned="isPinned"
            @update="applyUpdate"
            @reset="resetSettings"
            @update:toolbar-pinned-by-default="setToolbarPinnedByDefault"
            @toggle-toolbar-pin="togglePinned"
          />
        </template>
      </ReaderHeader>

      <div v-if="loading" class="absolute inset-0 flex items-center justify-center z-10 bg-background">
        <div class="flex flex-col items-center gap-3">
          <div class="w-8 h-8 rounded-full border-2 border-primary border-t-transparent animate-spin" />
          <p class="text-sm text-muted-foreground">
            {{ t('reader.loadingBook') }}
          </p>
        </div>
      </div>

      <div v-if="error && !loading" class="absolute inset-0 flex items-center justify-center z-10 p-8 bg-background">
        <div class="text-center max-w-sm">
          <p class="text-sm font-medium mb-2 text-foreground">
            {{ t('reader.failedToLoadBook') }}
          </p>
          <p class="text-xs text-muted-foreground">{{ error }}</p>
        </div>
      </div>

      <div class="relative min-h-0 flex-1" :class="{ 'mt-3': isPinned, 'mb-22': followAlong.isEngaged.value }">
        <div ref="containerRef" class="absolute inset-0" />
        <Transition name="bookmark-fade">
          <div v-if="bookmarks.isCurrentCfiBookmarked.value" class="pointer-events-none absolute start-8 top-0 z-30" aria-hidden="true">
            <div class="h-14 w-7 bg-primary" style="clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 80%, 0 100%)" />
          </div>
        </Transition>
      </div>
      <div
        v-if="isNavigationLocked"
        class="absolute inset-0 z-[40] touch-none"
        @pointerdown.stop.prevent="handleBlockedPageInteraction"
        @touchstart.stop.prevent="handleBlockedPageInteraction"
        @click.stop.prevent="handleBlockedPageInteraction"
      />

      <!-- Tap/Click Zones Reference Overlay -->
      <Transition name="fade">
        <div v-if="showTapZones" class="absolute inset-0 z-20 pointer-events-none flex select-none">
          <!-- Floating Exit Button -->
          <button
            class="absolute top-4 right-4 z-50 px-3.5 py-2 rounded-xl bg-background/90 text-foreground border border-border/80 shadow-lg hover:bg-background pointer-events-auto flex items-center gap-2 text-xs font-semibold cursor-pointer transition-all duration-200 active:scale-95 animate-pulse"
            @click="showTapZones = false"
            title="Close Guide"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="lucide lucide-x text-primary"
            >
              <line x1="18" x2="6" y1="6" y2="18" />
              <line x1="6" x2="18" y1="6" y2="18" />
            </svg>
            <span>Exit Guide</span>
          </button>

          <!-- Mobile Guide -->
          <div v-if="isMobile" class="w-full h-full flex flex-col items-center justify-center bg-primary/[0.24] backdrop-blur-[4px] p-6 text-center">
            <div
              class="flex flex-col items-center gap-4 p-6 max-w-sm rounded-2xl bg-background/90 border border-border/70 shadow-2xl text-muted-foreground"
            >
              <div class="flex gap-4 items-center">
                <span class="p-3 rounded-full bg-primary/10 text-primary">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    class="lucide lucide-touchpad"
                  >
                    <rect width="20" height="20" x="2" y="2" rx="2" />
                    <path d="M12 14v4" />
                    <path d="M10 16h4" />
                    <circle cx="12" cy="8" r="2" />
                  </svg>
                </span>
                <span class="p-3 rounded-full bg-primary/10 text-primary">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    class="lucide lucide-hand"
                  >
                    <path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0" />
                    <path d="M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v2" />
                    <path d="M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v4.5" />
                    <path
                      d="M6 14.5V11a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v7.5A8.5 8.5 0 0 0 10.5 27h3A8.5 8.5 0 0 0 22 18.5V14a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v.5"
                    />
                  </svg>
                </span>
              </div>
              <div>
                <h3 class="text-sm font-semibold tracking-wide uppercase text-foreground mb-1">Mobile Interactions</h3>
                <p class="text-xs text-muted-foreground mb-4">Optimized for handheld touch reading</p>
                <div class="space-y-3 text-left">
                  <div class="flex items-start gap-2.5">
                    <span class="w-1.5 h-1.5 rounded-full bg-primary mt-1.5" />
                    <div>
                      <p class="text-xs font-medium text-foreground">Tap Anywhere</p>
                      <p class="text-[10px] text-muted-foreground">Toggles the header and footer overlays</p>
                    </div>
                  </div>
                  <div class="flex items-start gap-2.5">
                    <span class="w-1.5 h-1.5 rounded-full bg-primary mt-1.5" />
                    <div>
                      <p class="text-xs font-medium text-foreground">Swipe Left / Right</p>
                      <p class="text-[10px] text-muted-foreground">Turns pages smoothly forward or backward</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Desktop Guide -->
          <div v-else class="w-full h-full flex flex-col">
            <!-- Top Zone (64px) -->
            <div
              class="h-16 w-full flex items-center justify-center border-b-2 border-dashed border-primary/40 bg-primary/[0.18] backdrop-blur-[3px] shrink-0"
            >
              <div
                class="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-background/90 border border-border/70 shadow-md text-muted-foreground text-center animate-pulse"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  class="lucide lucide-menu text-primary"
                >
                  <line x1="4" x2="20" y1="12" y2="12" />
                  <line x1="4" x2="20" y1="6" y2="6" />
                  <line x1="4" x2="20" y1="18" y2="18" />
                </svg>
                <span class="text-xs font-semibold tracking-wide uppercase text-foreground">Toggle Header</span>
                <span class="text-[10px] text-muted-foreground">Click top edge (y &lt; 64px)</span>
              </div>
            </div>

            <!-- Central Content Area -->
            <div class="flex-1 w-full flex min-h-0">
              <!-- Left Zone (30%) -->
              <div class="w-[30%] h-full flex flex-col items-center justify-center border-r-2 border-dashed border-primary/40 bg-primary/[0.08]">
                <div
                  class="flex flex-col items-center gap-2 p-4 mx-2 rounded-xl bg-background/90 border border-border/70 shadow-md text-muted-foreground animate-pulse text-center"
                >
                  <span class="p-2 rounded-full bg-primary/10 text-primary">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      class="lucide lucide-chevron-left"
                    >
                      <path d="m15 18-6-6 6-6" />
                    </svg>
                  </span>
                  <span class="text-xs font-semibold tracking-wide uppercase text-foreground">Previous Page</span>
                  <span class="text-[10px] text-muted-foreground max-w-[120px]">Click left 30%</span>
                </div>
              </div>

              <!-- Middle Zone (40%) -->
              <div class="w-[40%] h-full flex flex-col items-center justify-center border-r-2 border-dashed border-primary/40 bg-transparent">
                <div
                  class="flex flex-col items-center gap-2 p-4 mx-2 rounded-xl bg-background/90 border border-border/70 text-muted-foreground text-center shadow-md animate-pulse"
                >
                  <span class="p-2 rounded-full bg-primary/10 text-primary">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      class="lucide lucide-menu"
                    >
                      <line x1="4" x2="20" y1="12" y2="12" />
                      <line x1="4" x2="20" y1="6" y2="6" />
                      <line x1="4" x2="20" y1="18" y2="18" />
                    </svg>
                  </span>
                  <span class="text-xs font-semibold tracking-wide uppercase text-foreground">Toggle Header & Footer</span>
                  <span class="text-[10px] text-muted-foreground max-w-[120px]">Click center 40%</span>
                </div>
              </div>

              <!-- Right Zone (30%) -->
              <div class="w-[30%] h-full flex flex-col items-center justify-center bg-primary/[0.08]">
                <div
                  class="flex flex-col items-center gap-2 p-4 mx-2 rounded-xl bg-background/90 border border-border/70 shadow-md text-muted-foreground animate-pulse text-center"
                >
                  <span class="p-2 rounded-full bg-primary/10 text-primary">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      class="lucide lucide-chevron-right"
                    >
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </span>
                  <span class="text-xs font-semibold tracking-wide uppercase text-foreground">Next Page</span>
                  <span class="text-[10px] text-muted-foreground max-w-[120px]">Click right 30%</span>
                </div>
              </div>
            </div>

            <!-- Bottom Zone (64px) -->
            <div
              class="h-16 w-full flex items-center justify-center border-t-2 border-dashed border-primary/40 bg-primary/[0.18] backdrop-blur-[3px] shrink-0"
            >
              <div
                class="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-background/90 border border-border/70 shadow-md text-muted-foreground text-center animate-pulse"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  class="lucide lucide-menu text-primary"
                >
                  <line x1="4" x2="20" y1="12" y2="12" />
                  <line x1="4" x2="20" y1="6" y2="6" />
                  <line x1="4" x2="20" y1="18" y2="18" />
                </svg>
                <span class="text-xs font-semibold tracking-wide uppercase text-foreground">Toggle Footer</span>
                <span class="text-[10px] text-muted-foreground">Click bottom edge (y &gt; height - 64px)</span>
              </div>
            </div>
          </div>
        </div>
      </Transition>

      <ReaderFooter
        :fraction="fraction"
        :sectionIndex="sectionIndex"
        :totalSections="totalSections"
        :sectionFractions="sectionFractions"
        :chapterStartFraction="chapterStartFraction"
        :chapterEndFraction="chapterEndFraction"
        :locationTotal="locationTotal"
        :navigationLocked="isNavigationLocked"
        class="transition-all duration-300 motion-reduce:transition-none"
        :class="footerVisible && !showTapZones ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-full pointer-events-none'"
        @prevSection="navigatePreviousSection"
        @nextSection="navigateNextSection"
        @seek="navigateToFraction"
      />
    </div>

    <ReaderSidebar
      v-if="showSidebar"
      :chapters="chapters"
      :bookmarks="bookmarks.bookmarks.value"
      :annotations="annotations.annotations.value"
      :currentCfi="cfi"
      :locationMetaByCfi="sidebarLocationMetaByCfi"
      :activeHref="activeHref"
      :expandedHrefs="expandedHrefs"
      :canPin="canPinSidebar"
      :pinned="isSidebarPinned"
      :navigationLocked="isNavigationLocked"
      @close="closeSidebar"
      @togglePinned="toggleSidebarPinned"
      @navigateChapter="navigateChapterFromSidebar"
      @navigateBookmark="navigateFromSidebar"
      @navigateAnnotation="navigateFromSidebar"
      @navigateAnnotationChapter="navigateAnnotationChapterFromSidebar"
      @deleteBookmark="handleSidebarDeleteBookmark"
      @editBookmark="handleSidebarEditBookmark"
      @deleteAnnotation="handleSidebarDeleteAnnotation"
      @toggleExpand="toggleExpand"
    />

    <ReaderSearchPanel
      v-if="showSearch"
      :results="searchResults"
      :isSearching="isSearching"
      :initialQuery="searchInitialQuery"
      :navigationLocked="isNavigationLocked"
      @search="onSearchQuery"
      @clear="onSearchClear"
      @navigate="navigateSearch($event)"
      @close="closeSearch"
    />

    <NoteDialog
      v-if="selection.showNoteDialog.value"
      :selectedText="selection.text.value"
      :modelValue="selection.noteText.value"
      :saving="isSavingAnnotation"
      @update:modelValue="selection.noteText.value = $event"
      @save="handleSaveNote"
      @cancel="selection.showNoteDialog.value = false"
    />

    <SelectionPopup
      :visible="selection.visible.value"
      :getAnchor="selection.getAnchor.value"
      :selectedText="selection.text.value"
      :overlappingAnnotationId="selection.overlappingAnnotationId.value"
      :isTtsAvailable="isTtsAvailable"
      @copy="selection.dismiss()"
      @highlight="handleHighlight"
      @search="() => openSearchWithText(selection.text.value)"
      @translate="handleTranslate"
      @define="handleDefine"
      @note="handleOpenNoteDialog"
      @deleteAnnotation="handleDeleteAnnotation"
      @dismiss="selection.dismiss()"
      @readFromHere="handleReadFromHere"
    />

    <Teleport to="body">
      <Transition name="tts-resume-fade">
        <div
          v-if="speech.showResumePrompt.value && !speech.isActive.value"
          class="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 w-full max-w-sm px-4"
        >
          <TtsResumePrompt
            :chapterIndex="speech.savedChapterIndex.value"
            :clearing="speech.clearingSavedPosition.value"
            @resume="speech.resumeSaved"
            @playFromHere="speech.playFromCurrentPage"
            @clearSavedPosition="speech.clearSavedPosition"
            @cancel="speech.dismissResumePrompt"
          />
        </div>
      </Transition>
    </Teleport>

    <FollowAlongReturn v-if="followAlong.isAway.value" @return="followAlong.returnToVoice" />

    <NewerPositionDialog
      :open="newerPosition.position.value !== null"
      :remotePercentage="newerPosition.position.value?.percentage ?? 0"
      :localPercentage="newerPosition.localPercentage.value"
      @follow="newerPosition.follow"
      @stay="newerPosition.stay"
    />

    <DictionaryPopover
      v-if="showDictionary"
      :word="dictionaryWord"
      :position="dictionaryPosition"
      :lang="bookLanguage"
      @close="showDictionary = false"
    />

    <TranslationPopover
      v-if="showTranslation && !isMobile"
      :text="translationText"
      :position="translationPosition"
      @close="showTranslation = false"
    />

    <TranslationSheet v-if="showTranslation && isMobile" :text="translationText" @close="showTranslation = false" />

    <KeyboardShortcutsModal v-if="showHelpModal" :follow-along="followAlong.isAvailable.value" @close="showHelpModal = false" />
  </div>
</template>

<style scoped>
.bookmark-fade-enter-active,
.bookmark-fade-leave-active {
  transition: opacity 0.2s ease;
}
.bookmark-fade-enter-from,
.bookmark-fade-leave-to {
  opacity: 0;
}
.tts-resume-fade-enter-active,
.tts-resume-fade-leave-active {
  transition:
    opacity 0.25s ease,
    transform 0.25s ease;
}
.tts-resume-fade-enter-from,
.tts-resume-fade-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(10px);
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
