import { Injectable, Optional } from '@nestjs/common';
import { SQL } from 'drizzle-orm';

import type { BookCard, TitleOrderMode } from '@bookorbit/types';
import { DEFAULT_TITLE_ORDER_MODE } from '@bookorbit/types';

import { UserPreferencesService } from '../user-preferences/user-preferences.service';
import { attachCardGuides } from './book-card-guides';
import { attachCardLinks } from './book-card-links';
import { BookRepository } from './book.repository';

@Injectable()
export class BookReadService {
  constructor(
    private readonly bookRepo: BookRepository,
    @Optional() private readonly userPreferences?: UserPreferencesService,
  ) {}

  /** The reader's title order, or Library Order where none is stored. */
  async resolveTitleOrder(userId: number): Promise<TitleOrderMode> {
    return (await this.userPreferences?.getTitleOrderMode(userId)) ?? DEFAULT_TITLE_ORDER_MODE;
  }

  findLibraryIdByBookId(bookId: number) {
    return this.bookRepo.findLibraryIdByBookId(bookId);
  }

  findFileById(fileId: number) {
    return this.bookRepo.findFileById(fileId);
  }

  findPrimaryFilesByBookIds(bookIds: number[]) {
    return this.bookRepo.findPrimaryFilesByBookIds(bookIds);
  }

  findPrimaryReaderFilesByBookIds(bookIds: number[]) {
    return this.bookRepo.findPrimaryReaderFilesByBookIds(bookIds);
  }

  findCards(opts: { where: SQL | undefined; orderBy: SQL[]; limit: number; offset: number; userId: number }) {
    return this.bookRepo.findCards(opts);
  }

  findCardsByBookIds(bookIds: number[], userId: number) {
    return this.bookRepo.findCardsByBookIds(bookIds, userId);
  }

  async findCardsCollapsed(opts: Parameters<BookRepository['findCardsCollapsed']>[0]) {
    return this.bookRepo.findCardsCollapsed({ ...opts, titleOrder: opts.titleOrder ?? (await this.resolveTitleOrder(opts.userId)) });
  }

  findCardsLinkCollapsed(opts: Parameters<BookRepository['findCardsLinkCollapsed']>[0]) {
    return this.bookRepo.findCardsLinkCollapsed(opts);
  }

  /** Fills `linked` on cards whose book has editions the viewer can see (`accessWhere`). */
  attachCardLinks(cards: BookCard[], accessWhere: SQL | undefined): Promise<void> {
    return attachCardLinks(this.bookRepo, cards, () => accessWhere);
  }

  /** Marks cards of books that have a built story guide, for pages that assemble cards outside the book module. */
  attachCardGuides(cards: BookCard[]): Promise<void> {
    return attachCardGuides(this.bookRepo, cards);
  }

  countBooksAndWorks(where: SQL | undefined): Promise<{ bookCount: number; workCount: number }> {
    return this.bookRepo.countBooksAndWorks(where);
  }

  findLibraryIdsByBookIds(bookIds: number[]) {
    return this.bookRepo.findLibraryIdsByBookIds(bookIds);
  }

  findRecommendationTitlesByBookIds(bookIds: number[]) {
    return this.bookRepo.findRecommendationTitlesByBookIds(bookIds);
  }

  findById(id: number) {
    return this.bookRepo.findById(id);
  }

  findProgressByBook(userId: number, bookId: number) {
    return this.bookRepo.findProgressByBook(userId, bookId);
  }

  findProgressByBooks(userId: number, bookIds: number[]) {
    return this.bookRepo.findProgressByBooks(userId, bookIds);
  }

  checkBookPassesContentFilters(bookId: number, contentFilters: import('@bookorbit/types').ContentFilterRules) {
    return this.bookRepo.checkBookPassesContentFilters(bookId, contentFilters);
  }

  updateMetadataFields(bookId: number, fields: Parameters<BookRepository['updateMetadataFields']>[1]) {
    return this.bookRepo.updateMetadataFields(bookId, fields);
  }

  replaceCommunityRatings(bookId: number, ratings: Parameters<BookRepository['replaceCommunityRatings']>[1]) {
    return this.bookRepo.replaceCommunityRatings(bookId, ratings);
  }
}
