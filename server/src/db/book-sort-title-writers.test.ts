import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

const SRC = join(__dirname, '..');

const WRITES_BOOK_METADATA =
  /\.(?:update|insert)\((?:schema\.)?bookMetadata\)|\b(?:UPDATE|INSERT INTO)\s+(?:book_metadata|\$\{(?:schema\.)?bookMetadata\})/i;

// Writers of `title` or `language` keep the automatic Sort Title and Sort Name in step with them.
const REFRESHES_SORT_TEXT = [
  'modules/book-consolidation/book-consolidation.repository.ts',
  'modules/book-dock/book-dock-finalize.service.ts',
  'modules/book/book.repository.ts',
  'modules/entity-manager/names/names.repository.ts',
  'modules/entity-manager/strategies/inline-entity.strategy.ts',
  'modules/metadata/metadata.service.ts',
  'modules/migration/executor/migration-import.repository.ts',
] as const;

// Writers of `book_metadata` that never set `title` or `language`.
const LEAVES_SORT_INPUTS_ALONE = [
  'common/services/series-identity.service.ts',
  'common/services/series-membership.service.ts',
  'db/book-sort-title.ts',
  'db/preserve-audiobook-revision.ts',
  'db/series-order-date-sql.ts',
  'modules/audiobook-chapters/audiobook-chapters.repository.ts',
  'modules/book-cover-store/book-cover-store.repository.ts',
  'modules/book-metadata-lock/book-metadata-lock.repository.ts',
  'modules/embedding/book-embedder.repository.ts',
  'modules/entity-manager/strategies/series.strategy.ts',
  'modules/file-write/file-write.repository.ts',
  'modules/maintenance/missing-resources.repository.ts',
  'modules/metadata-score/metadata-score.repository.ts',
  'modules/metadata/issue-naming/issue-naming.repository.ts',
  'modules/scanner/scanner.repository.ts',
  'modules/series-unit-backfill/series-unit-backfill.repository.ts',
  'modules/upload/upload-processor.service.ts',
] as const;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === 'migrations' || name === 'schema' || name === 'node_modules') continue;
      out.push(...sourceFiles(path));
    } else if (name.endsWith('.ts') && !/\.(test|spec|e2e-spec)\.ts$/.test(name) && name !== 'metadata.ts') {
      out.push(path);
    }
  }
  return out;
}

const writers = sourceFiles(SRC)
  .filter((path) => WRITES_BOOK_METADATA.test(readFileSync(path, 'utf8')))
  .map((path) => relative(SRC, path).split(sep).join('/'))
  .sort();

describe('writers of book_metadata and automatic sort text', () => {
  it('classifies every file that writes book_metadata', () => {
    const known = new Set<string>([...REFRESHES_SORT_TEXT, ...LEAVES_SORT_INPUTS_ALONE]);
    expect(writers.filter((path) => !known.has(path))).toEqual([]);
  });

  it('lists no file that stopped writing book_metadata', () => {
    expect([...REFRESHES_SORT_TEXT, ...LEAVES_SORT_INPUTS_ALONE].filter((path) => !writers.includes(path))).toEqual([]);
  });

  it.each(REFRESHES_SORT_TEXT)('%s refreshes the automatic sort text after a write', (path) => {
    const source = readFileSync(join(SRC, path), 'utf8');
    expect(source).toMatch(/refreshSortTitlesForBooks|afterBooksUpdated/);
  });
});
