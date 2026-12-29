import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  BOOK_REQUEST_MEDIA_KINDS,
  METADATA_SEARCH_MAX_RESULTS_PER_PROVIDER,
  type BookDetail,
  type BookRequestMediaKind,
  type MetadataProviderKey,
} from '@bookorbit/types'
import { useMetadataSearch } from '@/features/book/composables/useMetadataSearch'
import { api } from '@/lib/api'
import { matchRequestWork, type RequestWork } from '../quickRequest'
import { pairHalfState } from '../requestPair'
import type { RequestChoice } from '../requestSetup'
import { useCandidateGroups, type CandidateGroup } from './useCandidateGroups'
import { useRequestForm } from './useRequestForm'
import { useRequestSender, type RequestOutcome } from './useRequestSender'
import { useRequestSubmission } from './useRequestSubmission'

/** How far along finding the right book is. */
export type QuickRequestStep = 'looking' | 'matched' | 'choosing' | 'nothing'

/**
 * Where the matched book already stands: asked for by somebody else, asked for by this person, on
 * the shelf in this format, on the shelf in the other one (so the new format joins it), or new.
 */
export type QuickRequestStanding = 'new' | 'joinable' | 'following' | 'owned' | 'joins'

/** A book confirmed by this many sites is settled before the slowest site has answered. */
const CONFIRMING_SITES = 2

/**
 * Asking for one known book without leaving the page: the request page's own search, form and
 * submission, run for a title that is already known and settled on the result that matches it.
 */
export function useQuickRequest(work: RequestWork) {
  const { t } = useI18n()
  const metadata = useMetadataSearch()
  const submission = useRequestSubmission({ everyMedium: true })
  const form = useRequestForm(submission)
  const { mediaKind } = submission
  const coverOrder = computed(() => (mediaKind.value === 'audiobook' ? metadata.audioCoverProviderOrder.value : metadata.coverProviderOrder.value))
  const { groups } = useCandidateGroups(
    metadata.filteredResults,
    mediaKind,
    submission.getAvailability,
    coverOrder,
    form.language,
    metadata.resultProviderOrder,
    { enabled: ref(true), audioCoverProviderOrder: metadata.audioCoverProviderOrder },
  )
  const providerLabels = computed(() => new Map(metadata.providers.value.map((provider) => [provider.key, provider.label])))

  function providerLabel(provider: MetadataProviderKey): string {
    return providerLabels.value.get(provider) ?? provider
  }

  const sender = useRequestSender({ submission, form, providerLabel })

  const ready = ref(false)
  const choosing = ref(false)
  /** What a person picked instead. The row itself while it is listed; what it is, once another format brings other rows. */
  const picked = shallowRef<Pick<CandidateGroup, 'key' | 'title' | 'authors'> | null>(null)
  const failure = ref<string | null>(null)
  const sending = ref(false)

  const finished = computed(() => ready.value && metadata.hasSearched.value && !metadata.isStreaming.value)
  const found = computed(() => matchRequestWork(groups.value, work))
  const match = computed(() => {
    const chosen = picked.value
    const group = chosen ? (groups.value.find(({ key }) => key === chosen.key) ?? matchRequestWork(groups.value, chosen).match) : found.value.match
    return group && (chosen || finished.value || group.providers.length >= CONFIRMING_SITES) ? group : null
  })
  const step = computed<QuickRequestStep>(() => {
    if (choosing.value) return 'choosing'
    if (match.value) return 'matched'
    if (!finished.value) return 'looking'
    return groups.value.length > 0 ? 'choosing' : 'nothing'
  })
  /** Sites that have given an answer so far, for the line shown while the rest are asked. */
  const answered = computed<MetadataProviderKey[]>(() => [...new Set(metadata.filteredResults.value.map((candidate) => candidate.provider))])
  const interrupted = computed(() => metadata.interruptedProviders.value.map(({ provider }) => providerLabel(provider)))

  /** What the last search was for, so filling the form in on opening does not search twice. */
  let searchedFor: RequestChoice | null = null

  async function find() {
    searchedFor = form.choice.value
    sender.resetCovers()
    failure.value = null
    choosing.value = false
    await metadata.search({
      title: work.title,
      author: work.authors[0] || undefined,
      ...(form.pairMode.value ? { mediaKinds: [...BOOK_REQUEST_MEDIA_KINDS] } : { mediaKind: mediaKind.value }),
      resultsPerProvider: METADATA_SEARCH_MAX_RESULTS_PER_PROVIDER,
    })
  }

  onMounted(async () => {
    await Promise.all([metadata.loadProviders(), form.load()])
    form.start(work)
    ready.value = true
    await find()
  })

  watch(form.choice, (choice) => {
    if (ready.value && choice !== searchedFor) void find()
  })
  watch(metadata.filteredResults, (results) => {
    if (results.length) submission.annotate(results)
  })
  /** A refusal describes what was sent, so changing what would be sent clears it. */
  watch([form.targetLibraryId, form.audioTargetLibraryId, form.language], () => {
    failure.value = null
  })

  function change() {
    choosing.value = true
  }

  function pick(group: CandidateGroup) {
    picked.value = { key: group.key, title: group.title, authors: group.authors }
    choosing.value = false
    failure.value = null
  }

  const standing = computed<QuickRequestStanding>(() => {
    const group = match.value
    if (!group) return 'new'
    if (form.pairMode.value) {
      const plan = sender.pairPlan(group)
      if (plan.kind === 'none') return plan.reason === 'owned' ? 'owned' : 'following'
      if (plan.kind === 'single') return plan.joinBookId === null ? plan.state : 'joins'
      return plan.actionable.every((kind) => sender.pairState(group, kind) === 'joinable') ? 'joinable' : 'new'
    }
    const state = sender.pairState(group, mediaKind.value)
    return state === 'new' && joinBookId.value !== null ? 'joins' : state
  })

  /** The book on the shelf a single format would join: the same work in the other medium. */
  const joinBookId = computed<number | null>(() => {
    const availability = match.value?.pairAvailability
    if (!availability) return null
    if (form.pairMode.value) {
      const plan = sender.pairPlan(match.value!)
      return plan.kind === 'single' ? plan.joinBookId : null
    }
    const other = mediaKind.value === 'ebook' ? 'audiobook' : 'ebook'
    return availability[mediaKind.value]?.ownedBookId ? null : (availability[other]?.ownedBookId ?? null)
  })
  const ownedKinds = computed<BookRequestMediaKind[]>(() =>
    BOOK_REQUEST_MEDIA_KINDS.filter((kind) => pairHalfState(match.value?.pairAvailability?.[kind] ?? null) === 'owned'),
  )

  /** Read only when a request would join a book, to say which library that book is in. */
  const joinedLibrary = shallowRef<{ id: number; name: string } | null>(null)
  watch(joinBookId, async (bookId) => {
    joinedLibrary.value = null
    if (bookId === null) return
    try {
      const response = await api(`/api/v1/books/${bookId}`)
      if (!response.ok) return
      const book = (await response.json()) as BookDetail
      if (joinBookId.value === bookId) joinedLibrary.value = { id: book.libraryId, name: book.libraryName }
    } catch {
      // The card still says the new format joins the book; only the library's name is missing.
    }
  })

  const needsDestination = computed(() => standing.value === 'new' && form.anyDestinationMissing.value)
  const canSend = computed(() => {
    if (!ready.value || sending.value || needsDestination.value) return false
    if (step.value === 'nothing') return true
    return match.value !== null && standing.value !== 'following'
  })

  const MEDIUM_LABELS = { ebook: 'Ebook', audiobook: 'Audiobook', pair: 'Both' } as const

  /** Always names the format, since the format can change without the person touching it. */
  const label = computed(() => {
    if (step.value === 'nothing')
      return t(form.choosesRelease.value ? 'bookRequests.search.freeTextAction' : 'bookRequests.search.requestAnywayAction')
    if (standing.value === 'joinable') return t('bookRequests.search.joinRequest')
    if (form.choosesRelease.value) return t('bookRequests.search.chooseRelease')
    return t(`bookRequests.search.pair.${form.autoApproves.value ? 'get' : 'request'}${MEDIUM_LABELS[missingHalf.value ?? form.choice.value]}`)
  })
  /** The half of a pair still to ask for, when the other is on the shelf or on its way. */
  const missingHalf = computed<BookRequestMediaKind | null>(() => {
    if (!form.pairMode.value || !match.value) return null
    const plan = sender.pairPlan(match.value)
    if (plan.kind === 'single') return plan.mediaKind
    return plan.kind === 'pair' && plan.actionable.length === 1 ? plan.actionable[0]! : null
  })

  async function send(): Promise<RequestOutcome | null> {
    if (!canSend.value) return null
    const group = match.value
    sending.value = true
    failure.value = null
    try {
      const outcome = !group
        ? await sender.requestTyped({ title: work.title, author: work.authors[0] }, form.choosesRelease.value)
        : form.pairMode.value
          ? await sender.requestPairGroup(group)
          : await sender.requestGroup(group, joinBookId.value)
      if (outcome?.kind === 'refused') failure.value = outcome.message
      return outcome
    } finally {
      sending.value = false
    }
  }

  return {
    form,
    ready,
    step,
    match,
    choices: computed(() => found.value.choices),
    sharedTitle: computed(() => found.value.sharedTitle),
    /** Whether the list is open because somebody asked to change the match, rather than because there is none. */
    changing: choosing,
    answered,
    interrupted,
    providerLabel,
    change,
    pick,
    standing,
    ownedKinds,
    joinedLibrary,
    needsDestination,
    canSend,
    label,
    sending,
    failure,
    send,
    handleCoverSourceChange: sender.handleCoverSourceChange,
  }
}
