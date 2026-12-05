import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { BookChangesService } from '../../../common/book-changes/book-changes.service';
import type { BookAccessScope } from '../../../common/book-clues/book-clues';
import { authorsAgree } from '../../../common/text-match/author-match';
import { canonicalIsbn13 } from '../../../common/text-match/isbn-normalize';
import type { RequestUser } from '../../../common/types/request-user';
import type { StoryGuideBookHints } from '../../../db/schema';
import { LibraryService } from '../../library/library.service';
import { StoryGuideCopiesRepository } from '../copies/story-guide-copies.repository';
import { StoryGuidesRepository } from '../story-guides.repository';
import type { StoryTextFile } from '../story-text.types';
import type { GuideFile } from './guide-file';
import { StoryGuideSharingRepository } from './story-guide-sharing.repository';

/** Books taken by what they are called; only the text then decides. */
const BOOKS_BY_NAME = 8;
/** How long names that were looked up ahead are good for, while no book changes. */
const AHEAD_MS = 60_000;

type BookName = Pick<StoryGuideBookHints, 'isbns' | 'title' | 'authors'>;

export interface GuideBookCandidate {
  bookId: number;
  /** The file whose text looks like the guide's; null when only the book's name does. */
  file: StoryTextFile | null;
}

/** Finds the book here that a guide file may be for, among those an account can open. */
@Injectable()
export class GuideBookFinder implements OnModuleInit, OnModuleDestroy {
  private ahead: { userId: number; until: number; books: Map<string, number[]> } | null = null;
  private changes = 0;
  private stop: (() => void) | null = null;

  constructor(
    private readonly repository: StoryGuideSharingRepository,
    private readonly copies: StoryGuideCopiesRepository,
    private readonly books: StoryGuidesRepository,
    private readonly libraries: LibraryService,
    private readonly bookChanges: BookChangesService,
  ) {}

  onModuleInit(): void {
    this.stop = this.bookChanges.listen((change) => {
      if (!('userId' in change)) this.forget();
    });
  }

  onModuleDestroy(): void {
    this.stop?.();
  }

  /** The likeliest first: by the text where it was read before, then by ISBN, then by title and author. Each book once. */
  async find(guide: Pick<GuideFile, 'book' | 'sketch'>, user: RequestUser): Promise<GuideBookCandidate[]> {
    const access = await this.access(user);
    const files = (await Promise.all((await this.copies.textsLike('', guide.sketch)).map((key) => this.copies.filesOfText(key)))).flat();
    const open = await this.repository.openable(access, [...new Set(files.map((file) => file.bookId))]);
    const found = new Map<number, GuideBookCandidate>();
    for (const file of files) if (open.has(file.bookId) && !found.has(file.bookId)) found.set(file.bookId, { bookId: file.bookId, file });
    const named = this.lookedUp(guide.book, user) ?? (await this.named([guide.book], access))[0];
    for (const bookId of named) if (!found.has(bookId)) found.set(bookId, { bookId, file: null });
    return [...found.values()];
  }

  /** Names that were looked up ahead are looked up again. */
  forget(): void {
    this.changes += 1;
    this.ahead = null;
  }

  /** The books called like a guide's book, when they were looked up ahead and no book has changed since. */
  lookedUp(book: BookName, user: RequestUser): number[] | null {
    if (!this.ahead || this.ahead.userId !== user.id || this.ahead.until < Date.now()) return null;
    return this.ahead.books.get(nameOf(book)) ?? null;
  }

  /** Looks up the names of guides whose turn comes next: one look at a large library takes as long for one as for hundreds. */
  async lookAhead(guides: readonly StoryGuideBookHints[], user: RequestUser): Promise<void> {
    const { changes } = this;
    const books = await this.findNamed(guides, user);
    if (changes !== this.changes) return;
    this.ahead = { userId: user.id, until: Date.now() + AHEAD_MS, books: new Map(guides.map((guide, at) => [nameOf(guide), books[at]])) };
  }

  /** The books called like each of these guides' books, all in one look at the shelves. */
  async findNamed(guides: readonly StoryGuideBookHints[], user: RequestUser): Promise<number[][]> {
    return await this.named(guides, await this.access(user));
  }

  /** Which of these books an account can open. */
  async openable(bookIds: readonly number[], user: RequestUser): Promise<Set<number>> {
    return await this.repository.openable(await this.access(user), bookIds);
  }

  private async access(user: RequestUser): Promise<BookAccessScope> {
    return {
      libraryIds: await this.libraries.findAccessibleLibraryIds(user),
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    };
  }

  private async named(guides: readonly BookName[], access: BookAccessScope): Promise<number[][]> {
    const isbn13s = guides.map(({ isbns }) => [...new Set(isbns.flatMap((isbn) => canonicalIsbn13(isbn) ?? []))]);
    const wanted = [...new Set(isbn13s.flat())];
    const byIsbn = wanted.length > 0 ? await this.repository.byIsbn(access, wanted) : [];
    const titled = guides.flatMap(({ title }, at) => (title ? [{ at, title }] : []));
    const hits =
      titled.length > 0
        ? await this.repository.byTitle(
            access,
            titled.map(({ title }) => title),
          )
        : [];
    const books = await this.books.summaries([...new Set(hits.map((hit) => hit.bookId))]);
    const found = isbn13s.map((own) => byIsbn.filter(([isbn]) => own.includes(isbn)).map(([, bookId]) => bookId));
    for (const { at, bookId } of hits) {
      const guide = titled[at].at;
      const { authors } = guides[guide];
      const named = books.get(bookId)?.authors ?? [];
      if (authors.length === 0 || authors.some((author) => authorsAgree(author, named) !== false)) found[guide].push(bookId);
    }
    return found.map((bookIds) => [...new Set(bookIds)].slice(0, BOOKS_BY_NAME));
  }
}

function nameOf({ isbns, title, authors }: BookName): string {
  return JSON.stringify([isbns, title, authors]);
}
