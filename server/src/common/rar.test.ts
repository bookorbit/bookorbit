import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { withRarExtractor } from './rar';
import { buildRar } from './test-utils/archive-fixtures';

describe('withRarExtractor', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'bookorbit-rar-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('keeps archives opened in the same instant in their own folders', async () => {
    const books = ['a', 'b', 'c'];
    for (const book of books) {
      await mkdir(join(workspace, book));
      await writeFile(join(workspace, `${book}.cbr`), buildRar([{ name: 'page.jpg', data: `page of ${book}` }]));
    }
    // The library starts up on first use, which would space the calls below apart.
    await withRarExtractor({ filepath: join(workspace, 'a.cbr') }, () => undefined);

    await Promise.all(
      books.map((book) =>
        withRarExtractor({ filepath: join(workspace, `${book}.cbr`), targetPath: join(workspace, book) }, (extractor) => [
          ...extractor.extract().files,
        ]),
      ),
    );

    const pages = await Promise.all(books.map((book) => readFile(join(workspace, book, 'page.jpg'), 'utf8')));
    expect(pages).toEqual(['page of a', 'page of b', 'page of c']);
  });

  it('opens the next archive after one fails', async () => {
    const path = join(workspace, 'a.cbr');
    await writeFile(path, buildRar([{ name: 'page.jpg', data: 'page' }]));

    const failed = withRarExtractor({ filepath: path }, () => {
      throw new Error('gave up');
    });
    const next = withRarExtractor({ filepath: path }, (extractor) => [...extractor.getFileList().fileHeaders].map((header) => header.name));

    await expect(failed).rejects.toThrow('gave up');
    await expect(next).resolves.toEqual(['page.jpg']);
  });
});
