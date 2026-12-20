import type { BookCard } from '@bookorbit/types';

import type { BookRepository } from './book.repository';

/**
 * Marks the cards of books that have a built story guide, in one query for the page. A series stack
 * stands for several books, so it carries no mark. The mark is `true` or absent, never `false`.
 */
export async function attachCardGuides(repo: Pick<BookRepository, 'findBookIdsWithStoryGuide'>, cards: BookCard[]): Promise<void> {
  const bookIds = cards.filter((card) => (card.collapsedSeries?.bookCount ?? 1) <= 1).map((card) => card.id);
  const guided = await repo.findBookIdsWithStoryGuide(bookIds);
  if (guided.size === 0) return;
  for (const card of cards) {
    if (guided.has(card.id) && (card.collapsedSeries?.bookCount ?? 1) <= 1) card.hasStoryGuide = true;
  }
}
