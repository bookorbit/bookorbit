import { Injectable } from '@nestjs/common';
import type { ResetSortTitleOutcome } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { BookSortTitleRepository } from './book-sort-title.repository';
import { BookService, type BulkBookSkipCode } from './book.service';

export type ResetSortTitleBulkItem = { status: ResetSortTitleOutcome } | { status: 'skipped'; code: BulkBookSkipCode };

@Injectable()
export class BookSortTitleService {
  constructor(
    private readonly books: BookService,
    private readonly repository: BookSortTitleRepository,
  ) {}

  /**
   * One book of a bulk Reset sort titles, checked for editor access as the run reaches it. Only a
   * manual Sort Title is reset; an automatic or imported one is `unchanged`.
   */
  async resetSortTitleBulkItem(bookId: number, actor: RequestUser): Promise<ResetSortTitleBulkItem> {
    const access = await this.books.bulkItemAccess(bookId, actor);
    if (access !== 'ok') return { status: 'skipped', code: access };
    const reset = await this.repository.resetManual([bookId]);
    return { status: reset > 0 ? 'reset' : 'unchanged' };
  }
}
