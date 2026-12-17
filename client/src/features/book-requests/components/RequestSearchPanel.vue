<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter, type LocationQuery } from 'vue-router'
import {
  BookHeadphones,
  BookOpen,
  Check,
  ChevronDown,
  CircleHelp,
  Headphones,
  Library,
  Loader2,
  Pin,
  Search,
  SlidersHorizontal,
  User,
  Users,
} from '@lucide/vue'
import {
  BOOK_REQUEST_FORMATS_BY_MEDIA_KIND,
  BOOK_REQUEST_MEDIA_KINDS,
  canonicalizeBookRequestIsbn,
  isBookRequestFulfiller,
  isGrabbableBookRequestStatus,
  MAX_BOOK_REQUEST_SEARCH_ISBNS,
  METADATA_SEARCH_MAX_RESULTS_PER_PROVIDER,
  Permission,
} from '@bookorbit/types'
import type {
  BookRequestMediaKind,
  BookRequestMetadataSource,
  BookRequestPairSubmitResult,
  BookRequestSubmitResult,
  MetadataCandidate,
  MetadataProviderKey,
} from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { toast } from 'vue-sonner'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useMetadataSearch } from '@/features/book/composables/useMetadataSearch'
import MetadataCacheNotice from '@/features/metadata-cache/components/MetadataCacheNotice.vue'
import SearchFreshButton from '@/features/metadata-cache/components/SearchFreshButton.vue'
import { providerIconPathSafe } from '@/features/book/lib/provider-icons'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { getProviderColor } from '@/lib/provider-colors'
import { useCandidateGroups, type CandidateGroup, type CandidateIsbnChoice } from '../composables/useCandidateGroups'
import { formatLanguageName } from '@/i18n/formatters'
import {
  requestLanguageOptions,
  startingFolderId,
  useRequestDestinationDefault,
  useRequestLanguageDefault,
} from '../composables/useRequestDestinationDefault'
import { submitFailureText, useRequestSubmission } from '../composables/useRequestSubmission'
import RequestCover from './RequestCover.vue'
import RequestPairCover from './RequestPairCover.vue'
import { requestMediaIcon } from '../requestMedia'
import { pairHalfState, pairSubmission, pairSubmissionLabelKey, type PairHalfState, type PairSubmission } from '../requestPair'

const emit = defineEmits<{ submitted: [] }>()

const { t, locale } = useI18n()
const {
  filteredResults,
  coverProviderOrder,
  audioCoverProviderOrder,
  resultProviderOrder,
  interruptedProviders,
  isStreaming,
  hasSearched,
  providers,
  loadProviders,
  search,
  searchFresh,
  cacheSummary,
} = useMetadataSearch()
const { libraries: allLibraries, fetchLibraries } = useLibraries()
const libraries = computed(() => allLibraries.value.filter((library) => !library.readOnly))
const { hasPermission } = usePermissions()
const { user } = useAuth()
const router = useRouter()
const route = useRoute()
const {
  lastFailure,
  submitting,
  mediaKind,
  pairMode,
  annotate,
  getAvailability,
  submit,
  submitPair,
  submitFreeText,
  submitPairFreeText,
  checkFreeText,
  candidateKey,
} = useRequestSubmission()
const { load: loadDefaultDestination, defaultFor: instanceDefaultFor, resolveDestination } = useRequestDestinationDefault()
const {
  defaultLanguage,
  isSaving: savingLanguage,
  load: loadLanguageDefault,
  setDefault: setLanguageDefault,
  resolveLanguage,
} = useRequestLanguageDefault()

/** What the toggle offers: each medium on its own, then both together beside the two it combines. */
type SearchChoice = BookRequestMediaKind | 'pair'
const SEARCH_CHOICES: readonly SearchChoice[] = [...BOOK_REQUEST_MEDIA_KINDS, 'pair']
const MAX_REQUEST_METADATA_SOURCES = 20
const searchChoice = computed<SearchChoice>(() => (pairMode.value ? 'pair' : mediaKind.value))

/**
 * What each medium may be asked for, taken from the shared lists rather than restated here, so the
 * form can never offer a format the scorer does not know how to recognise.
 */
const FORMATS_BY_MEDIA = BOOK_REQUEST_FORMATS_BY_MEDIA_KIND

const prefill = window.history.state?.discoverRequest
const fromDiscovery = prefill && prefill.userId === user.value?.id && typeof prefill.title === 'string' && typeof prefill.author === 'string'
const title = ref<string>(fromDiscovery ? prefill.title : '')
const author = ref<string>(fromDiscovery ? prefill.author : '')
if (prefill) window.history.replaceState({ ...window.history.state, discoverRequest: null }, '')
const searchCard = ref<HTMLElement | null>(null)
const authorInput = ref<HTMLInputElement | null>(null)
const language = ref<string | null>(null)
/**
 * A preference, not a filter: a release in another format still appears, it simply scores lower.
 * Kept per medium, because "epub" means nothing to an audiobook search and clearing the whole set
 * on every media-kind press would throw away a choice the requester had just made.
 */
const preferredFormats = ref<Record<BookRequestMediaKind, string[]>>({ ebook: [], audiobook: [] })
const note = ref('')
const optionsOpen = ref(false)
// Undefined follows the sole writable library. Null is an explicit choice to leave it unset.
const initialLibraryId = computed(() => resolveDestination(libraries.value).libraryId)
const pickedLibraryId = ref<number | null>()
const targetLibraryId = computed(() => (pickedLibraryId.value === undefined ? initialLibraryId.value : pickedLibraryId.value))
/**
 * Only what the requester chose in the folder select. The folder a request carries is derived from
 * it (see `targetFolderId`), so an untouched form follows the instance default rather than being
 * stamped with whichever folder the library lists first.
 */
const pickedFolderId = ref<number | null>(null)
const pickedAudioLibraryId = ref<number | null>()
const audioTargetLibraryId = computed(() => (pickedAudioLibraryId.value === undefined ? initialLibraryId.value : pickedAudioLibraryId.value))
const pickedAudioFolderId = ref<number | null>(null)
const activeCoverUrls = ref<Record<string, string | null>>({})
const failedProviderIcons = ref(new Set<MetadataProviderKey>())
const expandedMetadataGroups = ref(new Set<string>())
// An audiobook request shows audiobook art, so its covers follow the Audiobook cover rule.
const requestCoverProviderOrder = computed(() => (mediaKind.value === 'audiobook' ? audioCoverProviderOrder.value : coverProviderOrder.value))
const { groups } = useCandidateGroups(filteredResults, mediaKind, getAvailability, requestCoverProviderOrder, language, resultProviderOrder, {
  enabled: pairMode,
  audioCoverProviderOrder,
})

// Nobody approves these requests afterwards, so this is the only chance to say where the book goes.
const autoApproves = computed(() => hasPermission(Permission.BookRequestAutoApprove))
/** May download it now rather than asking for it, and pick the release by hand on the next screen. */
const selfFulfils = computed(() => hasPermission(Permission.BookRequestSelfFulfill))
const fulfillmentMode = ref<'automatic' | 'choose_release'>('automatic')
const canChooseFulfillment = computed(() => autoApproves.value && selfFulfils.value)
const choosesRelease = computed(() => selfFulfils.value && (!autoApproves.value || fulfillmentMode.value === 'choose_release'))
const settlesOnCreate = computed(() => autoApproves.value || selfFulfils.value)
const selectedLibrary = computed(() => libraries.value.find((library) => library.id === targetLibraryId.value) ?? null)
const folders = computed(() => selectedLibrary.value?.folders ?? [])
const audioFolders = computed(() => libraries.value.find((library) => library.id === audioTargetLibraryId.value)?.folders ?? [])

/** The medium the first select files: the ebook half in a pair, otherwise whatever the toggle is on. */
const targetMediaKind = computed<BookRequestMediaKind>(() => (pairMode.value ? 'ebook' : mediaKind.value))

/**
 * The folder a request carries: the requester's pick while it still belongs to the chosen library,
 * otherwise where that library starts for this medium. Derived rather than written when the library
 * changes, so switching medium also moves an untouched folder to that medium's default.
 */
function folderFor(libraryId: number | null, picked: number | null, kind: BookRequestMediaKind): number | null {
  const own = libraries.value.find((library) => library.id === libraryId)?.folders ?? []
  return own.some((folder) => folder.id === picked) ? picked : startingFolderId(libraries.value, libraryId, instanceDefaultFor(kind))
}

const targetFolderId = computed(() => folderFor(targetLibraryId.value, pickedFolderId.value, targetMediaKind.value))
const audioTargetFolderId = computed(() => folderFor(audioTargetLibraryId.value, pickedAudioFolderId.value, 'audiobook'))
const showDestination = computed(() => settlesOnCreate.value || libraries.value.length > 0)
/**
 * Nowhere for the book to go, which for an auto-approving requester is fatal: nobody decides on
 * their request afterwards, so there is no later point where a destination could be picked.
 *
 * The instance default counts. It is applied server-side when the form names nothing, so leaving
 * the select on "Default (Novels)" is a destination, not the absence of one; treating it as
 * missing is what disabled every Request button on an instance that had defaults set.
 */
const destinationMissing = computed(
  () => settlesOnCreate.value && targetLibraryId.value === null && instanceDefaultFor(mediaKind.value).libraryId === null,
)

/** The library each half of a pair lands in: the one picked, or the instance default for its medium. */
function pairLibraryId(kind: BookRequestMediaKind): number | null {
  const picked = kind === 'ebook' ? targetLibraryId.value : audioTargetLibraryId.value
  return picked ?? instanceDefaultFor(kind).libraryId
}

function pairDestinationMissing(kind: BookRequestMediaKind): boolean {
  return settlesOnCreate.value && pairLibraryId(kind) === null
}

const pairDestinationsMissing = computed(() => pairMode.value && BOOK_REQUEST_MEDIA_KINDS.some(pairDestinationMissing))
/** The indexer fallback creates whatever the toggle is on, so it needs every destination that will create. */
const freeTextDestinationMissing = computed(() => (pairMode.value ? pairDestinationsMissing.value : destinationMissing.value))

/**
 * What the two destinations add up to, said before anything is submitted: one book holding both
 * formats, two books in one library that keeps a book per file, or two libraries.
 */
const pairLandingHint = computed(() => {
  if (!pairMode.value) return null
  const ebookLibraryId = pairLibraryId('ebook')
  const audioLibraryId = pairLibraryId('audiobook')
  if (ebookLibraryId === null || audioLibraryId === null) return null
  if (ebookLibraryId !== audioLibraryId) return t('bookRequests.search.pair.landsApart')

  const library = libraries.value.find((candidate) => candidate.id === ebookLibraryId)
  const name = library?.name ?? instanceDefaultFor('ebook').libraryName ?? ''
  return library?.organizationMode === 'book_per_file'
    ? t('bookRequests.search.pair.landsSeparately', { library: name })
    : t('bookRequests.search.pair.landsTogether', { library: name })
})

const canSearch = computed(() => title.value.trim() !== '' || author.value.trim() !== '')

/**
 * What "no library chosen" actually means for this medium. The instance default is applied by the
 * server, so without naming it here the requester submits with no idea where the book lands.
 */
const unpickedDestinationLabel = computed(() => unpickedLabelFor(mediaKind.value))
const unpickedAudioDestinationLabel = computed(() => unpickedLabelFor('audiobook'))

function unpickedLabelFor(kind: BookRequestMediaKind): string {
  const fallback = instanceDefaultFor(kind)
  if (fallback.libraryName !== null) return t('bookRequests.search.libraryDefault', { library: fallback.libraryName })
  return settlesOnCreate.value ? t('bookRequests.search.libraryChoose') : t('bookRequests.search.libraryAny')
}

const isLanguagePinned = computed(() => language.value !== null && defaultLanguage.value === language.value)

const languageOptions = computed(() => requestLanguageOptions(locale.value))

onMounted(async () => {
  await Promise.all([loadProviders(), fetchLibraries(), loadDefaultDestination(), loadLanguageDefault()])
  // Your own interface language, until you pin one. Never the edition's: that is the silent
  // inheritance that turned a request for a book into a request for a translation.
  language.value = resolveLanguage(locale.value)
})

// Results stream in provider by provider, so annotate as they land rather than once at the end.
watch(filteredResults, (results) => {
  if (results.length) annotate(results)
})

async function runSearch() {
  if (!canSearch.value) return
  activeCoverUrls.value = {}
  await search({
    title: title.value.trim() || undefined,
    author: author.value.trim() || undefined,
    ...(pairMode.value ? { mediaKinds: [...BOOK_REQUEST_MEDIA_KINDS] } : { mediaKind: mediaKind.value }),
    // Looking for something to request is browsing, so an author's search should show their books, not a best match.
    resultsPerProvider: METADATA_SEARCH_MAX_RESULTS_PER_PROVIDER,
  })
}

/**
 * An author on a result is a way to see more of their books: the search becomes that author alone.
 * The list the name sat in is replaced, so the query comes into view, and keyboard focus moves to it.
 * A tap leaves focus alone, since focusing a field would open the on-screen keyboard over the results.
 */
async function searchAuthor(name: string, event: MouseEvent) {
  title.value = ''
  author.value = name
  searchCard.value?.scrollIntoView({ block: 'nearest' })
  if (event.detail === 0) authorInput.value?.focus({ preventScroll: true })
  await runSearch()
}

const showCacheNotice = computed(() => hasSearched.value && cacheSummary.value.cachedCount > 0)
// Offered after every finished search: a provider whose saved answer was "nothing" leaves no result to mark.
const showSearchFresh = computed(() => hasSearched.value && !isStreaming.value && !showCacheNotice.value)

function handleSearchFresh() {
  activeCoverUrls.value = {}
  void searchFresh()
}

function handleSearchSubmit(event: Event) {
  event.preventDefault()
  void runSearch()
}

function selectSearchChoice(choice: SearchChoice) {
  pairMode.value = choice === 'pair'
  mediaKind.value = choice === 'pair' ? 'ebook' : choice
  if (hasSearched.value) void runSearch()
}

function choiceLabel(choice: SearchChoice): string {
  return choice === 'pair' ? t('bookRequests.search.pair.choice') : t(`bookRequests.mediaKind.${choice}`)
}

function choiceIcon(choice: SearchChoice) {
  return choice === 'pair' ? BookHeadphones : mediaIconFor(choice)
}

function selectAutomaticFulfillment() {
  fulfillmentMode.value = 'automatic'
}

function selectReleaseFulfillment() {
  fulfillmentMode.value = 'choose_release'
}

function handleLanguageChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  language.value = value === '' ? null : value
}

async function toggleLanguageDefault() {
  if (savingLanguage.value) return

  const wasPinned = isLanguagePinned.value
  if (!(await setLanguageDefault(wasPinned ? null : language.value))) {
    toast.error(t('bookRequests.search.languageDefaultFailed'))
    return
  }

  toast.success(
    wasPinned
      ? t('bookRequests.search.languageDefaultCleared')
      : t('bookRequests.search.languageDefaultSaved', { language: formatLanguageName(language.value ?? '') }),
  )
}

const activeFormats = computed(() => preferredFormats.value[mediaKind.value])
/** The media whose format preferences the options panel offers: one, or both halves of a pair. */
const formatKinds = computed<BookRequestMediaKind[]>(() => (pairMode.value ? [...BOOK_REQUEST_MEDIA_KINDS] : [mediaKind.value]))

/** What the collapsed row has to say for itself, so a set preference is never silently hidden. */
const optionsSummary = computed(() => {
  const formats = formatKinds.value.flatMap((kind) => preferredFormats.value[kind])
  const hasNote = note.value.trim() !== ''
  if (formats.length === 0 && !hasNote) return null
  if (formats.length === 0) return t('bookRequests.search.noteLabel')
  const listed = formats.map((format) => format.toUpperCase()).join(', ')
  return hasNote ? t('bookRequests.search.optionsSummary', { formats: listed }) : listed
})

function formatsFor(kind: BookRequestMediaKind): readonly string[] {
  return FORMATS_BY_MEDIA[kind]
}

function formatLegend(kind: BookRequestMediaKind): string {
  if (!pairMode.value) return t('bookRequests.search.preferredFormatsLabel')
  return kind === 'audiobook' ? t('bookRequests.search.pair.preferredAudiobookFormats') : t('bookRequests.search.pair.preferredEbookFormats')
}

function isPreferredFormat(format: string, kind: BookRequestMediaKind): boolean {
  return preferredFormats.value[kind].includes(format)
}

function togglePreferredFormat(format: string, kind: BookRequestMediaKind) {
  const current = preferredFormats.value[kind]
  const next = current.includes(format) ? current.filter((value) => value !== format) : [...current, format]
  preferredFormats.value = { ...preferredFormats.value, [kind]: next }
}

function toggleOptions() {
  optionsOpen.value = !optionsOpen.value
}

/** The two the request carries beyond the work itself, sent by both submission paths. */
function requestExtras(): { note: string | null; preferredFormats: string[] } {
  return { note: note.value.trim() || null, preferredFormats: [...activeFormats.value] }
}

// A folder only means anything inside its own library, so a pick never outlives the library choice.
function handleLibraryChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  pickedLibraryId.value = value === '' ? null : Number(value)
  pickedFolderId.value = null
}

function handleFolderChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  pickedFolderId.value = value === '' ? null : Number(value)
}

function handleAudioLibraryChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  pickedAudioLibraryId.value = value === '' ? null : Number(value)
  pickedAudioFolderId.value = null
}

function handleAudioFolderChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  pickedAudioFolderId.value = value === '' ? null : Number(value)
}

const providerLabels = computed(() => new Map(providers.value.map((provider) => [provider.key, provider.label])))

/** A provider that never answered leaves a shorter list, which otherwise reads as a thin catalogue. */
const interruptedMessage = computed(() => {
  const names = interruptedProviders.value.map(({ provider }) => providerLabels.value.get(provider) ?? provider)
  return names.length ? t('bookRequests.search.sourcesUnavailable', { sources: names.join(', ') }) : null
})

function sourceNames(group: CandidateGroup): string {
  return group.providers.map((provider) => providerLabels.value.get(provider) ?? provider).join(', ')
}

function providerLabel(provider: MetadataProviderKey): string {
  return providerLabels.value.get(provider) ?? provider
}

function providerFallback(provider: MetadataProviderKey): string {
  return providerLabel(provider).slice(0, 2).toUpperCase()
}

function providerSourceStyle(provider: MetadataProviderKey): Record<string, string> {
  const color = getProviderColor(provider)
  return {
    borderColor: `color-mix(in srgb, ${color} 40%, transparent)`,
    backgroundColor: `color-mix(in srgb, ${color} 7%, transparent)`,
  }
}

function handleProviderIconError(provider: MetadataProviderKey): void {
  failedProviderIcons.value = new Set([...failedProviderIcons.value, provider])
}

function identifierSummary(group: CandidateGroup): string {
  if (group.isbns.length === 0) return t('bookRequests.search.identifiers.none')
  if (group.isbns.length > 1) return t('bookRequests.search.identifiers.count', { count: group.isbns.length })
  const agreeingSources = group.candidates.filter(
    (candidate) => canonicalizeBookRequestIsbn(candidate.isbn10, candidate.isbn13) === group.isbns[0],
  ).length
  return agreeingSources > 1 ? t('bookRequests.search.identifiers.confirmed') : t('bookRequests.search.identifiers.one')
}

function isMetadataExpanded(group: CandidateGroup): boolean {
  return expandedMetadataGroups.value.has(group.key)
}

function toggleMetadataDetails(group: CandidateGroup): void {
  const next = new Set(expandedMetadataGroups.value)
  if (next.has(group.key)) next.delete(group.key)
  else next.add(group.key)
  expandedMetadataGroups.value = next
}

function candidateProviderLabel(candidate: MetadataCandidate): string {
  return providerLabel(candidate.provider)
}

function candidateDisplayTitle(candidate: MetadataCandidate): string {
  return candidate.displayTitle ?? candidate.title ?? t('bookRequests.search.identifiers.notProvided')
}

function candidateIsbn(candidate: MetadataCandidate): string {
  return canonicalizeBookRequestIsbn(candidate.isbn10, candidate.isbn13) ?? t('bookRequests.search.identifiers.notProvided')
}

function candidateYear(candidate: MetadataCandidate): string {
  return candidate.publishedYear != null ? String(candidate.publishedYear) : t('bookRequests.search.yearUnknown')
}

function candidateLanguage(candidate: MetadataCandidate): string {
  return candidate.language ? formatLanguageName(candidate.language) : t('bookRequests.search.identifiers.notProvided')
}

function requestMetadataSources(group: CandidateGroup, selected: MetadataCandidate): BookRequestMetadataSource[] {
  const candidates = [
    selected,
    ...group.candidates.filter((candidate) => candidate.provider !== selected.provider || candidate.providerId !== selected.providerId),
  ].slice(0, MAX_REQUEST_METADATA_SOURCES)

  return candidates.map((candidate) => ({
    providerKey: candidate.provider,
    providerId: candidate.providerId,
    providerLabel: candidateProviderLabel(candidate),
    isbn10: candidate.isbn10 ?? null,
    isbn13: candidate.isbn13 ?? null,
  }))
}

function searchScopeText(group: CandidateGroup): string {
  return group.isbns.length === 0
    ? t('bookRequests.search.identifiers.titleAuthorOnly')
    : t('bookRequests.search.identifiers.searchScope', { count: Math.min(group.isbns.length, MAX_BOOK_REQUEST_SEARCH_ISBNS) })
}

function isbnSearchChoices(group: CandidateGroup): CandidateIsbnChoice[] {
  return group.isbnChoices.slice(0, MAX_BOOK_REQUEST_SEARCH_ISBNS)
}

function recommendedSearchChoice(group: CandidateGroup): CandidateIsbnChoice | null {
  return group.recommendedIsbnChoice
}

function searchChoiceProviders(choice: CandidateIsbnChoice): string {
  return choice.providers.map(providerLabel).join(', ')
}

function isRecommendedChoice(group: CandidateGroup, choice: CandidateIsbnChoice): boolean {
  return group.recommendedIsbnChoice?.isbn === choice.isbn
}

function recommendedSearchLabel(group: CandidateGroup): string {
  return group.recommendedIsbnChoice
    ? t('bookRequests.search.identifiers.primaryIsbn', { isbn: group.recommendedIsbnChoice.isbn })
    : t('bookRequests.search.identifiers.primaryTitleAuthor')
}

function isGroupSubmitting(group: CandidateGroup): boolean {
  return group.candidates.some((candidate) => submitting.value === candidateKey(candidate))
}

/** Joining a request someone else already made never touches the destination, so it stays open. */
function isRequestDisabled(group: CandidateGroup): boolean {
  if (isGroupSubmitting(group) || group.availability?.alreadySubscribed) return true
  if (group.availability?.existingRequestId) return false
  return destinationMissing.value
}

/**
 * Three different actions wear this button. Joining wins over downloading: the work is already
 * claimed, and a self-server who presses it is subscribing, not starting a second download.
 */
function requestLabel(group: CandidateGroup): string {
  if (isJoinable(group)) return t('bookRequests.search.joinRequest')
  if (choosesRelease.value) return t('bookRequests.search.chooseRelease')
  return autoApproves.value ? t('bookRequests.search.getAutomatically') : t('bookRequests.search.request')
}

function isJoinable(group: CandidateGroup): boolean {
  return Boolean(group.availability?.existingRequestId) && !group.availability?.alreadySubscribed
}

const pairLabelMode = computed<'request' | 'get' | 'choose'>(() => (choosesRelease.value ? 'choose' : autoApproves.value ? 'get' : 'request'))

/** Nothing is known yet for a half the annotation has not answered, which reads as not asked for. */
function pairAvailabilityOf(group: CandidateGroup) {
  return group.pairAvailability ?? { ebook: null, audiobook: null }
}

function pairPlan(group: CandidateGroup): PairSubmission {
  return pairSubmission(pairAvailabilityOf(group))
}

function pairState(group: CandidateGroup, kind: BookRequestMediaKind): PairHalfState {
  return pairHalfState(pairAvailabilityOf(group)[kind])
}

function pairRequestLabel(group: CandidateGroup): string {
  return t(pairSubmissionLabelKey(pairPlan(group), pairAvailabilityOf(group), pairLabelMode.value))
}

/**
 * Joining needs no destination, and nor does a format aimed at a copy already on the shelf, which
 * lands beside it. Everything else needs one for each half it creates.
 */
function isPairRequestDisabled(group: CandidateGroup): boolean {
  if (isGroupSubmitting(group)) return true
  const plan = pairPlan(group)
  if (plan.kind === 'none') return true
  if (plan.kind === 'single') return plan.joinBookId === null && plan.state === 'new' && pairDestinationMissing(plan.mediaKind)
  return plan.actionable.some((kind) => pairState(group, kind) === 'new' && pairDestinationMissing(kind))
}

/** A joined request reads as such, which is the only part of a half's state worth a colour. */
const PAIR_STATE_CLASSES: Record<PairHalfState, string> = {
  owned: 'border-success/40 bg-success/10 text-success',
  following: 'border-info/40 bg-info/10 text-info',
  joinable: 'border-info/40 bg-info/10 text-info',
  new: 'border-border bg-background text-muted-foreground',
}

function pairStateClass(group: CandidateGroup, kind: BookRequestMediaKind): string {
  return PAIR_STATE_CLASSES[pairState(group, kind)]
}

function pairStateLabel(group: CandidateGroup, kind: BookRequestMediaKind): string {
  return t(`bookRequests.search.pair.state.${pairState(group, kind)}`)
}

function pairMediumLabel(kind: BookRequestMediaKind): string {
  return t(`bookRequests.mediaKind.${kind}`)
}

/**
 * Only once a provider search has come back empty. Somebody who picks the release themselves goes
 * straight to the indexers with what they typed. Anyone else may still request it as typed: the
 * provider catalogues are not the limit of what an indexer has, and the note for the approver is
 * where they say which book they mean, since the row carries no cover or ISBN to tell by.
 */
const canSearchIndexersManually = computed(() => selfFulfils.value && hasSearched.value && title.value.trim() !== '')
const showFreeTextOption = computed(() => canSearchIndexersManually.value && groups.value.length === 0)
const showManualSearchOverride = computed(() => canSearchIndexersManually.value && groups.value.length > 0)
const showRequestAnyway = computed(() => !selfFulfils.value && hasSearched.value && title.value.trim() !== '' && groups.value.length === 0)
const offersTypedRequest = computed(() => showFreeTextOption.value || showRequestAnyway.value)

const freeTextBusy = ref(false)
const freeTextNotice = ref<string | null>(null)

/** One sentence either way: the typed-request fallback is a longer answer to the same question. */
const noResultsHint = computed(() => {
  const typed = { title: title.value.trim() }
  if (showFreeTextOption.value) return t('bookRequests.search.noResultsIndexerHint', typed)
  if (showRequestAnyway.value) {
    return autoApproves.value ? t('bookRequests.search.noResultsRequestAutoHint', typed) : t('bookRequests.search.noResultsRequestHint', typed)
  }
  return t('bookRequests.search.noResultsHint')
})

/**
 * What the library and the queue already know about the typed text, shown before anything is
 * created. Free text is the weakest identity the dedupe rules see, so this is a hint for a person
 * rather than a gate: it can miss a match a provider result would have caught.
 *
 * Debounced, because the empty state stays on screen while the requester keeps typing and the
 * unthrottled version asked the server once per keystroke. The generation counter is the other
 * half: without it a slow answer to "Frank" can land after a fast one to "Frankenstein" and
 * describe a title nobody is looking at any more.
 */
const FREE_TEXT_HINT_DEBOUNCE_MS = 350
let hintHandle: ReturnType<typeof setTimeout> | null = null
let hintGeneration = 0

watch([offersTypedRequest, title, author, mediaKind], () => {
  freeTextNotice.value = null
  hintGeneration++
  if (hintHandle !== null) clearTimeout(hintHandle)
  if (!offersTypedRequest.value) return

  const generation = hintGeneration
  hintHandle = setTimeout(async () => {
    const found = await checkFreeText({ title: title.value, author: author.value })
    if (generation !== hintGeneration) return
    if (found?.ownedBookId) freeTextNotice.value = t('bookRequests.search.alreadyInLibrary')
    else if (found?.existingRequestId) freeTextNotice.value = t('bookRequests.search.alreadyRequested')
  }, FREE_TEXT_HINT_DEBOUNCE_MS)
})

onUnmounted(() => {
  if (hintHandle !== null) clearTimeout(hintHandle)
})

/**
 * Where a submitted request leaves you.
 *
 * `subscribed` means the work was already claimed, which is often somebody else's request. It is
 * not always: choosing a release twice folds you into *your own* row, and a self-fulfiller whose
 * submission collides with an undriven request takes that row on rather than queueing behind it.
 * Opening the picker therefore requires both manual intent and a request this person can drive.
 */
async function afterSubmit(result: BookRequestSubmitResult, openPicker: boolean, searchIsbn?: string | null): Promise<void> {
  const mine = isBookRequestFulfiller(result.request, user.value?.id)
  if (openPicker && mine && isGrabbableBookRequestStatus(result.request.status)) {
    await router.push({ name: 'book-request-releases', params: { id: result.request.id }, query: releasesQuery(searchIsbn) })
    return
  }

  toast.success(result.subscribed ? t('bookRequests.search.joinedExisting') : t('bookRequests.search.submitted'))
  emit('submitted')
}

/**
 * The query the release picker opens with: the tab and filters the list behind this panel is on,
 * plus what to search for. Carried across rather than replaced, because the picker is a route on
 * top of that list and closing it returns to whatever was underneath; both keys are cleared first,
 * so a request submitted without an ISBN cannot inherit the one the last request was opened with.
 */
function releasesQuery(searchIsbn?: string | null): LocationQuery {
  const carried = { ...route.query }
  delete carried.isbn
  delete carried.search
  if (searchIsbn === undefined) return carried
  return searchIsbn ? { ...carried, isbn: searchIsbn } : { ...carried, search: 'title-author' }
}

/**
 * Requests what was typed, with no provider record behind it. A self-fulfiller goes on to pick the
 * release; anyone else leaves it to the approver, or to automation when their requests auto-approve,
 * both of which search the indexers by the same title and author.
 */
async function submitTypedRequest(selfServe: boolean) {
  freeTextBusy.value = true
  try {
    if (pairMode.value) {
      const pair = await submitPairFreeText(
        { title: title.value, author: author.value },
        { language: language.value, selfServe, note: note.value.trim() || null, ...pairHalves() },
      )
      if (!pair) {
        toast.error(submitFailureText(lastFailure.value, t) ?? t('bookRequests.search.submitFailed'))
        return
      }
      await afterPairSubmit(pair, selfServe)
      return
    }

    const result = await submitFreeText(
      { title: title.value, author: author.value },
      {
        targetLibraryId: targetLibraryId.value,
        targetFolderId: targetFolderId.value,
        language: language.value,
        selfServe,
        ...requestExtras(),
      },
    )
    if (!result) {
      toast.error(submitFailureText(lastFailure.value, t) ?? t('bookRequests.search.submitFailed'))
      return
    }
    await afterSubmit(result, selfServe)
  } finally {
    freeTextBusy.value = false
  }
}

async function startFreeTextSearch() {
  await submitTypedRequest(true)
}

async function requestAnyway() {
  await submitTypedRequest(false)
}

async function requestGroup(group: CandidateGroup) {
  const choice = recommendedSearchChoice(group)
  await requestGroupChoice(group, choice?.candidate ?? group.candidate, choice?.isbn ?? null, choosesRelease.value)
}

async function requestCandidate(group: CandidateGroup, candidate: MetadataCandidate): Promise<void> {
  await requestGroupChoice(group, candidate, canonicalizeBookRequestIsbn(candidate.isbn10, candidate.isbn13), true)
}

async function requestTitleAuthor(group: CandidateGroup): Promise<void> {
  await requestGroupChoice(group, group.candidate, null, true)
}

async function requestGroupChoice(group: CandidateGroup, candidate: MetadataCandidate, isbn: string | null, openPicker = true): Promise<void> {
  const hasSelectedCover = Object.prototype.hasOwnProperty.call(activeCoverUrls.value, group.key)
  const result = await submit(candidate, {
    targetLibraryId: targetLibraryId.value,
    targetFolderId: targetFolderId.value,
    language: language.value,
    coverUrl: hasSelectedCover ? (activeCoverUrls.value[group.key] ?? null) : group.coverUrl,
    selfServe: openPicker,
    isbn10: null,
    isbn13: isbn,
    providerKey: candidate.provider,
    providerId: candidate.providerId,
    metadataSources: requestMetadataSources(group, candidate),
    ...requestExtras(),
  })
  if (!result) {
    toast.error(submitFailureText(lastFailure.value, t) ?? t('bookRequests.search.submitFailed'))
    return
  }
  await afterSubmit(result, openPicker, isbn)
}

/** Where each half of a pair lands and what it prefers, read off the two halves of the form. */
function pairHalves(group?: CandidateGroup) {
  return {
    ebook: {
      targetLibraryId: targetLibraryId.value,
      targetFolderId: targetFolderId.value,
      preferredFormats: [...preferredFormats.value.ebook],
      ...(group ? { coverUrl: shownCover(group) } : {}),
    },
    audiobook: {
      targetLibraryId: audioTargetLibraryId.value,
      targetFolderId: audioTargetFolderId.value,
      preferredFormats: [...preferredFormats.value.audiobook],
      ...(group ? { coverUrl: shownAudioCover(group) } : {}),
    },
  }
}

/** The cover the requester is actually looking at, which is not always the first one offered. */
function shownCover(group: CandidateGroup): string | null {
  return Object.prototype.hasOwnProperty.call(activeCoverUrls.value, group.key) ? (activeCoverUrls.value[group.key] ?? null) : group.coverUrl
}

function shownAudioCover(group: CandidateGroup): string | null {
  const key = `${group.key}|audio`
  return Object.prototype.hasOwnProperty.call(activeCoverUrls.value, key) ? (activeCoverUrls.value[key] ?? null) : (group.audioCoverUrls[0] ?? null)
}

/**
 * A "both" press, sent the way its availability says it should be: as a pair, or as the one
 * format still missing, aimed at the copy already on the shelf so it joins it.
 */
async function requestPairGroup(group: CandidateGroup): Promise<void> {
  const plan = pairPlan(group)
  if (plan.kind === 'none') return

  const choice = recommendedSearchChoice(group)
  const candidate = choice?.candidate ?? group.candidate
  const isbn = choice?.isbn ?? null
  const openPicker = choosesRelease.value
  const work = {
    language: language.value,
    selfServe: openPicker,
    isbn10: null,
    isbn13: isbn,
    providerKey: candidate.provider,
    providerId: candidate.providerId,
    metadataSources: requestMetadataSources(group, candidate),
    note: note.value.trim() || null,
  }

  if (plan.kind === 'single') {
    const half = pairHalves(group)[plan.mediaKind]
    const result = await submit(candidate, { ...work, ...half, mediaKind: plan.mediaKind, targetBookId: plan.joinBookId })
    if (!result) {
      toast.error(submitFailureText(lastFailure.value, t) ?? t('bookRequests.search.submitFailed'))
      return
    }
    if (plan.joinBookId !== null && !result.subscribed && !openPicker) {
      toast.success(t('bookRequests.search.pair.submittedJoinsBook'))
      emit('submitted')
      return
    }
    await afterSubmit(result, openPicker, isbn)
    return
  }

  const result = await submitPair(candidate, { ...work, coverUrl: shownCover(group), ...pairHalves(group) })
  if (!result) {
    toast.error(submitFailureText(lastFailure.value, t) ?? t('bookRequests.search.submitFailed'))
    return
  }
  await afterPairSubmit(result, openPicker, isbn)
}

/**
 * Where a submitted pair leaves you. Somebody choosing their own releases goes straight to the
 * picker for the first half they can drive, whose tabs then carry them to the other.
 */
async function afterPairSubmit(result: BookRequestPairSubmitResult, openPicker: boolean, searchIsbn?: string | null): Promise<void> {
  const halves = BOOK_REQUEST_MEDIA_KINDS.map((kind) => result[kind])
  if (openPicker) {
    const drivable = halves.filter(
      (half) => isBookRequestFulfiller(half.request, user.value?.id) && isGrabbableBookRequestStatus(half.request.status),
    )
    const first = drivable[0]
    if (first) {
      await router.push({ name: 'book-request-releases', params: { id: first.request.id }, query: releasesQuery(searchIsbn) })
      return
    }
  }

  const joined = halves.filter((half) => half.subscribed).length
  toast.success(
    joined === halves.length
      ? t('bookRequests.search.joinedExisting')
      : joined > 0
        ? t('bookRequests.search.pair.submittedPartlyJoined')
        : t('bookRequests.search.pair.submitted'),
  )
  emit('submitted')
}

function handleCoverSourceChange(payload: { key: string | undefined; src: string | null }) {
  if (!payload.key) return
  activeCoverUrls.value = { ...activeCoverUrls.value, [payload.key]: payload.src }
}

function mediaIconFor(kind: BookRequestMediaKind) {
  return requestMediaIcon(kind)
}
</script>

<template>
  <div class="space-y-5">
    <form @submit="handleSearchSubmit">
      <!--
        The query is one object, so it is one card. The fields carry their own fill and border
        because a transparent input reads as a caption, and the secondary controls sit in a strip
        attached to the same card rather than floating on their own line below it.
      -->
      <div ref="searchCard" class="overflow-hidden rounded-xl border border-border bg-card">
        <div class="flex flex-col gap-2.5 p-3 sm:flex-row sm:flex-wrap sm:items-center">
          <div
            class="flex h-9 w-full items-center gap-2 rounded-md border border-input bg-background px-3 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40 sm:w-auto sm:min-w-[13rem] sm:flex-[2]"
          >
            <Search :size="15" class="shrink-0 text-muted-foreground" aria-hidden="true" />
            <label for="request-title" class="sr-only">{{ t('bookRequests.search.titleLabel') }}</label>
            <input
              id="request-title"
              v-model="title"
              type="text"
              class="h-full w-full min-w-0 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
              :placeholder="t('bookRequests.search.titlePlaceholder')"
            />
          </div>

          <div
            class="flex h-9 w-full items-center gap-2 rounded-md border border-input bg-background px-3 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40 sm:w-auto sm:min-w-[11rem] sm:flex-[1.4]"
          >
            <User :size="15" class="shrink-0 text-muted-foreground" aria-hidden="true" />
            <label for="request-author" class="sr-only">{{ t('bookRequests.search.authorLabel') }}</label>
            <input
              id="request-author"
              ref="authorInput"
              v-model="author"
              type="text"
              class="h-full w-full min-w-0 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
              :placeholder="t('bookRequests.search.authorPlaceholder')"
            />
          </div>

          <Button type="submit" class="w-full sm:w-auto sm:shrink-0" :disabled="isStreaming || !canSearch">
            <Loader2 v-if="isStreaming" class="animate-spin" aria-hidden="true" />
            {{ t('bookRequests.search.submit') }}
          </Button>
        </div>

        <div class="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border bg-muted px-3 py-2.5">
          <!-- A real track, so the choices read as one control rather than as loose links. -->
          <fieldset class="inline-flex h-9 max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border bg-card p-[3px]">
            <legend class="sr-only">{{ t('bookRequests.search.mediaKindLabel') }}</legend>
            <button
              v-for="choice in SEARCH_CHOICES"
              :key="choice"
              type="button"
              class="inline-flex h-full shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
              :class="searchChoice === choice ? 'bg-primary text-primary-foreground shadow-sm' : 'text-foreground hover:bg-accent'"
              :aria-pressed="searchChoice === choice"
              :title="choice === 'pair' ? t('bookRequests.search.pair.choiceHint') : undefined"
              @click="selectSearchChoice(choice)"
            >
              <component :is="choiceIcon(choice)" :size="13" aria-hidden="true" />
              {{ choiceLabel(choice) }}
            </button>
          </fieldset>

          <fieldset
            v-if="canChooseFulfillment"
            class="inline-flex h-9 w-full items-center gap-0.5 rounded-lg border border-border bg-card p-[3px] sm:w-auto"
          >
            <legend class="sr-only">{{ t('bookRequests.search.fulfillmentLabel') }}</legend>
            <button
              type="button"
              class="inline-flex h-full flex-1 items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none sm:flex-none"
              :class="fulfillmentMode === 'automatic' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-foreground hover:bg-accent'"
              :aria-pressed="fulfillmentMode === 'automatic'"
              @click="selectAutomaticFulfillment"
            >
              {{ t('bookRequests.search.fulfillmentAutomatic') }}
            </button>
            <button
              type="button"
              class="inline-flex h-full flex-1 items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none sm:flex-none"
              :class="fulfillmentMode === 'choose_release' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-foreground hover:bg-accent'"
              :aria-pressed="fulfillmentMode === 'choose_release'"
              @click="selectReleaseFulfillment"
            >
              {{ t('bookRequests.search.fulfillmentChooseRelease') }}
            </button>
          </fieldset>

          <template v-if="showDestination">
            <div class="flex w-full items-center gap-1.5 sm:w-auto">
              <!-- In a pair each select is one medium's, so the medium is said beside it, not only to a screen reader. -->
              <BookOpen v-if="pairMode" :size="14" class="shrink-0 text-muted-foreground" aria-hidden="true" />
              <label for="request-library" class="sr-only">
                {{ pairMode ? t('bookRequests.search.pair.ebookLibraryLabel') : t('bookRequests.search.libraryLabel') }}
              </label>
              <select
                id="request-library"
                :value="targetLibraryId ?? ''"
                class="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-3 text-sm text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:max-w-[15rem] sm:min-w-[11rem] sm:flex-none"
                @change="handleLibraryChange"
              >
                <!-- Names the instance default rather than saying nothing, so leaving this alone
                     is a visible choice instead of a request going somewhere unstated. -->
                <option value="">{{ unpickedDestinationLabel }}</option>
                <option v-for="library in libraries" :key="library.id" :value="library.id">{{ library.name }}</option>
              </select>
            </div>

            <template v-if="settlesOnCreate && folders.length > 1">
              <label for="request-folder" class="sr-only">{{ t('bookRequests.search.folderLabel') }}</label>
              <select
                id="request-folder"
                :value="targetFolderId ?? ''"
                class="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:w-auto sm:max-w-[15rem] sm:min-w-[11rem]"
                @change="handleFolderChange"
              >
                <option v-for="folder in folders" :key="folder.id" :value="folder.id">{{ folder.path }}</option>
              </select>
            </template>

            <template v-if="pairMode">
              <div class="flex w-full items-center gap-1.5 sm:w-auto">
                <Headphones :size="14" class="shrink-0 text-muted-foreground" aria-hidden="true" />
                <label for="request-audio-library" class="sr-only">{{ t('bookRequests.search.pair.audiobookLibraryLabel') }}</label>
                <select
                  id="request-audio-library"
                  :value="audioTargetLibraryId ?? ''"
                  class="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-3 text-sm text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:max-w-[15rem] sm:min-w-[11rem] sm:flex-none"
                  @change="handleAudioLibraryChange"
                >
                  <option value="">{{ unpickedAudioDestinationLabel }}</option>
                  <option v-for="library in libraries" :key="library.id" :value="library.id">{{ library.name }}</option>
                </select>
              </div>

              <template v-if="settlesOnCreate && audioFolders.length > 1">
                <label for="request-audio-folder" class="sr-only">{{ t('bookRequests.search.pair.audiobookFolderLabel') }}</label>
                <select
                  id="request-audio-folder"
                  :value="audioTargetFolderId ?? ''"
                  class="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:w-auto sm:max-w-[15rem] sm:min-w-[11rem]"
                  @change="handleAudioFolderChange"
                >
                  <option v-for="folder in audioFolders" :key="folder.id" :value="folder.id">{{ folder.path }}</option>
                </select>
              </template>
            </template>
          </template>

          <!-- Always offered, unlike the destination: the language decides what gets grabbed. -->
          <div class="flex w-full items-center gap-1.5 sm:w-auto">
            <label for="request-language" class="sr-only">{{ t('bookRequests.search.languageLabel') }}</label>
            <select
              id="request-language"
              :value="language ?? ''"
              class="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-3 text-sm text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:max-w-[15rem] sm:min-w-[11rem] sm:flex-none"
              @change="handleLanguageChange"
            >
              <option value="">{{ t('bookRequests.search.languageAny') }}</option>
              <option v-for="option in languageOptions" :key="option.code" :value="option.code">{{ option.name }}</option>
            </select>

            <!-- Asking for the same language every time is a preference, not a decision. -->
            <button
              v-if="language !== null"
              type="button"
              class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-input bg-card transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
              :class="isLanguagePinned ? 'text-primary' : 'text-muted-foreground hover:text-foreground focus-visible:text-foreground'"
              :aria-pressed="isLanguagePinned"
              :aria-label="t('bookRequests.search.languageDefaultToggleLabel')"
              :title="isLanguagePinned ? t('bookRequests.search.languageDefaultClearHint') : t('bookRequests.search.languageDefaultSetHint')"
              :disabled="savingLanguage"
              @click="toggleLanguageDefault"
            >
              <Pin :size="15" :class="isLanguagePinned ? 'fill-current' : undefined" aria-hidden="true" />
            </button>
          </div>

          <!--
            Collapsed by default: the common path is type, search, press Request, and neither of
            these is needed for it. The summary is what keeps a set preference from disappearing
            along with the panel that holds it.
          -->
          <button
            type="button"
            class="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
            :aria-expanded="optionsOpen"
            aria-controls="request-more-options"
            @click="toggleOptions"
          >
            <SlidersHorizontal :size="13" aria-hidden="true" />
            {{ optionsOpen ? t('bookRequests.search.fewerOptions') : t('bookRequests.search.moreOptions') }}
            <span v-if="!optionsOpen && optionsSummary" class="text-primary">{{ optionsSummary }}</span>
          </button>

          <button
            v-if="showManualSearchOverride"
            type="button"
            class="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none"
            :disabled="freeTextBusy || freeTextDestinationMissing"
            @click="startFreeTextSearch"
          >
            <Search :size="13" aria-hidden="true" />
            {{ t('bookRequests.search.manualSearchAction') }}
          </button>
        </div>

        <div v-show="optionsOpen" id="request-more-options" class="grid gap-3 border-t border-border bg-muted px-3 py-3">
          <p class="text-xs text-muted-foreground">{{ t('bookRequests.search.preferredFormatsHint') }}</p>
          <fieldset v-for="kind in formatKinds" :key="kind" class="grid gap-1.5">
            <legend class="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
              <component :is="mediaIconFor(kind)" v-if="pairMode" :size="12" class="text-muted-foreground" aria-hidden="true" />
              {{ formatLegend(kind) }}
            </legend>
            <div class="mt-0.5 flex flex-wrap gap-1.5">
              <button
                v-for="format in formatsFor(kind)"
                :key="format"
                type="button"
                class="inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                :class="
                  isPreferredFormat(format, kind)
                    ? 'border-primary bg-primary/12 text-primary'
                    : 'border-input bg-card text-muted-foreground hover:text-foreground focus-visible:text-foreground'
                "
                :aria-pressed="isPreferredFormat(format, kind)"
                :aria-label="t('bookRequests.search.formatToggleAria', { format: format.toUpperCase() })"
                @click="togglePreferredFormat(format, kind)"
              >
                {{ format.toUpperCase() }}
              </button>
            </div>
          </fieldset>

          <div class="grid gap-1.5">
            <label for="request-note" class="text-xs font-medium text-foreground">{{ t('bookRequests.search.noteLabel') }}</label>
            <textarea
              id="request-note"
              v-model="note"
              rows="2"
              maxlength="2000"
              class="w-full resize-y rounded-md border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              :placeholder="t('bookRequests.search.notePlaceholder')"
            ></textarea>
          </div>
        </div>
      </div>
    </form>

    <p v-if="pairMode ? pairDestinationsMissing : destinationMissing" class="text-sm text-muted-foreground">
      {{ t('bookRequests.search.libraryRequired') }}
    </p>

    <!-- Said before anything is submitted, so nobody discovers afterwards that a pair became two books. -->
    <p v-else-if="pairLandingHint" class="flex items-center gap-1.5 text-sm text-muted-foreground">
      <BookHeadphones :size="14" class="shrink-0" aria-hidden="true" />
      {{ pairLandingHint }}
    </p>

    <p v-if="isStreaming" role="status" class="sr-only">{{ t('bookRequests.search.searching') }}</p>

    <!--
      One card, on the same edges as the search card above it. The escape hatch is the answer to an
      empty search rather than a second notice about it, so it shares this block instead of adding a
      second one indented to its own left edge.
    -->
    <div
      v-else-if="hasSearched && groups.length === 0"
      role="status"
      class="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:gap-5"
    >
      <div class="min-w-0 flex-1 space-y-0.5">
        <p class="text-sm font-medium text-foreground">{{ t('bookRequests.search.noResultsTitle') }}</p>
        <p class="text-sm text-muted-foreground">{{ noResultsHint }}</p>
        <p v-if="freeTextNotice" class="pt-1 text-sm text-muted-foreground">{{ freeTextNotice }}</p>
      </div>

      <Button
        v-if="showFreeTextOption"
        variant="outline"
        size="sm"
        class="w-full shrink-0 sm:w-auto"
        :disabled="freeTextBusy || freeTextDestinationMissing"
        @click="startFreeTextSearch"
      >
        {{ t('bookRequests.search.freeTextAction') }}
      </Button>
      <Button
        v-else-if="showRequestAnyway"
        variant="outline"
        size="sm"
        class="w-full shrink-0 sm:w-auto"
        :disabled="freeTextBusy || freeTextDestinationMissing"
        @click="requestAnyway"
      >
        {{ t('bookRequests.search.requestAnywayAction') }}
      </Button>
    </div>

    <p v-if="interruptedMessage" role="status" class="text-sm text-muted-foreground">{{ interruptedMessage }}</p>
    <MetadataCacheNotice v-if="showCacheNotice" :summary="cacheSummary" @search-fresh="handleSearchFresh" />
    <div v-else-if="showSearchFresh" class="flex justify-end">
      <SearchFreshButton @search-fresh="handleSearchFresh" />
    </div>

    <!-- One row per work. The records behind it are a footnote on the row, not rows of their own. -->
    <ul v-if="groups.length" class="space-y-2">
      <li
        v-for="group in groups"
        :key="group.key"
        class="flex flex-wrap items-center gap-3.5 rounded-lg border border-border bg-card p-3 transition-colors hover:border-ring/50 motion-reduce:transition-none"
      >
        <RequestPairCover
          v-if="pairMode"
          :ebook-src="group.coverUrl"
          :ebook-fallbacks="group.coverUrls.slice(1)"
          :audio-src="group.audioCoverUrls[0] ?? null"
          :audio-fallbacks="group.audioCoverUrls.slice(1)"
          :source-key="group.key"
          class="h-[74px] w-[50px]"
          :icon-size="18"
          @source-change="handleCoverSourceChange"
        />
        <RequestCover
          v-else
          :src="group.coverUrl"
          :fallback-sources="group.coverUrls.slice(1)"
          :source-key="group.key"
          :media-kind="mediaKind"
          class="h-[74px] w-[50px]"
          :icon-size="18"
          @source-change="handleCoverSourceChange"
        />

        <div class="min-w-0 flex-1 space-y-1">
          <p class="truncate text-[15px] font-semibold text-foreground">{{ group.title }}</p>
          <p v-if="group.authors.length" class="truncate text-sm text-muted-foreground">
            <template v-for="(name, index) in group.authors" :key="name">
              <span v-if="index > 0">, </span>
              <button
                type="button"
                class="inline rounded-sm underline decoration-border underline-offset-2 transition-colors hover:text-foreground hover:decoration-current focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                :title="t('bookRequests.search.searchAuthor', { author: name })"
                :aria-label="t('bookRequests.search.searchAuthor', { author: name })"
                @click="searchAuthor(name, $event)"
              >
                {{ name }}
              </button>
            </template>
          </p>

          <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span class="tabular-nums">{{ group.publishedYear ?? t('bookRequests.search.yearUnknown') }}</span>

            <span class="size-[3px] rounded-full bg-border" aria-hidden="true"></span>
            <span
              class="inline-flex items-center gap-1"
              :title="sourceNames(group)"
              :aria-label="t('bookRequests.search.sourcesLabel', { sources: sourceNames(group) })"
              role="img"
            >
              <span
                v-for="provider in group.providers"
                :key="provider"
                class="inline-flex size-6 items-center justify-center rounded-md border"
                :style="providerSourceStyle(provider)"
                :title="providerLabel(provider)"
                aria-hidden="true"
              >
                <img
                  v-if="providerIconPathSafe(provider) && !failedProviderIcons.has(provider)"
                  :src="providerIconPathSafe(provider) ?? undefined"
                  alt=""
                  class="size-3.5 rounded-[2px] object-contain"
                  loading="lazy"
                  @error="handleProviderIconError(provider)"
                />
                <span v-else class="text-[8px] font-bold leading-none text-foreground">{{ providerFallback(provider) }}</span>
              </span>
            </span>

            <button
              type="button"
              class="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
              :aria-expanded="isMetadataExpanded(group)"
              :aria-controls="`request-metadata-${group.key}`"
              @click="toggleMetadataDetails(group)"
            >
              {{ identifierSummary(group) }}
              <ChevronDown
                :size="12"
                class="transition-transform motion-reduce:transition-none"
                :class="isMetadataExpanded(group) ? 'rotate-180' : ''"
                aria-hidden="true"
              />
            </button>

            <!-- One chip per half, since owning the ebook says nothing about the audiobook. -->
            <template v-if="pairMode">
              <span class="size-[3px] rounded-full bg-border" aria-hidden="true"></span>
              <span
                v-for="kind in BOOK_REQUEST_MEDIA_KINDS"
                :key="kind"
                class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5"
                :class="pairStateClass(group, kind)"
              >
                <component :is="mediaIconFor(kind)" :size="12" aria-hidden="true" />
                <span class="sr-only">{{ pairMediumLabel(kind) }}:</span>
                {{ pairStateLabel(group, kind) }}
              </span>
            </template>
            <template v-else-if="group.availability?.ownedBookId">
              <span class="size-[3px] rounded-full bg-border" aria-hidden="true"></span>
              <span class="inline-flex items-center gap-1 rounded-full border border-success/40 bg-success/10 px-2 py-0.5 text-success">
                <Library :size="12" aria-hidden="true" />
                {{ t('bookRequests.search.alreadyInLibrary') }}
              </span>
            </template>
            <template v-else-if="group.availability?.existingRequestId">
              <span class="size-[3px] rounded-full bg-border" aria-hidden="true"></span>
              <span class="inline-flex items-center gap-1 rounded-full border border-info/40 bg-info/10 px-2 py-0.5 text-info">
                <component :is="group.availability.alreadySubscribed ? Check : Users" :size="12" aria-hidden="true" />
                {{
                  group.availability.alreadySubscribed ? t('bookRequests.search.alreadyRequestedByYou') : t('bookRequests.search.alreadyRequested')
                }}
              </span>
            </template>
          </div>
        </div>

        <Button
          v-if="pairMode"
          size="sm"
          class="shrink-0"
          :variant="pairPlan(group).kind === 'none' ? 'outline' : 'default'"
          :disabled="isPairRequestDisabled(group)"
          @click="requestPairGroup(group)"
        >
          <BookHeadphones v-if="pairPlan(group).kind === 'pair'" :size="14" aria-hidden="true" />
          {{ pairRequestLabel(group) }}
        </Button>

        <div v-else-if="choosesRelease && !isJoinable(group)" class="flex shrink-0 items-center gap-1.5">
          <Popover>
            <PopoverTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="rounded-full text-muted-foreground"
                :aria-label="t('bookRequests.search.identifiers.recommendationHelpLabel')"
              >
                <CircleHelp :size="15" aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" class="w-80 max-w-[calc(100vw-2rem)] space-y-3">
              <div>
                <p class="text-sm font-semibold text-foreground">{{ t('bookRequests.search.identifiers.recommendationTitle') }}</p>
                <p class="mt-1 text-xs text-muted-foreground">{{ recommendedSearchLabel(group) }}</p>
              </div>
              <ol class="list-decimal space-y-1 ps-4 text-xs text-muted-foreground">
                <li>{{ t('bookRequests.search.identifiers.recommendationLanguage') }}</li>
                <li>{{ t('bookRequests.search.identifiers.recommendationAgreement') }}</li>
                <li>{{ t('bookRequests.search.identifiers.recommendationProvider') }}</li>
                <li>{{ t('bookRequests.search.identifiers.recommendationRelevance') }}</li>
                <li>{{ t('bookRequests.search.identifiers.recommendationYear') }}</li>
                <li>{{ t('bookRequests.search.identifiers.recommendationStable') }}</li>
              </ol>
              <p class="text-xs text-muted-foreground">{{ t('bookRequests.search.identifiers.recommendationFallback') }}</p>
            </PopoverContent>
          </Popover>

          <div class="inline-flex rounded-md shadow-xs">
            <Button
              size="sm"
              class="rounded-e-none border-e border-primary-foreground/20"
              :disabled="isRequestDisabled(group)"
              @click="requestGroup(group)"
            >
              {{ t('bookRequests.search.chooseRelease') }}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button
                  size="sm"
                  class="rounded-s-none px-2"
                  :disabled="isRequestDisabled(group)"
                  :aria-label="t('bookRequests.search.identifiers.chooseSearch')"
                >
                  <ChevronDown :size="14" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-80 max-w-[calc(100vw-2rem)]">
                <DropdownMenuLabel>{{ t('bookRequests.search.identifiers.searchByEdition') }}</DropdownMenuLabel>
                <DropdownMenuItem
                  v-for="choice in isbnSearchChoices(group)"
                  :key="choice.isbn"
                  class="items-center gap-3 py-2"
                  @click="requestGroupChoice(group, choice.candidate, choice.isbn)"
                >
                  <span class="min-w-0 flex-1">
                    <span class="block truncate font-mono text-xs text-foreground">{{ choice.isbn }}</span>
                    <span class="block truncate text-xs text-muted-foreground">{{ searchChoiceProviders(choice) }}</span>
                  </span>
                  <span class="flex shrink-0 flex-col items-end text-xs font-medium">
                    <span v-if="isRecommendedChoice(group, choice)" class="text-success">
                      {{ t('bookRequests.search.identifiers.recommended') }}
                    </span>
                    <span class="text-primary">{{ t('bookRequests.search.identifiers.findRelease') }}</span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem class="items-center gap-3 py-2" @click="requestTitleAuthor(group)">
                  <span class="min-w-0 flex-1">
                    <span class="block text-sm text-foreground">{{ t('bookRequests.search.identifiers.withoutIsbn') }}</span>
                    <span class="block truncate text-xs text-muted-foreground">{{ group.title }} · {{ group.authors[0] }}</span>
                  </span>
                  <span class="text-xs font-medium text-primary">{{ t('bookRequests.search.identifiers.findRelease') }}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <Button
          v-else
          size="sm"
          class="shrink-0"
          :variant="isJoinable(group) ? 'outline' : 'default'"
          :disabled="isRequestDisabled(group)"
          @click="requestGroup(group)"
        >
          {{ requestLabel(group) }}
        </Button>

        <div
          v-if="isMetadataExpanded(group)"
          :id="`request-metadata-${group.key}`"
          class="basis-full rounded-lg border border-border bg-muted/30 p-3"
        >
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h3 class="text-xs font-semibold text-foreground">{{ t('bookRequests.search.identifiers.sourcesTitle') }}</h3>
            <p class="text-xs text-muted-foreground">{{ searchScopeText(group) }}</p>
          </div>
          <div class="mt-2 overflow-x-auto">
            <table class="w-full min-w-[40rem] text-start text-xs">
              <thead class="text-muted-foreground">
                <tr class="border-b border-border">
                  <th scope="col" class="px-2 py-1.5 text-start font-medium">{{ t('bookRequests.search.identifiers.provider') }}</th>
                  <th scope="col" class="px-2 py-1.5 text-start font-medium">{{ t('bookRequests.search.identifiers.providerTitle') }}</th>
                  <th scope="col" class="px-2 py-1.5 text-start font-medium">{{ t('bookRequests.search.identifiers.isbn') }}</th>
                  <th scope="col" class="px-2 py-1.5 text-start font-medium">{{ t('bookRequests.search.identifiers.year') }}</th>
                  <th scope="col" class="px-2 py-1.5 text-start font-medium">{{ t('bookRequests.search.identifiers.language') }}</th>
                  <th v-if="choosesRelease && !isJoinable(group) && !pairMode" scope="col" class="px-2 py-1.5 text-end font-medium">
                    {{ t('bookRequests.search.identifiers.action') }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="candidate in group.candidates"
                  :key="`${candidate.provider}:${candidate.providerId}`"
                  class="border-b border-border/60 last:border-0"
                >
                  <td class="px-2 py-2 font-medium text-foreground">{{ candidateProviderLabel(candidate) }}</td>
                  <td class="max-w-72 truncate px-2 py-2 text-foreground" :title="candidateDisplayTitle(candidate)">
                    {{ candidateDisplayTitle(candidate) }}
                  </td>
                  <td class="px-2 py-2 font-mono text-foreground">{{ candidateIsbn(candidate) }}</td>
                  <td class="px-2 py-2 tabular-nums text-muted-foreground">{{ candidateYear(candidate) }}</td>
                  <td class="px-2 py-2 text-muted-foreground">{{ candidateLanguage(candidate) }}</td>
                  <td v-if="choosesRelease && !isJoinable(group) && !pairMode" class="px-2 py-2 text-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      class="h-7"
                      :disabled="isRequestDisabled(group)"
                      @click="requestCandidate(group, candidate)"
                    >
                      {{ t('bookRequests.search.identifiers.findRelease') }}
                    </Button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </li>
    </ul>
  </div>
</template>
