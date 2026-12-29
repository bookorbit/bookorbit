import type { ChannelFactBook, ChannelFacts } from '@bookorbit/types'

/** With this much of a name, a message says what happened within two lines of a phone. */
const MAX_NAME = 32

/** Cut between two words where there is a place for it. */
export function shortName(name: string): string {
  const letters = [...name]
  if (letters.length <= MAX_NAME) return name
  const cut = letters.slice(0, MAX_NAME - 1).join('')
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > MAX_NAME / 2 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:]+$/u, '')}…`
}

const shortBook = (book: ChannelFactBook): ChannelFactBook => (book.title ? { ...book, title: shortName(book.title) } : book)

/** The same facts for a line of the log: a long title must not push out what became of the book. */
export function withShortNames(facts: ChannelFacts): ChannelFacts {
  const short: ChannelFacts = { ...facts }
  if (facts.book) short.book = shortBook(facts.book)
  if (facts.books) short.books = facts.books.map(shortBook)
  if (facts.library?.name) short.library = { ...facts.library, name: shortName(facts.library.name) }
  if (facts.requestedBy) short.requestedBy = shortName(facts.requestedBy)
  return short
}
