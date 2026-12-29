const { resetManualSortTitles } = vi.hoisted(() => ({ resetManualSortTitles: vi.fn() }));

vi.mock('../../db/book-sort-title', () => ({ resetManualSortTitles }));

import { BookSortTitleBackfillService } from './book-sort-title-backfill.service';
import { BookSortTitleRepository } from './book-sort-title.repository';

describe('BookSortTitleRepository', () => {
  beforeEach(() => {
    resetManualSortTitles.mockReset();
  });

  it('resets the manual Sort Titles inside one transaction and answers how many changed', async () => {
    const tx = { execute: vi.fn() };
    const db = { transaction: vi.fn((callback: (executor: unknown) => Promise<number>) => callback(tx)) };
    resetManualSortTitles.mockResolvedValue(2);

    await expect(new BookSortTitleRepository(db as never).resetManual([4, 5])).resolves.toBe(2);

    expect(db.transaction).toHaveBeenCalledOnce();
    expect(resetManualSortTitles).toHaveBeenCalledWith(tx, [4, 5]);
  });

  it('rolls back with the error when the reset fails', async () => {
    const db = { transaction: vi.fn((callback: (executor: unknown) => Promise<number>) => callback({})) };
    resetManualSortTitles.mockRejectedValue(new Error('deadlock detected'));

    await expect(new BookSortTitleRepository(db as never).resetManual([4])).rejects.toThrow('deadlock detected');
  });
});

describe('BookSortTitleBackfillService', () => {
  it('stops between batches on shutdown and waits for the in-flight batch before resolving', async () => {
    let releaseFirstBatch!: (value: { lastBookId: number | null; written: number }) => void;
    const books = vi.fn().mockImplementationOnce(
      () =>
        new Promise<{ lastBookId: number | null; written: number }>((resolve) => {
          releaseFirstBatch = resolve;
        }),
    );
    const series = vi.fn().mockResolvedValue({ lastSeriesId: null, written: 0 });
    const withBackfillBatches = vi.fn((callback: (batches: { books: typeof books; series: typeof series }) => Promise<void>) =>
      callback({ books, series }),
    );
    const notify = vi.fn();
    const service = new BookSortTitleBackfillService({ withBackfillBatches } as never, { notify } as never);

    const runPromise = service.run();
    expect(service.run()).toBe(runPromise);

    let destroyed = false;
    const destroyPromise = service.onModuleDestroy().then(() => {
      destroyed = true;
    });
    await Promise.resolve();
    expect(destroyed).toBe(false);

    releaseFirstBatch({ lastBookId: 500, written: 3 });
    await Promise.all([runPromise, destroyPromise]);

    expect(books).toHaveBeenCalledTimes(1);
    expect(series).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith({ everyone: true });
  });
});
