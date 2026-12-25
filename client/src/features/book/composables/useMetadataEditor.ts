import { computed, reactive, readonly, ref } from 'vue'
import { api } from '@/lib/api'
import { readApiErrorDetail } from '@/lib/api-error'
import {
  generateSortTitle,
  isKnownMetadataProviderKey,
  sortRulesLanguageWithRules,
  type SortTextSource,
  type BookCommunityRating,
  type BookDetail,
  type BookMetadataLockField,
  type BookMetadataSaveResult,
  type CustomMetadataBookValue,
  type CustomMetadataBookValueInput,
  type IssueDate,
  type SeriesIndex,
  type SeriesKind,
  type SeriesUnit,
} from '@bookorbit/types'
import { hasAudioFile, hasReadAlongFile } from '@/features/book/lib/file-capabilities'
import { issueDateOf } from '@/features/series/lib/issue-date-input'

export type EditableSeriesMembership = {
  seriesName: string
  seriesIndex: string | null
  /** The last number of a double issue, the 8 of "7-8". Only for the magazine the book is first in. */
  seriesIndexEnd?: SeriesIndex | null
  /** Series-level: saving it changes the total for every book in the series and every user. */
  expectedBookCount: number | null
  /**
   * Volume, chapter or issue, null for none. Left undefined where nothing edits it, such as bulk
   * edit, so the payload omits it and the server keeps each book's saved unit.
   */
  unit?: SeriesUnit | null
  /**
   * The volume a chapter or issue belongs to, its run. Undefined wherever `unit` is, so the server
   * keeps the saved one; a volume or a book with no unit never keeps one.
   */
  volumeIndex?: SeriesIndex | null
  /** A magazine or a series of books. Undefined where a person has said neither, so the server goes by the name. */
  kind?: SeriesKind
}

const ROOT_FIELDS = [
  'title',
  'subtitle',
  'description',
  'publisher',
  'publishedDate',
  'publishedYear',
  'editionName',
  'originalPublishedYear',
  'language',
  'pageCount',
  'isbn10',
  'isbn13',
  'rating',
  'authors',
  'genres',
  'tags',
  'googleBooksId',
  'goodreadsId',
  'amazonId',
  'hardcoverId',
  'hardcoverEditionId',
  'openLibraryId',
  'itunesId',
  'audibleId',
  'librofmId',
  'koboId',
  'comicvineId',
  'ranobedbId',
  'lubimyczytacId',
  'aladinId',
] as const

const COMIC_FIELDS = {
  issueNumber: 'comicIssueNumber',
  volumeName: 'comicVolumeName',
  storyArcs: 'comicStoryArcs',
  pencillers: 'comicPencillers',
  inkers: 'comicInkers',
  colorists: 'comicColorists',
  letterers: 'comicLetterers',
  coverArtists: 'comicCoverArtists',
  characters: 'comicCharacters',
  teams: 'comicTeams',
  locations: 'comicLocations',
} as const

const AUDIO_FIELDS = {
  narrators: 'narrators',
  durationSeconds: 'durationSeconds',
  abridged: 'abridged',
} as const

function normalizePageCount(value: number | null): number | null {
  return typeof value === 'number' && value > 0 ? value : null
}

export function normalizeSeriesMemberships(values: readonly EditableSeriesMembership[]): EditableSeriesMembership[] {
  const seen = new Set<string>()
  const out: EditableSeriesMembership[] = []
  for (const value of values) {
    const seriesName = value.seriesName.trim()
    if (!seriesName) continue
    const key = seriesName.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      seriesName,
      seriesIndex: value.seriesIndex ?? null,
      expectedBookCount: value.expectedBookCount ?? null,
      ...(value.kind ? { kind: value.kind } : {}),
      ...(value.kind === 'periodical' && value.seriesIndexEnd !== undefined ? { seriesIndexEnd: value.seriesIndexEnd } : {}),
      ...(value.unit !== undefined ? { unit: value.unit } : {}),
      ...(value.volumeIndex !== undefined ? { volumeIndex: value.unit === 'chapter' || value.unit === 'issue' ? value.volumeIndex : null } : {}),
    })
  }
  return out
}

function seriesMembershipsFromBook(book: BookDetail): EditableSeriesMembership[] {
  const memberships = book.seriesMemberships ?? []
  if (memberships.length > 0) {
    return normalizeSeriesMemberships(
      memberships.map((membership, index) => ({
        seriesName: membership.seriesName,
        seriesIndex: membership.seriesIndex,
        expectedBookCount: membership.expectedBookCount ?? null,
        unit: membership.unit ?? null,
        volumeIndex: membership.volumeIndex ?? null,
        ...(membership.kind === 'periodical' ? { kind: membership.kind } : {}),
        ...(index === 0 && book.issue ? { seriesIndexEnd: book.issue.numberEnd } : {}),
      })),
    )
  }
  return book.seriesName
    ? [{ seriesName: book.seriesName, seriesIndex: book.seriesIndex, expectedBookCount: null, unit: null, volumeIndex: null }]
    : []
}

function changedCustomMetadataPayload(
  currentValues: readonly CustomMetadataBookValue[],
  previousValues: readonly CustomMetadataBookValue[],
): CustomMetadataBookValueInput[] {
  const previousByFieldId = new Map(previousValues.map((field) => [field.fieldId, field.value]))
  return currentValues
    .filter((field) => JSON.stringify(field.value) !== JSON.stringify(previousByFieldId.get(field.fieldId)))
    .map((field) => ({ fieldId: field.fieldId, value: field.value }))
}

/**
 * A failed save, kept structured rather than pre-rendered: `detail` is the server's own English
 * description of what it rejected, which no catalog can translate, while everything else has to
 * resolve to a translated message in the component.
 */
export type MetadataSaveFailure = {
  /** Server-supplied description, or null when the response carried none. */
  detail: string | null
  /** HTTP status, or null when the request failed before producing a response. */
  status: number | null
}

/** The ids of external providers on a book: every key of `providerIds` without an id field of its own. */
function externalIdsFromBook(book: BookDetail): Record<string, string> {
  return Object.fromEntries(
    Object.entries(book.providerIds).filter(
      (entry): entry is [string, string] => !isKnownMetadataProviderKey(entry[0]) && typeof entry[1] === 'string' && entry[1] !== '',
    ),
  )
}

/** Only what changed: a new or edited id as itself, a removed or emptied one as null. */
function changedExternalProviderIds(current: Record<string, string>, previous: Record<string, string>): Record<string, string | null> | null {
  const changes: Record<string, string | null> = {}
  for (const key of new Set([...Object.keys(current), ...Object.keys(previous)])) {
    const next = current[key]?.trim() ?? ''
    if (next === (previous[key] ?? '')) continue
    changes[key] = next || null
  }
  return Object.keys(changes).length > 0 ? changes : null
}

export function useMetadataEditor() {
  const saving = ref(false)
  const error = ref<MetadataSaveFailure | null>(null)

  const form = reactive({
    title: null as string | null,
    sortTitleOverride: undefined as string | null | undefined,
    subtitle: null as string | null,
    description: null as string | null,
    publisher: null as string | null,
    publishedDate: null as string | null,
    publishedYear: null as number | null,
    issueDate: null as IssueDate | null,
    editionName: null as string | null,
    originalPublishedYear: null as number | null,
    language: null as string | null,
    pageCount: null as number | null,
    communityRatings: [] as BookCommunityRating[],
    seriesName: null as string | null,
    seriesIndex: null as string | null,
    seriesMemberships: [] as EditableSeriesMembership[],
    isbn10: null as string | null,
    isbn13: null as string | null,
    rating: null as number | null,
    authors: [] as string[],
    genres: [] as string[],
    tags: [] as string[],
    narrators: [] as string[],
    durationSeconds: null as number | null,
    abridged: false as boolean,
    googleBooksId: null as string | null,
    goodreadsId: null as string | null,
    amazonId: null as string | null,
    hardcoverId: null as string | null,
    hardcoverEditionId: null as string | null,
    openLibraryId: null as string | null,
    itunesId: null as string | null,
    audibleId: null as string | null,
    librofmId: null as string | null,
    koboId: null as string | null,
    comicvineId: null as string | null,
    ranobedbId: null as string | null,
    lubimyczytacId: null as string | null,
    aladinId: null as string | null,
    /** External providers' ids, keyed by provider. An empty string clears one on save. */
    externalProviderIds: {} as Record<string, string>,
    externalProviderLinks: {} as Record<string, string>,
    comicIssueNumber: null as string | null,
    comicVolumeName: null as string | null,
    comicStoryArcs: [] as string[],
    comicPencillers: [] as string[],
    comicInkers: [] as string[],
    comicColorists: [] as string[],
    comicLetterers: [] as string[],
    comicCoverArtists: [] as string[],
    comicCharacters: [] as string[],
    comicTeams: [] as string[],
    comicLocations: [] as string[],
    customMetadata: [] as CustomMetadataBookValue[],
  })

  const savedSort = ref<{
    text: string | null
    source: SortTextSource
    language: string | null
    title: string | null
    bookLanguage: string | null
  } | null>(null)
  const sortTitle = computed(() => {
    const saved = savedSort.value
    const override = form.sortTitleOverride
    if (typeof override === 'string') return { text: override, source: override.trim() ? 'manual' : 'auto', language: null } as const
    if (override === undefined && saved) {
      const sameTitle = form.title === saved.title
      if (saved.source === 'manual' || (saved.source === 'embedded' && sameTitle) || (sameTitle && form.language === saved.bookLanguage)) {
        return saved
      }
    }
    return { text: generateSortTitle(form.title, form.language), source: 'auto', language: sortRulesLanguageWithRules(form.language) } as const
  })

  function editSortTitle(event: Event) {
    form.sortTitleOverride = (event.target as HTMLInputElement).value
  }

  function resetSortTitle() {
    form.sortTitleOverride = savedSort.value?.source === 'auto' ? undefined : null
  }

  const snapshot = ref(JSON.stringify(form))
  const includeAudioMetadata = ref(false)
  const includeNarrators = ref(false)
  /** A magazine issue has one date, as exact as it is known, in place of a day and a year. */
  const isIssue = ref(false)
  let loadedBookId: number | null = null

  const isDirty = computed(() => JSON.stringify(form) !== snapshot.value)

  function load(book: BookDetail) {
    form.title = book.title
    form.sortTitleOverride = undefined
    savedSort.value = book.sortTitleSource
      ? {
          text: book.sortTitle ?? null,
          source: book.sortTitleSource,
          language: book.sortTitleLanguage ?? null,
          title: book.title,
          bookLanguage: book.language,
        }
      : null
    form.subtitle = book.subtitle
    form.description = book.description
    form.publisher = book.publisher
    form.publishedDate = book.publishedDate
    form.publishedYear = book.publishedYear
    form.issueDate = book.issue ? issueDateOf(book.issue) : null
    form.editionName = book.editionName ?? null
    form.originalPublishedYear = book.originalPublishedYear ?? null
    form.language = book.language
    form.pageCount = book.pageCount
    form.communityRatings = [...book.communityRatings]
    form.seriesName = book.seriesName
    form.seriesIndex = book.seriesIndex
    form.seriesMemberships = seriesMembershipsFromBook(book)
    form.isbn10 = book.isbn10
    form.isbn13 = book.isbn13
    form.rating = book.rating ?? null
    form.authors = book.authors.map((a) => a.name)
    form.genres = [...book.genres]
    form.tags = [...book.tags]
    form.narrators = book.audioMetadata?.narrators?.map((n) => n.name) ?? []
    form.durationSeconds = book.audioMetadata?.durationSeconds ?? null
    form.abridged = book.audioMetadata?.abridged ?? false
    form.googleBooksId = book.providerIds.google ?? null
    form.goodreadsId = book.providerIds.goodreads ?? null
    form.amazonId = book.providerIds.amazon ?? null
    form.hardcoverId = book.providerIds.hardcover ?? null
    form.hardcoverEditionId = book.hardcoverEditionId
    form.openLibraryId = book.providerIds.openLibrary ?? null
    form.itunesId = book.providerIds.itunes ?? null
    form.audibleId = book.providerIds.audible ?? null
    form.librofmId = book.providerIds.librofm ?? null
    form.koboId = book.providerIds.kobo ?? null
    form.comicvineId = book.providerIds.comicvine ?? null
    form.ranobedbId = book.providerIds.ranobedb ?? null
    form.lubimyczytacId = book.providerIds.lubimyczytac ?? null
    form.aladinId = book.providerIds.aladin ?? null
    form.externalProviderIds = externalIdsFromBook(book)
    form.externalProviderLinks = Object.fromEntries(
      Object.entries(book.providerLinks ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    )
    const cm = book.comicMetadata
    form.comicIssueNumber = cm?.issueNumber ?? null
    form.comicVolumeName = cm?.volumeName ?? null
    form.comicStoryArcs = cm?.storyArcs ?? []
    form.comicPencillers = cm?.pencillers ?? []
    form.comicInkers = cm?.inkers ?? []
    form.comicColorists = cm?.colorists ?? []
    form.comicLetterers = cm?.letterers ?? []
    form.comicCoverArtists = cm?.coverArtists ?? []
    form.comicCharacters = cm?.characters ?? []
    form.comicTeams = cm?.teams ?? []
    form.comicLocations = cm?.locations ?? []
    form.customMetadata = (book.customMetadata ?? []).map((field) => ({ ...field }))
    isIssue.value = Boolean(book.issue)
    includeAudioMetadata.value = hasAudioFile(book.files)
    includeNarrators.value = includeAudioMetadata.value || hasReadAlongFile(book.files) || (book.audioMetadata?.narrators.length ?? 0) > 0
    snapshot.value = JSON.stringify(form)
    loadedBookId = book.id
    error.value = null
  }

  function syncFromBook(book: BookDetail): boolean {
    if (loadedBookId === book.id && (saving.value || isDirty.value)) return false
    load(book)
    return true
  }

  function reset() {
    const s = JSON.parse(snapshot.value)
    Object.assign(form, { sortTitleOverride: undefined }, s)
    error.value = null
  }

  function buildPayload() {
    const previous = JSON.parse(snapshot.value) as typeof form
    const payload: Record<string, unknown> = {}

    for (const field of ROOT_FIELDS) {
      if (isIssue.value && (field === 'publishedDate' || field === 'publishedYear')) continue
      const current = field === 'pageCount' ? normalizePageCount(form.pageCount) : form[field]
      if (JSON.stringify(current) !== JSON.stringify(previous[field])) {
        payload[field] = current
      }
    }

    if (form.sortTitleOverride !== undefined) payload.sortTitle = form.sortTitleOverride?.trim() || null

    if (isIssue.value && JSON.stringify(form.issueDate) !== JSON.stringify(previous.issueDate)) payload.issueDate = form.issueDate

    const currentSeriesMemberships = normalizeSeriesMemberships(form.seriesMemberships)
    const previousSeriesMemberships = normalizeSeriesMemberships(previous.seriesMemberships)
    if (JSON.stringify(currentSeriesMemberships) !== JSON.stringify(previousSeriesMemberships)) {
      payload.seriesMemberships = currentSeriesMemberships
    }

    const currentCommunityRatings = form.communityRatings.map(({ provider, rating, ratingCount }) => ({ provider, rating, ratingCount }))
    const previousCommunityRatings = previous.communityRatings.map(({ provider, rating, ratingCount }) => ({ provider, rating, ratingCount }))
    if (JSON.stringify(currentCommunityRatings) !== JSON.stringify(previousCommunityRatings)) {
      payload.communityRatings = currentCommunityRatings
    }

    const comicMetadata: Record<string, unknown> = {}
    for (const [payloadKey, formKey] of Object.entries(COMIC_FIELDS)) {
      const value = form[formKey]
      if (JSON.stringify(value) !== JSON.stringify(previous[formKey])) {
        comicMetadata[payloadKey] = value === '' ? null : value
      }
    }
    if (Object.keys(comicMetadata).length > 0) {
      payload.comicMetadata = comicMetadata
    }

    const audioMetadata: Record<string, unknown> = {}
    for (const [payloadKey, formKey] of Object.entries(AUDIO_FIELDS)) {
      const included = formKey === 'narrators' ? includeNarrators.value : includeAudioMetadata.value
      if (included && JSON.stringify(form[formKey]) !== JSON.stringify(previous[formKey])) {
        audioMetadata[payloadKey] = form[formKey]
      }
    }
    if (Object.keys(audioMetadata).length > 0) {
      payload.audioMetadata = audioMetadata
    }

    const externalIds = changedExternalProviderIds(form.externalProviderIds, previous.externalProviderIds)
    if (externalIds) {
      payload.externalProviderIds = externalIds
      const links = Object.fromEntries(
        Object.keys(externalIds).flatMap((key) => (form.externalProviderLinks[key] ? [[key, form.externalProviderLinks[key]]] : [])),
      )
      if (Object.keys(links).length > 0) payload.externalProviderLinks = links
    }

    const customMetadata = changedCustomMetadataPayload(form.customMetadata, previous.customMetadata)
    if (customMetadata.length > 0) {
      payload.customMetadata = customMetadata
    }
    return payload
  }

  function normalizeSaveResult(data: BookDetail | BookMetadataSaveResult): BookMetadataSaveResult {
    if ('book' in data && 'libraryAutoWriteEnabled' in data) {
      return data
    }
    return { book: data, write: null, libraryAutoWriteEnabled: false }
  }

  async function save(bookId: number, lockedFields: readonly BookMetadataLockField[]): Promise<BookMetadataSaveResult | null> {
    saving.value = true
    error.value = null
    try {
      const metadata = buildPayload()
      const submittedSnapshot = JSON.stringify(form)
      const shouldSyncFileWrite = Object.keys(metadata).some((field) => field !== 'sortTitle')
      const res = await api(`/api/v1/books/${bookId}/metadata-and-locks${shouldSyncFileWrite ? '?syncFileWrite=true' : ''}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metadata, lockedFields }),
      })
      if (!res.ok) {
        error.value = { detail: await readApiErrorDetail(res), status: res.status }
        return null
      }
      const updated = normalizeSaveResult((await res.json()) as BookDetail | BookMetadataSaveResult)
      if (JSON.stringify(form) === submittedSnapshot) {
        load(updated.book)
      } else {
        snapshot.value = submittedSnapshot
      }
      return updated
    } catch {
      error.value = { detail: null, status: null }
      return null
    } finally {
      saving.value = false
    }
  }

  return {
    form,
    sortTitle,
    supportsSortTitle: computed(() => savedSort.value !== null),
    editSortTitle,
    resetSortTitle,
    saving,
    error,
    isDirty,
    includeAudioMetadata: readonly(includeAudioMetadata),
    includeNarrators: readonly(includeNarrators),
    isIssue: readonly(isIssue),
    load,
    syncFromBook,
    reset,
    save,
  }
}
