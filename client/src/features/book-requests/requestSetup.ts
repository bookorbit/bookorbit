import type { BookRequestLibrarySetup, BookRequestMediaKind, BookRequestSetupMedia } from '@bookorbit/types'

/** What a request asks for: each medium on its own, then both together beside the two it combines. */
export type RequestChoice = BookRequestMediaKind | 'pair'

export function setupMedia(choice: RequestChoice): BookRequestSetupMedia {
  return choice === 'pair' ? 'both' : choice
}

export function setupChoice(media: BookRequestSetupMedia): RequestChoice {
  return media === 'both' ? 'pair' : media
}

/** The media a choice asks for, the e-book first. */
export function choiceKinds(choice: RequestChoice): BookRequestMediaKind[] {
  return choice === 'pair' ? ['ebook', 'audiobook'] : [choice]
}

/**
 * The setup a form on screen amounts to. It holds only what differs from doing nothing, so an
 * audiobook going to the same library, or a medium with no preferred format, leaves no trace.
 */
export function setupFrom(form: {
  libraryId: number
  choice: RequestChoice
  preferredFormats: Record<BookRequestMediaKind, readonly string[]>
  audiobookLibraryId: number | null
}): BookRequestLibrarySetup {
  const kinds = choiceKinds(form.choice).filter((kind) => form.preferredFormats[kind].length > 0)
  const preferredFormats = Object.fromEntries(kinds.map((kind) => [kind, [...form.preferredFormats[kind]]]))
  const audiobookElsewhere = form.choice === 'pair' && form.audiobookLibraryId !== null && form.audiobookLibraryId !== form.libraryId
  return {
    libraryId: form.libraryId,
    media: setupMedia(form.choice),
    ...(kinds.length ? { preferredFormats } : {}),
    ...(audiobookElsewhere ? { audiobookLibraryId: form.audiobookLibraryId } : {}),
  }
}

/** Whether two setups ask for the same thing; the order formats were picked in is not part of it. */
export function sameSetup(left: BookRequestLibrarySetup, right: BookRequestLibrarySetup): boolean {
  return signature(left) === signature(right)
}

function signature(setup: BookRequestLibrarySetup): string {
  const formats = choiceKinds(setupChoice(setup.media)).map((kind) => [...(setup.preferredFormats?.[kind] ?? [])].sort().join(','))
  const audiobookLibraryId = setup.media === 'both' && setup.audiobookLibraryId !== setup.libraryId ? (setup.audiobookLibraryId ?? null) : null
  return JSON.stringify([setup.libraryId, setup.media, formats, audiobookLibraryId])
}
