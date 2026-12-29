import { randomUUID } from 'crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { eq } from 'drizzle-orm';

import * as schema from '../src/db/schema';
import { BookCoverStore } from '../src/modules/book-cover-store/book-cover-store.service';
import { ScannerService } from '../src/modules/scanner/scanner.service';
import { jpeg, writeEpubWithCover } from './e2e/scanner/cover-slot-fixtures';
import { closeE2EContext, createE2EContext, seedLibrary, triggerAndWaitForLibraryScan, type E2EContext } from './e2e/app-harness';

const EDITED_TITLE = 'Hand edited title';
const EDITED_DESCRIPTION = 'Hand edited description';

const OPF = `<?xml version="1.0"?><package version="3.0" unique-identifier="uid" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:e2e:timestamp</dc:identifier><dc:title>Sidecar title</dc:title><dc:language>en</dc:language></metadata>
  <manifest /><spine /></package>`;

describe('scan after timestamps change (e2e)', () => {
  let context: E2EContext;
  let workDir: string;
  let ageSeconds: number;

  beforeAll(async () => {
    context = await createE2EContext({ isolateAppData: true, realMetadata: true });
  });

  afterAll(async () => {
    await closeE2EContext(context);
  });

  beforeEach(async () => {
    workDir = await realpath(await mkdtemp(join(tmpdir(), 'scanner-timestamps-')));
    ageSeconds = 7200;
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  /** A new, settled modification time, so the scan's stability wait does not stall the test. */
  async function touch(path: string): Promise<void> {
    ageSeconds -= 60;
    const time = new Date(Date.now() - ageSeconds * 1000);
    await utimes(path, time, time);
  }

  async function modifiedAt(path: string): Promise<number> {
    return Number((await stat(path, { bigint: true })).mtimeMs);
  }

  async function scanEditedBook(options: { sidecar?: boolean } = {}) {
    const root = join(workDir, 'library');
    const bookDir = join(root, 'Book');
    const epub = join(bookDir, 'book.epub');
    await mkdir(bookDir, { recursive: true });
    await writeEpubWithCover(epub, await jpeg(200, 300));
    await touch(epub);
    if (options.sidecar) {
      await writeFile(join(bookDir, 'metadata.opf'), OPF);
      await touch(join(bookDir, 'metadata.opf'));
    }

    const { libraryId } = await seedLibrary(context.db, {
      rootPath: root,
      mode: 'book_per_folder',
      watch: false,
      name: `scanner-timestamps-${randomUUID()}`,
    });
    await triggerAndWaitForLibraryScan(context, libraryId);

    const [book] = await context.db.select().from(schema.books).where(eq(schema.books.libraryId, libraryId));
    const customCover = await jpeg(400, 600);
    await context.app.get(BookCoverStore).saveCustom(book!.id, 'ebook', customCover);
    await context.db
      .update(schema.bookMetadata)
      .set({ title: EDITED_TITLE, description: EDITED_DESCRIPTION })
      .where(eq(schema.bookMetadata.bookId, book!.id));

    const coverDir = join(context.isolatedAppData!.path, 'covers', String(book!.id), 'ebook');

    return {
      libraryId,
      bookDir,
      epub,
      async rescan() {
        await touch(bookDir);
        await triggerAndWaitForLibraryScan(context, libraryId);
      },
      async state() {
        const [metadata] = await context.db.select().from(schema.bookMetadata).where(eq(schema.bookMetadata.bookId, book!.id));
        const [slot] = await context.db.select().from(schema.bookCovers).where(eq(schema.bookCovers.bookId, book!.id));
        const customFile = (await readdir(coverDir)).find((name) => name.startsWith('cover_custom'));
        return {
          title: metadata!.title,
          description: metadata!.description,
          coverSource: slot!.source,
          customCoverKept: customFile ? (await readFile(join(coverDir, customFile))).equals(customCover) : false,
        };
      },
      async recordedMtime(path: string) {
        const rows = await context.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.bookId, book!.id));
        return rows.find((row) => row.absolutePath === path)?.mtime?.getTime();
      },
    };
  }

  const untouched = { title: EDITED_TITLE, description: EDITED_DESCRIPTION, coverSource: 'custom', customCoverKept: true };

  it('keeps an uploaded cover and hand edits when only the modification time changed', async () => {
    const book = await scanEditedBook();
    await touch(book.epub);

    await book.rescan();

    expect(await book.state()).toEqual(untouched);
    expect(await book.recordedMtime(book.epub)).toBe(await modifiedAt(book.epub));
  });

  it('keeps them when the file was copied back over itself, as a restore does', async () => {
    const book = await scanEditedBook();
    const copy = join(workDir, 'copy.epub');
    await copyFile(book.epub, copy);
    await touch(copy);
    await rename(copy, book.epub);

    await book.rescan();

    expect(await book.state()).toEqual(untouched);
    expect(await book.recordedMtime(book.epub)).toBe(await modifiedAt(book.epub));
  });

  it('keeps them when the file was renamed and its modification time changed', async () => {
    const book = await scanEditedBook();
    const renamed = join(book.bookDir, 'renamed.epub');
    await rename(book.epub, renamed);
    await touch(renamed);

    await book.rescan();

    expect(await book.state()).toEqual(untouched);
    expect(await book.recordedMtime(renamed)).toBe(await modifiedAt(renamed));
  });

  it('keeps them when a metadata sidecar was touched along with its book', async () => {
    const book = await scanEditedBook({ sidecar: true });
    await touch(book.epub);
    await touch(join(book.bookDir, 'metadata.opf'));

    await book.rescan();

    expect(await book.state()).toEqual(untouched);
  });

  it('keeps them when a download found the timestamp changed and refreshed the one file', async () => {
    const book = await scanEditedBook();
    await touch(book.epub);
    const [file] = await context.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.absolutePath, book.epub));
    const scanner = context.app.get(ScannerService) as unknown as { refreshRegisteredFile(job: object): Promise<void> };

    await scanner.refreshRegisteredFile({ type: 'registered', libraryId: book.libraryId, bookId: file!.bookId, fileId: file!.id, path: book.epub });

    expect(await book.state()).toEqual(untouched);
    expect(await book.recordedMtime(book.epub)).toBe(await modifiedAt(book.epub));
  });

  it('still reads the file again when its contents were replaced', async () => {
    const book = await scanEditedBook();
    await writeEpubWithCover(book.epub, await jpeg(500, 750));
    await touch(book.epub);

    await book.rescan();

    expect(await book.state()).toEqual({ title: 'Cover Slots', description: null, coverSource: 'extracted', customCoverKept: false });
  });
});
