import type { BookMergeField } from '@bookorbit/types';

import { BookConsolidationService } from './book-consolidation.service';
import type { BookFacts } from './field-picks';

const KEPT = 1;
const MERGED = 2;

function facts(bookId: number, metadata: Record<string, unknown>): BookFacts {
  return { bookId, metadata, lockedFields: new Set(), authors: [], narrators: [], series: [], hasAudio: false };
}

/** Merges `source` into `target` over a repository that only answers what the merge reads. */
async function merge(target: BookFacts, source: BookFacts, fieldSources?: ReadonlyMap<BookMergeField, number>) {
  const calls: string[] = [];
  const answers: Record<string, unknown> = {
    lockBooks: [KEPT, MERGED].map((id) => ({ id, libraryId: 1, libraryFolderId: 1, folderPath: `/path/to/library/${id}` })),
    readSnapshot: {},
    loadUserIds: [],
    moveKoboEntitlements: [],
    reconcileRatings: [],
  };
  const writeMetadata = vi.fn().mockResolvedValue(undefined);
  const repository = new Proxy(
    {},
    {
      get: (_, method: string) => {
        if (method === 'then') return undefined;
        if (method === 'writeMetadata') {
          calls.push(method);
          return writeMetadata;
        }
        return (...args: unknown[]) => {
          calls.push(method);
          if (method === 'loadFacts') return Promise.resolve(args[1] === KEPT ? target : source);
          return Promise.resolve(answers[method] ?? []);
        };
      },
    },
  );
  const service = new BookConsolidationService(repository as never);
  await service.consolidate({} as never, { targetBookId: KEPT, sourceBookId: MERGED, mergedByUserId: null, fieldSources } as never);
  return { values: writeMetadata.mock.calls[0]![2] as Record<string, unknown>, calls };
}

describe('BookConsolidationService with magazine issues', () => {
  const july = {
    publishedDate: '1928-07-01',
    publishedYear: 1928,
    publishedDatePrecision: 'month',
    issueEndDate: '1928-08-01',
    issueLabel: 'Annual',
    issueSpecial: true,
  };

  it('takes how exact the date is, its end and the label along with the date', async () => {
    const { values } = await merge(facts(KEPT, { publishedDate: null, publishedYear: null }), facts(MERGED, july));

    expect(values).toMatchObject(july);
  });

  it('takes none of them when the kept book has its own date', async () => {
    const { values } = await merge(facts(KEPT, { publishedDate: '1928-07-15', publishedYear: 1928 }), facts(MERGED, july));

    for (const column of Object.keys(july)) expect(values).not.toHaveProperty(column);
  });

  it('places the kept book by its date once its series has been decided', async () => {
    const { calls } = await merge(facts(KEPT, {}), { ...facts(MERGED, july), series: [{ name: 'Edge', seriesIndex: null }] as never });

    expect(calls.indexOf('replaceSeries')).toBeGreaterThan(calls.indexOf('writeMetadata'));
    expect(calls.indexOf('syncIssueOrderDate')).toBeGreaterThan(calls.indexOf('replaceSeries'));
  });
});
