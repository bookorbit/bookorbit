import { ref } from 'vue'
import {
  BOOK_REQUEST_MEDIA_KINDS,
  BOOK_REQUEST_SETUP_MEDIA,
  DEFAULT_BOOK_REQUEST_PREFERENCES,
  emptyResolvedRequestDestinations,
  NO_REQUEST_DESTINATION,
  NO_RESOLVED_REQUEST_DESTINATION,
  REQUEST_LANGUAGE_CODES,
  toRequestLanguage,
  type BookRequestLibrarySetup,
  type BookRequestMediaKind,
  type BookRequestPreferences,
  type RequestDestination,
  type ResolvedRequestDestination,
  type ResolvedRequestDestinations,
  type UpdateBookRequestPreferences,
} from '@bookorbit/types'
import { api } from '@/lib/api'
import { formatLanguageName } from '@/i18n/formatters'

const PREFERENCES_ENDPOINT = '/api/v1/user-preferences/book-requests'
const DEFAULTS_ENDPOINT = '/api/v1/book-requests/default-destinations'

const destinations = ref<ResolvedRequestDestinations>(emptyResolvedRequestDestinations())
const defaultLanguage = ref<string | null>(DEFAULT_BOOK_REQUEST_PREFERENCES.defaultLanguage)
const librarySetups = ref<BookRequestLibrarySetup[]>(DEFAULT_BOOK_REQUEST_PREFERENCES.librarySetups)
const isSaving = ref(false)

let hasLoadedDefaults = false
let inFlightDefaults: Promise<boolean> | null = null
let hasLoadedPreferences = false
let inFlightPreferences: Promise<boolean> | null = null

interface DestinationLibrary {
  id: number
  folders: { id: number }[]
}

function normalizeId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

/** A code the matcher does not know is a filter nothing satisfies, so it is dropped rather than kept. */
function normalizeLanguageCode(value: unknown): string | null {
  return typeof value === 'string' ? toRequestLanguage(value) : null
}

/** A setup naming a medium this client does not know is left alone on the server and never applied here. */
function normalizeSetups(value: unknown): BookRequestLibrarySetup[] {
  if (!Array.isArray(value)) return []
  return (value as BookRequestLibrarySetup[]).filter(
    (setup) => normalizeId(setup?.libraryId) !== null && (BOOK_REQUEST_SETUP_MEDIA as readonly string[]).includes(setup.media),
  )
}

/** Signing out ends what one person saved, so the next one on this device starts from their own. */
export function resetRequestPreferences(): void {
  hasLoadedPreferences = false
  inFlightPreferences = null
  hasLoadedDefaults = false
  inFlightDefaults = null
  destinations.value = emptyResolvedRequestDestinations()
  defaultLanguage.value = DEFAULT_BOOK_REQUEST_PREFERENCES.defaultLanguage
  librarySetups.value = []
}

/**
 * The folder a request starts on once a library is chosen: the folder the instance default names
 * when this is the library that default points at, and the library's first folder otherwise.
 *
 * Starting on the first folder regardless sent every request filed through an untouched form into
 * whichever folder the library lists first, even when the operator had picked another one. A folder
 * the default names that this library does not list is ignored, so a stale default cannot select
 * something the picker cannot show.
 */
export function startingFolderId(
  libraries: readonly DestinationLibrary[],
  libraryId: number | null,
  instanceDefault: ResolvedRequestDestination,
): number | null {
  if (libraryId === null) return null
  const folders = libraries.find((library) => library.id === libraryId)?.folders ?? []
  const preferredId = instanceDefault.libraryId === libraryId ? instanceDefault.folderId : null
  return folders.find((folder) => folder.id === preferredId)?.id ?? folders[0]?.id ?? null
}

/**
 * The server already checked that these still name something; this only settles the shape, so a
 * malformed body reads as "no default" rather than as a destination made of undefined.
 */
function normalizeDestinations(value: Partial<ResolvedRequestDestinations> | undefined): ResolvedRequestDestinations {
  const next = emptyResolvedRequestDestinations()
  for (const mediaKind of BOOK_REQUEST_MEDIA_KINDS) {
    const libraryId = normalizeId(value?.[mediaKind]?.libraryId)
    if (libraryId === null) continue
    const libraryName = value?.[mediaKind]?.libraryName
    next[mediaKind] = {
      libraryId,
      libraryName: typeof libraryName === 'string' ? libraryName : null,
      folderId: normalizeId(value?.[mediaKind]?.folderId),
    }
  }
  return next
}

async function fetchDefaults(): Promise<boolean> {
  try {
    const response = await api(DEFAULTS_ENDPOINT)
    if (!response.ok) return false

    destinations.value = normalizeDestinations((await response.json()) as Partial<ResolvedRequestDestinations>)
    hasLoadedDefaults = true
    return true
  } catch {
    return false
  }
}

async function fetchPreferences(): Promise<boolean> {
  try {
    const response = await api(PREFERENCES_ENDPOINT)
    if (!response.ok) return false

    const body = (await response.json()) as { settings?: Partial<BookRequestPreferences> }
    defaultLanguage.value = normalizeLanguageCode(body.settings?.defaultLanguage)
    librarySetups.value = normalizeSetups(body.settings?.librarySetups)
    hasLoadedPreferences = true
    return true
  } catch {
    return false
  }
}

/** Shown at once and sent as just the fields that changed, so the server keeps the rest. */
async function persist(settings: UpdateBookRequestPreferences): Promise<boolean> {
  const previous: BookRequestPreferences = { defaultLanguage: defaultLanguage.value, librarySetups: librarySetups.value }
  show({ ...previous, ...settings })
  isSaving.value = true

  try {
    const response = await api(PREFERENCES_ENDPOINT, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings } satisfies { settings: UpdateBookRequestPreferences }),
    })
    if (!response.ok) {
      show(previous)
      return false
    }
    return true
  } catch {
    show(previous)
    return false
  } finally {
    isSaving.value = false
  }
}

function show(settings: BookRequestPreferences): void {
  defaultLanguage.value = settings.defaultLanguage
  librarySetups.value = settings.librarySetups
}

/** One fetch answers for both the language and the library setups. */
function loadPreferences(): Promise<boolean> {
  if (hasLoadedPreferences) return Promise.resolve(true)
  inFlightPreferences ??= fetchPreferences().finally(() => {
    inFlightPreferences = null
  })
  return inFlightPreferences
}

/**
 * Where a request of each medium lands when nobody picks anywhere: the operator's instance
 * default, resolved server-side and read here only so the form can say so.
 *
 * Read-only, and no longer a per-user pin. The pin answered the same question one person at a
 * time, so every requester had to find it, and two mechanisms with an invisible precedence rule
 * between them was worse than one. Keying it on the medium made it worse still: a pin whose state
 * flips when you touch the segmented control beside it is not a control anyone can trust.
 */
export function useRequestDestinationDefault() {
  async function load(): Promise<boolean> {
    if (hasLoadedDefaults) return true
    inFlightDefaults ??= fetchDefaults().finally(() => {
      inFlightDefaults = null
    })
    return inFlightDefaults
  }

  function defaultFor(mediaKind: BookRequestMediaKind): ResolvedRequestDestination {
    return destinations.value[mediaKind] ?? NO_RESOLVED_REQUEST_DESTINATION
  }

  /**
   * Where a destination picker starts: what the request already carries, then the only library
   * there is when there is no choice.
   *
   * The instance default is deliberately not selected here. It can name a library this user
   * cannot browse, so it must not become the value of a select they are expected to read and
   * change; it is shown as the placeholder instead, and applied by the server when nothing was
   * picked.
   *
   * A folder the request does not carry starts on the default's folder for `mediaKind` when the
   * resolved library is the default's library, and on the library's first folder otherwise.
   */
  function resolveDestination(
    libraries: readonly DestinationLibrary[],
    carried: RequestDestination = NO_REQUEST_DESTINATION,
    mediaKind?: BookRequestMediaKind,
  ): RequestDestination {
    const onlyLibraryId = libraries.length === 1 ? (libraries[0]?.id ?? null) : null
    const libraryId = carried.libraryId ?? onlyLibraryId
    const instanceDefault = mediaKind ? defaultFor(mediaKind) : NO_RESOLVED_REQUEST_DESTINATION

    return { libraryId, folderId: carried.folderId ?? startingFolderId(libraries, libraryId, instanceDefault) }
  }

  return { destinations, load, defaultFor, resolveDestination }
}

/** The language a new request asks for: a reading language has no instance-level answer, so it is each person's own. */
export function useRequestLanguageDefault() {
  function setDefault(language: string | null): Promise<boolean> {
    return persist({ defaultLanguage: normalizeLanguageCode(language) })
  }

  /**
   * What a new request should ask for: the pinned language, then whatever fallback the caller
   * offers, which is the reader's own interface language.
   *
   * Deliberately not the language of the edition being requested. Taking that is exactly what
   * turned a request for a book into a request for a translation nobody chose.
   */
  function resolveLanguage(fallback: string | null | undefined): string | null {
    return defaultLanguage.value ?? normalizeLanguageCode(fallback)
  }

  return { defaultLanguage, isSaving, load: loadPreferences, setDefault, resolveLanguage }
}

/**
 * What this person asks for per library. Loaded with the language above, which every request form
 * already reads before it opens.
 */
export function useRequestLibrarySetups() {
  function setupFor(libraryId: number | null): BookRequestLibrarySetup | null {
    return librarySetups.value.find((setup) => setup.libraryId === libraryId) ?? null
  }

  /**
   * The list is saved whole, so it is read again first: a setup saved in another tab or on a phone
   * since this page opened must not be dropped by saving a different one here.
   */
  async function replace(libraryId: number, next: BookRequestLibrarySetup | null): Promise<boolean> {
    if (!(await fetchPreferences())) return false
    const others = librarySetups.value.filter((setup) => setup.libraryId !== libraryId)
    return persist({ librarySetups: next ? [...others, next] : others })
  }

  return {
    librarySetups,
    isSaving,
    load: loadPreferences,
    setupFor,
    saveSetup: (setup: BookRequestLibrarySetup) => replace(setup.libraryId, setup),
    forgetSetup: (libraryId: number) => replace(libraryId, null),
  }
}

/**
 * The languages a request may ask for, named in the reader's own language and sorted by that name
 * rather than by code, so the list reads in their alphabet instead of English's.
 *
 * Only codes the release matcher can compare, so nothing offered here can silently match nothing.
 */
export function requestLanguageOptions(locale: string): { code: string; name: string }[] {
  return REQUEST_LANGUAGE_CODES.map((code) => ({ code, name: formatLanguageName(code) })).sort((a, b) => a.name.localeCompare(b.name, locale))
}
