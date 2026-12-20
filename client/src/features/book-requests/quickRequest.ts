import { normalizeWorkToken } from '@bookorbit/types'
import type { CandidateGroup } from './composables/useCandidateGroups'
import type { RequestChoice } from './requestSetup'

/** A book named somewhere else in the app that somebody may ask for without searching for it first. */
export interface RequestWork {
  title: string
  authors: string[]
  /** The library it was suggested from, when that is one library. */
  libraryId: number | null
  /** What to ask for when neither a setup nor the library decides. */
  choice: RequestChoice
  /** The format was asked for by name, so a setup or a library for another one does not change it. */
  choiceGiven?: boolean
}

/** The most rows offered when somebody has to say which book they mean. */
const MAX_CHOICES = 6

/** The title before a subtitle, series note or edition: "Dune: A Novel" and "Dune (Book 1)" both give "Dune". */
function mainTitle(title: string): string {
  return normalizeWorkToken(title.split(/[:([]/)[0] ?? '') || normalizeWorkToken(title)
}

/** The words that tell two names apart; initials are written too many ways to count. */
function nameWords(name: string): string[] {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const long = words.filter((word) => word.length > 1)
  return long.length > 0 ? long : words
}

/** "Doyle, Arthur Conan" wrote what "Sir Arthur Conan Doyle" wrote. One shared author is enough. */
function sharesAuthor(left: readonly string[], right: readonly string[]): boolean {
  const known = right.map(nameWords).filter((words) => words.length > 0)
  return left.map(nameWords).some((asked) => {
    if (asked.length === 0) return false
    return known.some((words) => words.every((word) => asked.includes(word)) || asked.every((word) => words.includes(word)))
  })
}

export interface QuickRequestMatch {
  /** The one result that is clearly this book, or null when a person has to say. */
  match: CandidateGroup | null
  /** What to choose from: the books sharing the title, or the closest results when none does. */
  choices: CandidateGroup[]
  sharedTitle: boolean
}

/**
 * Which search result is the book somebody was looking at.
 *
 * A clear match has the same title and an author in common. A result whose title only agrees before
 * the subtitle counts when it is the single one, because "Dune: The Graphic Novel" is also by the
 * author of "Dune" and is not the same book. Anything less is never guessed at.
 */
export function matchRequestWork(groups: readonly CandidateGroup[], work: Pick<RequestWork, 'title' | 'authors'>): QuickRequestMatch {
  const title = normalizeWorkToken(work.title)
  const main = mainTitle(work.title)
  const sameTitle = groups.filter((group) => mainTitle(group.title) === main)
  const byAuthor = sameTitle.filter((group) => sharesAuthor(work.authors, group.authors))
  const exact = byAuthor.filter((group) => normalizeWorkToken(group.title) === title)

  const match = exact.length > 0 ? mostConfirmed(exact) : byAuthor.length === 1 ? byAuthor[0]! : null
  const pool = sameTitle.length > 0 ? sameTitle : groups
  return { match, choices: pool.slice(0, MAX_CHOICES), sharedTitle: sameTitle.length > 0 }
}

function mostConfirmed(groups: CandidateGroup[]): CandidateGroup {
  return groups.reduce((best, group) => (group.providers.length > best.providers.length ? group : best))
}
