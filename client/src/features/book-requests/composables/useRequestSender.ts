import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { BOOK_REQUEST_MEDIA_KINDS, isBookRequestFulfiller, isGrabbableBookRequestStatus } from '@bookorbit/types'
import type {
  BookRequestItem,
  BookRequestMediaKind,
  BookRequestMetadataSource,
  BookRequestPairSubmitResult,
  BookRequestSubmitResult,
  MetadataCandidate,
  MetadataProviderKey,
  StoredBookRequestMediaKind,
} from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { joinedNarratorText } from '../requestNarrator'
import { pairHalfState, pairSubmission, pairSubmissionLabelKey, type PairHalfState, type PairSubmission } from '../requestPair'
import type { CandidateGroup } from './useCandidateGroups'
import type { RequestForm } from './useRequestForm'
import { submitFailureText, type useRequestSubmission } from './useRequestSubmission'

const MAX_REQUEST_METADATA_SOURCES = 20

/** Where a press leaves the requester. The screen decides how to say it. */
export type RequestOutcome =
  | { kind: 'refused'; message: string }
  /** The request is theirs to fulfil and they choose the release: the picker opens next. */
  | { kind: 'pick'; requestId: number; searchIsbn: string | null | undefined }
  | { kind: 'sent'; message: string; requests: BookRequestItem[] }

/** What the release picker should open searching for: one edition, the title and author alone, or its own choice. */
export function releaseSearchQuery(searchIsbn: string | null | undefined): Record<string, string> {
  if (searchIsbn === undefined) return {}
  return searchIsbn ? { isbn: searchIsbn } : { search: 'title-author' }
}

/**
 * Sends what a form asks for, for one search result or for a title typed by hand, and says what the
 * press would do beforehand: the button's label, and whether anything is missing.
 */
export function useRequestSender(options: {
  submission: ReturnType<typeof useRequestSubmission>
  form: RequestForm
  providerLabel: (provider: MetadataProviderKey) => string
}) {
  const { submission, form, providerLabel } = options
  const { t } = useI18n()
  const { user } = useAuth()

  /** The cover each result actually shows, which is not always the first one offered. */
  const activeCoverUrls = ref<Record<string, string | null>>({})

  function handleCoverSourceChange(payload: { key: string | undefined; src: string | null }) {
    if (!payload.key) return
    activeCoverUrls.value = { ...activeCoverUrls.value, [payload.key]: payload.src }
  }

  function resetCovers() {
    activeCoverUrls.value = {}
  }

  function activeCover(key: string, fallback: string | null): string | null {
    return Object.prototype.hasOwnProperty.call(activeCoverUrls.value, key) ? (activeCoverUrls.value[key] ?? null) : fallback
  }

  function shownCover(group: CandidateGroup): string | null {
    return activeCover(group.key, group.coverUrl)
  }

  function shownAudioCover(group: CandidateGroup): string | null {
    return activeCover(`${group.key}|audio`, group.audioCoverUrls[0] ?? null)
  }

  function refused(): RequestOutcome {
    return { kind: 'refused', message: submitFailureText(submission.lastFailure.value, t) ?? t('bookRequests.search.submitFailed') }
  }

  function isGroupSubmitting(group: CandidateGroup): boolean {
    return group.candidates.some((candidate) => submission.submitting.value === submission.candidateKey(candidate))
  }

  function isJoinable(group: CandidateGroup): boolean {
    return Boolean(group.availability?.existingRequestId) && !group.availability?.alreadySubscribed
  }

  /** Joining a request someone else already made never touches the destination, so it stays open. */
  function isRequestDisabled(group: CandidateGroup): boolean {
    if (isGroupSubmitting(group) || group.availability?.alreadySubscribed) return true
    if (group.availability?.existingRequestId) return false
    return form.destinationMissing.value
  }

  /**
   * Three different actions wear this button. Joining wins over downloading: the work is already
   * claimed, and a self-server who presses it is subscribing, not starting a second download.
   */
  function requestLabel(group: CandidateGroup): string {
    if (isJoinable(group)) return t('bookRequests.search.joinRequest')
    if (form.choosesRelease.value) return t('bookRequests.search.chooseRelease')
    return form.autoApproves.value ? t('bookRequests.search.getAutomatically') : t('bookRequests.search.request')
  }

  const pairLabelMode = computed<'request' | 'get' | 'choose'>(() =>
    form.choosesRelease.value ? 'choose' : form.autoApproves.value ? 'get' : 'request',
  )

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
    if (plan.kind === 'single') return plan.joinBookId === null && plan.state === 'new' && form.pairDestinationMissing(plan.mediaKind)
    return plan.actionable.some((kind) => pairState(group, kind) === 'new' && form.pairDestinationMissing(kind))
  }

  function metadataSources(group: CandidateGroup, selected: MetadataCandidate): BookRequestMetadataSource[] {
    const candidates = [
      selected,
      ...group.candidates.filter((candidate) => candidate.provider !== selected.provider || candidate.providerId !== selected.providerId),
    ].slice(0, MAX_REQUEST_METADATA_SOURCES)

    return candidates.map((candidate) => ({
      providerKey: candidate.provider,
      providerId: candidate.providerId,
      providerLabel: providerLabel(candidate.provider),
      isbn10: candidate.isbn10 ?? null,
      isbn13: candidate.isbn13 ?? null,
    }))
  }

  /** What every request of a work says about it, whichever media it asks for. */
  function workExtras(group: CandidateGroup, candidate: MetadataCandidate, isbn: string | null, openPicker: boolean) {
    return {
      language: form.language.value,
      selfServe: openPicker,
      isbn10: null,
      isbn13: isbn,
      providerKey: candidate.provider,
      providerId: candidate.providerId,
      metadataSources: metadataSources(group, candidate),
      note: trimmedNote(),
    }
  }

  function trimmedNote(): string | null {
    return form.note.value.trim() || null
  }

  function narratorFor(kind: StoredBookRequestMediaKind): string | null {
    return kind === 'audiobook' ? form.askedNarrator.value : null
  }

  /** Where each half of a pair lands and what it prefers, read off the two halves of the form. */
  function pairHalves(group?: CandidateGroup) {
    return {
      ebook: {
        targetLibraryId: form.targetLibraryId.value,
        targetFolderId: form.targetFolderId.value,
        preferredFormats: [...form.preferredFormats.value.ebook],
        ...(group ? { coverUrl: shownCover(group) } : {}),
      },
      audiobook: {
        targetLibraryId: form.audioTargetLibraryId.value,
        targetFolderId: form.audioTargetFolderId.value,
        preferredFormats: [...form.preferredFormats.value.audiobook],
        narrator: narratorFor('audiobook'),
        ...(group ? { coverUrl: shownAudioCover(group) } : {}),
      },
    }
  }

  /** @param joinBookId The book on the shelf this format should join, when it is there in the other one. */
  async function requestGroup(group: CandidateGroup, joinBookId: number | null = null): Promise<RequestOutcome> {
    const choice = group.recommendedIsbnChoice
    return requestEdition(group, choice?.candidate ?? group.candidate, choice?.isbn ?? null, form.choosesRelease.value, joinBookId)
  }

  /** One chosen edition of a work, or the work by title and author alone when `isbn` is null. */
  async function requestEdition(
    group: CandidateGroup,
    candidate: MetadataCandidate,
    isbn: string | null,
    openPicker = true,
    joinBookId: number | null = null,
  ): Promise<RequestOutcome> {
    const result = await submission.submit(candidate, {
      ...workExtras(group, candidate, isbn, openPicker),
      targetLibraryId: form.targetLibraryId.value,
      targetFolderId: form.targetFolderId.value,
      coverUrl: shownCover(group),
      preferredFormats: [...form.preferredFormats.value[form.mediaKind.value]],
      narrator: narratorFor(form.mediaKind.value),
      targetBookId: joinBookId,
    })
    return result ? settled(result, openPicker, isbn, joinBookId) : refused()
  }

  /**
   * A "both" press, sent the way its availability says it should be: as a pair, or as the one
   * format still missing, aimed at the copy already on the shelf so it joins it.
   */
  async function requestPairGroup(group: CandidateGroup): Promise<RequestOutcome | null> {
    const plan = pairPlan(group)
    if (plan.kind === 'none') return null

    const choice = group.recommendedIsbnChoice
    const candidate = choice?.candidate ?? group.candidate
    const isbn = choice?.isbn ?? null
    const openPicker = form.choosesRelease.value
    const work = workExtras(group, candidate, isbn, openPicker)

    if (plan.kind === 'single') {
      const half = pairHalves(group)[plan.mediaKind]
      const result = await submission.submit(candidate, { ...work, ...half, mediaKind: plan.mediaKind, targetBookId: plan.joinBookId })
      return result ? settled(result, openPicker, isbn, plan.joinBookId) : refused()
    }

    const result = await submission.submitPair(candidate, { ...work, coverUrl: shownCover(group), ...pairHalves(group) })
    return result ? pairSettled(result, openPicker, isbn) : refused()
  }

  /**
   * Requests what was typed, with no provider record behind it. A self-fulfiller goes on to pick the
   * release; anyone else leaves it to the approver, or to automation when their requests auto-approve,
   * both of which search the indexers by the same title and author.
   */
  async function requestTyped(work: { title: string; author?: string | null }, selfServe: boolean): Promise<RequestOutcome> {
    const extra = { language: form.language.value, selfServe, note: trimmedNote() }
    if (form.pairMode.value) {
      const pair = await submission.submitPairFreeText(work, { ...extra, ...pairHalves() })
      return pair ? pairSettled(pair, selfServe) : refused()
    }

    const result = await submission.submitFreeText(work, {
      ...extra,
      targetLibraryId: form.targetLibraryId.value,
      targetFolderId: form.targetFolderId.value,
      preferredFormats: [...form.preferredFormats.value[form.mediaKind.value]],
      narrator: narratorFor(form.mediaKind.value),
    })
    return result ? settled(result, selfServe) : refused()
  }

  function isDrivable(request: BookRequestItem): boolean {
    return isBookRequestFulfiller(request, user.value?.id) && isGrabbableBookRequestStatus(request.status)
  }

  /**
   * Where a submitted request leaves you.
   *
   * `subscribed` means the work was already claimed, which is often somebody else's request. It is
   * not always: choosing a release twice folds you into *your own* row, and a self-fulfiller whose
   * submission collides with an undriven request takes that row on rather than queueing behind it.
   * Opening the picker therefore requires both manual intent and a request this person can drive.
   */
  function settled(
    result: BookRequestSubmitResult,
    openPicker: boolean,
    searchIsbn?: string | null,
    joinBookId: number | null = null,
  ): RequestOutcome {
    if (openPicker && isDrivable(result.request)) return { kind: 'pick', requestId: result.request.id, searchIsbn }
    return {
      kind: 'sent',
      message: result.subscribed
        ? (joinedNarratorText(result, narratorFor(result.request.mediaKind), t) ?? t('bookRequests.search.joinedExisting'))
        : t(joinBookId === null ? 'bookRequests.search.submitted' : 'bookRequests.search.pair.submittedJoinsBook'),
      requests: [result.request],
    }
  }

  /**
   * Where a submitted pair leaves you. Somebody choosing their own releases goes straight to the
   * picker for the first half they can drive, whose tabs then carry them to the other.
   */
  function pairSettled(result: BookRequestPairSubmitResult, openPicker: boolean, searchIsbn?: string | null): RequestOutcome {
    const halves = BOOK_REQUEST_MEDIA_KINDS.map((kind) => result[kind])
    const first = openPicker ? halves.find((half) => isDrivable(half.request)) : undefined
    if (first) return { kind: 'pick', requestId: first.request.id, searchIsbn }

    return { kind: 'sent', message: pairSentText(result), requests: halves.map((half) => half.request) }
  }

  function pairSentText({ ebook, audiobook }: BookRequestPairSubmitResult): string {
    const otherNarrator = joinedNarratorText(audiobook, narratorFor('audiobook'), t)
    if (otherNarrator) return otherNarrator
    if (ebook.subscribed && audiobook.subscribed) return t('bookRequests.search.joinedExisting')
    return t(ebook.subscribed || audiobook.subscribed ? 'bookRequests.search.pair.submittedPartlyJoined' : 'bookRequests.search.pair.submitted')
  }

  return {
    handleCoverSourceChange,
    resetCovers,
    isGroupSubmitting,
    isJoinable,
    isRequestDisabled,
    requestLabel,
    pairLabelMode,
    pairAvailabilityOf,
    pairPlan,
    pairState,
    pairRequestLabel,
    isPairRequestDisabled,
    requestGroup,
    requestEdition,
    requestPairGroup,
    requestTyped,
  }
}
