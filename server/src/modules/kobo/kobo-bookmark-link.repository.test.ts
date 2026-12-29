import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { KoboBookmarkLinkRepository } from './kobo-bookmark-link.repository';

describe('KoboBookmarkLinkRepository', () => {
  it('flags a book for a dogear sync only through a live CFI bookmark, never a PDF page bookmark', async () => {
    const limit = vi.fn().mockResolvedValue([{ bookId: 20 }]);
    const where = vi.fn().mockReturnValue({ limit });
    const leftJoin = vi.fn().mockReturnValue({ where });
    const from = vi.fn().mockReturnValue({ leftJoin });
    const db = { selectDistinct: vi.fn().mockReturnValue({ from }) };

    await expect(new KoboBookmarkLinkRepository(db as never).findBookIdsWithPendingBookmarks(7, 11)).resolves.toEqual([20]);

    const compiled = new PgDialect().sqlToQuery(where.mock.calls[0]![0] as SQL);
    expect(compiled.sql).toContain('"bookmarks"."user_id" = $');
    expect(compiled.sql).toContain('"bookmarks"."cfi" is not null');
    expect(compiled.sql).toContain('"bookmarks"."deleted_at" is null');
    expect(compiled.sql).not.toContain('page_index');
  });
});
