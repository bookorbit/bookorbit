import { isSameNarrator, toRequestNarrator, type BookRequestSubmitResult, type MetadataCandidate } from '@bookorbit/types'

const MAX_SUGGESTED_NARRATORS = 6

/** Who the search results name as the lead reader, best result first, for choosing between recordings. */
export function narratorsNamedIn(candidates: readonly MetadataCandidate[]): string[] {
  const names: string[] = []
  for (const candidate of candidates) {
    const name = toRequestNarrator(candidate.narrators?.[0])
    if (name && !names.some((known) => isSameNarrator(known, name))) names.push(name)
    if (names.length === MAX_SUGGESTED_NARRATORS) break
  }
  return names
}

/**
 * What to say when the audiobook asked for joined a request already made for another recording. A
 * work has one live request, so the narrator just asked for is not the one being looked for. Null
 * where nothing was lost.
 */
export function joinedNarratorText(
  result: BookRequestSubmitResult,
  asked: string | null,
  t: (key: string, named: Record<string, unknown>) => string,
): string | null {
  const { narrator } = result.request
  if (!result.subscribed || asked === null || isSameNarrator(narrator, asked)) return null
  return narrator === null ? t('bookRequests.search.joinedAnyNarrator', {}) : t('bookRequests.search.joinedOtherNarrator', { narrator })
}
