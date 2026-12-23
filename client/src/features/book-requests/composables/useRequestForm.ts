import { computed, ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import {
  BOOK_REQUEST_MEDIA_KINDS,
  libraryTakesMedium,
  Permission,
  toRequestNarrator,
  type BookRequestLibrarySetup,
  type BookRequestMediaKind,
} from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { formatLanguageName } from '@/i18n/formatters'
import { choiceKinds, sameSetup, setupChoice, setupFrom, type RequestChoice } from '../requestSetup'
import {
  requestLanguageOptions,
  startingFolderId,
  useRequestDestinationDefault,
  useRequestLanguageDefault,
  useRequestLibrarySetups,
} from './useRequestDestinationDefault'

export const REQUEST_CHOICES: readonly RequestChoice[] = [...BOOK_REQUEST_MEDIA_KINDS, 'pair']

/**
 * What one request asks for and where it lands: format, library, folder, language, preferred formats
 * and note, with the rules that tie them together. Shared by the request page and the card inside
 * Discover, so the two can never disagree about where a book goes.
 */
export function useRequestForm({ mediaKind, pairMode }: { mediaKind: Ref<BookRequestMediaKind>; pairMode: Ref<boolean> }) {
  const { t, locale } = useI18n()
  const { hasPermission } = usePermissions()
  const { libraries: allLibraries, fetchLibraries } = useLibraries()
  const libraries = computed(() => allLibraries.value.filter((library) => !library.readOnly))
  const { load: loadDefaultDestination, defaultFor: instanceDefaultFor, resolveDestination } = useRequestDestinationDefault()
  const {
    defaultLanguage,
    isSaving: savingLanguage,
    load: loadLanguageDefault,
    setDefault: setLanguageDefault,
    resolveLanguage,
  } = useRequestLanguageDefault()
  const { isSaving: savingSetup, setupFor, saveSetup, forgetSetup } = useRequestLibrarySetups()

  const choice = computed<RequestChoice>(() => (pairMode.value ? 'pair' : mediaKind.value))

  function setChoice(next: RequestChoice) {
    pairMode.value = next === 'pair'
    mediaKind.value = next === 'pair' ? 'ebook' : next
  }

  const language = ref<string | null>(null)
  function setLanguage(next: string | null) {
    language.value = next
  }

  const isLanguagePinned = computed(() => language.value !== null && defaultLanguage.value === language.value)
  const languageOptions = computed(() => requestLanguageOptions(locale.value))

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

  /**
   * A preference, not a filter: a release in another format still appears, it simply scores lower.
   * Kept per medium, because "epub" means nothing to an audiobook search and clearing the whole set
   * on every media-kind press would throw away a choice the requester had just made.
   */
  const preferredFormats = ref<Record<BookRequestMediaKind, string[]>>({ ebook: [], audiobook: [] })
  /** The media whose format preferences are on offer: one, or both halves of a pair. */
  const formatKinds = computed<BookRequestMediaKind[]>(() => (pairMode.value ? [...BOOK_REQUEST_MEDIA_KINDS] : [mediaKind.value]))
  /** Who should read it, as typed. Kept while an ebook is chosen, so changing the format back does not lose it. */
  const narrator = ref('')
  const takesNarrator = computed(() => formatKinds.value.includes('audiobook'))
  const askedNarrator = computed(() => (takesNarrator.value ? toRequestNarrator(narrator.value) : null))

  function setNarrator(next: string) {
    narrator.value = next
  }

  const note = ref('')

  function setNote(next: string) {
    note.value = next
  }

  function isPreferredFormat(format: string, kind: BookRequestMediaKind): boolean {
    return preferredFormats.value[kind].includes(format)
  }

  function togglePreferredFormat(format: string, kind: BookRequestMediaKind) {
    const current = preferredFormats.value[kind]
    const next = current.includes(format) ? current.filter((value) => value !== format) : [...current, format]
    preferredFormats.value = { ...preferredFormats.value, [kind]: next }
  }

  // Nobody approves these requests afterwards, so this is the only chance to say where the book goes.
  const autoApproves = computed(() => hasPermission(Permission.BookRequestAutoApprove))
  /** May download it now rather than asking for it, and pick the release by hand on the next screen. */
  const selfFulfils = computed(() => hasPermission(Permission.BookRequestSelfFulfill))
  const fulfillmentMode = ref<'automatic' | 'choose_release'>('automatic')
  function setFulfillment(mode: 'automatic' | 'choose_release') {
    fulfillmentMode.value = mode
  }

  const canChooseFulfillment = computed(() => autoApproves.value && selfFulfils.value)
  const choosesRelease = computed(() => selfFulfils.value && (!autoApproves.value || fulfillmentMode.value === 'choose_release'))
  const settlesOnCreate = computed(() => autoApproves.value || selfFulfils.value)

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
  /** The audiobook of a pair goes where its e-book goes, until somebody sends it elsewhere. */
  const audioTargetLibraryId = computed(() => (pickedAudioLibraryId.value === undefined ? targetLibraryId.value : pickedAudioLibraryId.value))
  const pickedAudioFolderId = ref<number | null>(null)

  const folders = computed(() => foldersOf(targetLibraryId.value))
  const audioFolders = computed(() => foldersOf(audioTargetLibraryId.value))

  function libraryById(libraryId: number | null) {
    return libraries.value.find((library) => library.id === libraryId) ?? null
  }

  function foldersOf(libraryId: number | null) {
    return libraryById(libraryId)?.folders ?? []
  }

  /** The medium the first destination files: the ebook half in a pair, otherwise whatever is asked for. */
  const targetMediaKind = computed<BookRequestMediaKind>(() => (pairMode.value ? 'ebook' : mediaKind.value))

  /**
   * The folder a request carries: the requester's pick while it still belongs to the chosen library,
   * otherwise where that library starts for this medium. Derived rather than written when the library
   * changes, so switching medium also moves an untouched folder to that medium's default.
   */
  function folderFor(libraryId: number | null, picked: number | null, kind: BookRequestMediaKind): number | null {
    return foldersOf(libraryId).some((folder) => folder.id === picked)
      ? picked
      : startingFolderId(libraries.value, libraryId, instanceDefaultFor(kind))
  }

  const targetFolderId = computed(() => folderFor(targetLibraryId.value, pickedFolderId.value, targetMediaKind.value))
  const audioTargetFolderId = computed(() => folderFor(audioTargetLibraryId.value, pickedAudioFolderId.value, 'audiobook'))

  // A folder only means anything inside its own library, so a pick never outlives the library choice.
  function pickLibrary(libraryId: number | null | undefined) {
    pickedLibraryId.value = libraryId
    pickedFolderId.value = null
    pickedAudioLibraryId.value = undefined
    pickedAudioFolderId.value = null
  }

  function pickFolder(folderId: number | null) {
    pickedFolderId.value = folderId
  }

  function pickAudioFolder(folderId: number | null) {
    pickedAudioFolderId.value = folderId
  }

  /** A library chosen for this request, as opposed to one only the instance default names. */
  const chosenLibrary = computed(() => libraryById(targetLibraryId.value))

  function takes(libraryId: number | null, kind: BookRequestMediaKind): boolean {
    return libraryTakesMedium(libraryById(libraryId)?.allowedFormats ?? [], kind)
  }

  /** The one medium the chosen library lets in, when its own format list rules the other out. */
  const onlyMedium = computed<BookRequestMediaKind | null>(() => {
    const kinds = BOOK_REQUEST_MEDIA_KINDS.filter((kind) => takes(targetLibraryId.value, kind))
    return kinds.length === 1 ? kinds[0]! : null
  })

  /**
   * Said here and not enforced by the server: a request for a medium the library keeps out is
   * accepted, and then stops at review when its files arrive.
   */
  function isChoiceAvailable(next: RequestChoice): boolean {
    if (next === 'pair') return takes(targetLibraryId.value, 'ebook') && takes(audioTargetLibraryId.value, 'audiobook')
    return takes(targetLibraryId.value, next)
  }

  /**
   * Where the request goes, with a name to show: the chosen library, or the one the instance default
   * names for what is asked for. The default can name a library this person cannot open, which then
   * has a name and nothing else.
   */
  const destination = computed(() => {
    if (chosenLibrary.value) return { name: chosenLibrary.value.name, library: chosenLibrary.value, isDefault: false }
    const fallback = instanceDefaultFor(targetMediaKind.value)
    if (fallback.libraryId === null) return null
    const library = libraryById(fallback.libraryId)
    return { name: library?.name ?? fallback.libraryName ?? '', library, isDefault: true }
  })

  /** Whether the library or the format was chosen by hand, which is when saving the choice is worth offering. */
  const touched = ref(false)
  const lastSaved = ref<{ libraryId: number; previous: BookRequestLibrarySetup | null } | null>(null)

  const savedSetup = computed(() => setupFor(destination.value?.library?.id ?? null))
  /** What saving now would store. Null where there is no library of this person's to save it for. */
  const draftSetup = computed<BookRequestLibrarySetup | null>(() => {
    const libraryId = destination.value?.library?.id
    if (libraryId === undefined) return null
    const audiobookLibraryId = libraryById(pairLibraryId('audiobook'))?.id ?? null
    return setupFrom({ libraryId, choice: choice.value, preferredFormats: preferredFormats.value, audiobookLibraryId })
  })
  const matchesSetup = computed(
    () => savedSetup.value !== null && draftSetup.value !== null && sameSetup(usableSetup(savedSetup.value), draftSetup.value),
  )
  /** A library that takes one medium already decides it, so there is nothing to remember until a setup says more. */
  const offersRemember = computed(
    () => touched.value && draftSetup.value !== null && !matchesSetup.value && (onlyMedium.value === null || savedSetup.value !== null),
  )
  const justRemembered = computed(
    () => matchesSetup.value && lastSaved.value !== null && lastSaved.value.libraryId === destination.value?.library?.id,
  )

  /** An audiobook library that is gone, read-only or no longer shared is left out, and the audiobook stays with its e-book. */
  function usableSetup(setup: BookRequestLibrarySetup): BookRequestLibrarySetup {
    return setup.audiobookLibraryId && !libraryById(setup.audiobookLibraryId) ? { ...setup, audiobookLibraryId: null } : setup
  }

  /** Fills the form in for the library it is now about: its setup, or else a medium the library lets in. */
  function followLibrary() {
    const setup = setupFor(targetLibraryId.value)
    if (setup) {
      pickedAudioLibraryId.value = usableSetup(setup).audiobookLibraryId ?? undefined
      preferredFormats.value = { ebook: [...(setup.preferredFormats?.ebook ?? [])], audiobook: [...(setup.preferredFormats?.audiobook ?? [])] }
      if (isChoiceAvailable(setupChoice(setup.media))) {
        setChoice(setupChoice(setup.media))
        return
      }
    }
    if (onlyMedium.value !== null && !isChoiceAvailable(choice.value)) setChoice(onlyMedium.value)
  }

  /**
   * Where an untouched form starts. The only library there is; then the library the book was
   * suggested from, if this person has a setup for it; then the instance default, with its setup if
   * there is one. Without a setup the suggestion's library is not used, so somebody who sends
   * everything to one intake library keeps doing so. A format asked for by name is kept, alone or as
   * half of a pair, so it passes over a library that does not take it.
   */
  function start(from: { choice: RequestChoice; libraryId?: number | null; choiceGiven?: boolean }) {
    touched.value = false
    lastSaved.value = null
    pickLibrary(undefined)
    setChoice(from.choice)
    if (targetLibraryId.value === null) {
      const candidates = [from.libraryId ?? null, instanceDefaultFor(targetMediaKind.value).libraryId]
      const known = candidates.find(
        (libraryId) =>
          libraryById(libraryId) && setupFor(libraryId) && (!from.choiceGiven || choiceKinds(from.choice).every((kind) => takes(libraryId, kind))),
      )
      if (known) pickLibrary(known)
    }
    if (targetLibraryId.value !== null) followLibrary()
    if (from.choiceGiven && choice.value !== 'pair' && isChoiceAvailable(from.choice)) setChoice(from.choice)
  }

  /** A library picked by hand brings its setup with it. The last thing touched wins. */
  function chooseLibrary(libraryId: number | null) {
    touched.value = true
    lastSaved.value = null
    pickLibrary(libraryId)
    followLibrary()
  }

  function chooseFormat(next: RequestChoice) {
    if (!isChoiceAvailable(next)) return
    touched.value = true
    lastSaved.value = null
    setChoice(next)
  }

  /** Undefined puts it back with its e-book; null leaves it to the instance default. */
  function chooseAudioLibrary(libraryId: number | null | undefined) {
    touched.value = true
    lastSaved.value = null
    pickedAudioLibraryId.value = libraryId
    pickedAudioFolderId.value = null
  }

  async function remember() {
    const setup = draftSetup.value
    if (!setup || savingSetup.value) return
    const previous = savedSetup.value
    if (await saveSetup(setup)) lastSaved.value = { libraryId: setup.libraryId, previous }
    else toast.error(t('bookRequests.setup.saveFailed'))
  }

  async function undoRemember() {
    const saved = lastSaved.value
    if (!saved || savingSetup.value) return
    lastSaved.value = null
    if (!(await (saved.previous ? saveSetup(saved.previous) : forgetSetup(saved.libraryId)))) toast.error(t('bookRequests.setup.saveFailed'))
  }

  async function forget() {
    const setup = savedSetup.value
    if (!setup || savingSetup.value) return
    touched.value = false
    lastSaved.value = null
    if (!(await forgetSetup(setup.libraryId))) toast.error(t('bookRequests.setup.saveFailed'))
  }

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
  /** A request with no search result behind it creates everything asked for, so it needs every destination. */
  const anyDestinationMissing = computed(() => (pairMode.value ? pairDestinationsMissing.value : destinationMissing.value))

  /**
   * What the two destinations of a pair add up to: one book holding both formats, two books in one
   * library that keeps a book per file, or two libraries. Null until both are known.
   */
  const pairLanding = computed<{ kind: 'together' | 'separately' | 'apart'; library: string } | null>(() => {
    if (!pairMode.value) return null
    const ebookLibraryId = pairLibraryId('ebook')
    const audioLibraryId = pairLibraryId('audiobook')
    if (ebookLibraryId === null || audioLibraryId === null) return null

    const library = libraries.value.find((candidate) => candidate.id === ebookLibraryId)
    const name = library?.name ?? instanceDefaultFor('ebook').libraryName ?? ''
    if (ebookLibraryId !== audioLibraryId) return { kind: 'apart', library: name }
    return { kind: library?.organizationMode === 'book_per_file' ? 'separately' : 'together', library: name }
  })

  async function load(): Promise<void> {
    await Promise.all([fetchLibraries(), loadDefaultDestination(), loadLanguageDefault()])
    // Your own interface language, until you pin one. Never the edition's: that is the silent
    // inheritance that turned a request for a book into a request for a translation.
    language.value = resolveLanguage(locale.value)
  }

  return {
    libraries,
    mediaKind,
    pairMode,
    choice,
    language,
    setLanguage,
    languageOptions,
    isLanguagePinned,
    savingLanguage,
    toggleLanguageDefault,
    preferredFormats,
    formatKinds,
    isPreferredFormat,
    togglePreferredFormat,
    narrator,
    setNarrator,
    takesNarrator,
    askedNarrator,
    note,
    setNote,
    autoApproves,
    selfFulfils,
    fulfillmentMode,
    setFulfillment,
    canChooseFulfillment,
    choosesRelease,
    settlesOnCreate,
    instanceDefaultFor,
    targetLibraryId,
    targetFolderId,
    audioTargetLibraryId,
    audioTargetFolderId,
    folders,
    audioFolders,
    pickFolder,
    pickAudioFolder,
    destination,
    onlyMedium,
    isChoiceAvailable,
    start,
    touched,
    chooseLibrary,
    chooseFormat,
    chooseAudioLibrary,
    setupFor,
    savedSetup,
    matchesSetup,
    offersRemember,
    justRemembered,
    savingSetup,
    remember,
    undoRemember,
    forget,
    showDestination,
    destinationMissing,
    pairDestinationMissing,
    pairDestinationsMissing,
    anyDestinationMissing,
    pairLanding,
    load,
  }
}

export type RequestForm = ReturnType<typeof useRequestForm>
