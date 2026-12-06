import { describe, expect, it, vi } from 'vitest';

import type { BookCard } from '@bookorbit/types';

import { attachCardGuides } from './book-card-guides';

const card = (id: number, extra: Partial<BookCard> = {}): BookCard => ({ id, ...extra }) as BookCard;
const repo = (ids: number[]) => ({
  findBookIdsWithStoryGuide: vi.fn((asked: number[]) => Promise.resolve(new Set(asked.filter((id) => ids.includes(id))))),
});

describe('attachCardGuides', () => {
  it('marks the cards of books that have a guide, and leaves the others without the field', async () => {
    const cards = [card(1), card(2), card(3)];
    await attachCardGuides(repo([1, 3]), cards);
    expect(cards.map((c) => c.hasStoryGuide)).toEqual([true, undefined, true]);
    expect(cards[1]).not.toHaveProperty('hasStoryGuide');
  });

  it('asks once for the page, and not about a stack of several books', async () => {
    const source = repo([1, 2]);
    const cards = [card(1), card(2, { collapsedSeries: { bookCount: 4 } as BookCard['collapsedSeries'] })];
    await attachCardGuides(source, cards);
    expect(source.findBookIdsWithStoryGuide).toHaveBeenCalledExactlyOnceWith([1]);
    expect(cards[1]).not.toHaveProperty('hasStoryGuide');
  });

  it('changes nothing for a page with no guides', async () => {
    const cards = [card(1)];
    await attachCardGuides(repo([]), cards);
    expect(cards).toEqual([card(1)]);
  });
});
