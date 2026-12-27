import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { buildRar, buildSevenZip } from '../test-utils/archive-fixtures';
import { parseSevenZipListing, readRarEntry, readSevenZipEntry } from './archive-entry-reader';

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

const LIMIT = 1024;

let workspace: string;

beforeEach(async () => {
  vi.mocked(readFile).mockClear();
  workspace = await mkdtemp(join(tmpdir(), 'bookorbit-entry-reader-'));
  await mkdir(join(workspace, 'tmp'));
  vi.stubEnv('TMPDIR', join(workspace, 'tmp'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(workspace, { recursive: true, force: true });
});

async function save(name: string, bytes: Buffer): Promise<string> {
  const path = join(workspace, name);
  await writeFile(path, bytes);
  return path;
}

const named = (wanted: string) => (names: string[]) => names.find((name) => name === wanted);

async function text(result: Promise<Buffer | null>): Promise<string | undefined> {
  return (await result)?.toString();
}

/** Nothing extracted may stay behind: the default deployment keeps this folder in memory. */
async function expectNothingLeftBehind(): Promise<void> {
  expect(await readdir(join(workspace, 'tmp'))).toEqual([]);
}

describe('readRarEntry', () => {
  it('returns the chosen file without loading the archive, and cleans up', async () => {
    const path = await save(
      'book.cbr',
      buildRar([
        { name: '1.jpg', data: 'first' },
        { name: 'pages/第一話 2.jpg', data: 'second' },
      ]),
    );

    expect(await text(readRarEntry(path, named('pages/第一話 2.jpg'), LIMIT))).toBe('second');
    expect(vi.mocked(readFile).mock.calls.map(([target]) => target)).not.toContain(path);
    await expectNothingLeftBehind();
  });

  it('offers files only, never folders', async () => {
    const path = await save(
      'book.cbr',
      buildRar([
        { name: 'pages.jpg', directory: true },
        { name: '1.jpg', data: 'first' },
      ]),
    );
    const choose = vi.fn().mockReturnValue(undefined);

    await expect(readRarEntry(path, choose, LIMIT)).resolves.toBeNull();
    expect(choose).toHaveBeenCalledWith(['1.jpg']);
  });

  it('refuses a file that would expand past the limit before extracting any of it', async () => {
    const path = await save('book.cbr', buildRar([{ name: '1.jpg', data: 'tiny', declaredSize: LIMIT + 1 }]));

    await expect(readRarEntry(path, named('1.jpg'), LIMIT)).resolves.toBeNull();
    await expectNothingLeftBehind();
  });

  it('judges the file that extraction would take when two share a name', async () => {
    const path = await save(
      'book.cbr',
      buildRar([
        { name: '1.jpg', data: 'x'.repeat(LIMIT + 1) },
        { name: '1.jpg', data: 'small' },
      ]),
    );

    await expect(readRarEntry(path, named('1.jpg'), LIMIT)).resolves.toBeNull();
  });

  it('never lets the archive choose where a file is written', async () => {
    const path = await save('book.cbr', buildRar([{ name: '../../escaped.jpg', data: 'escaped' }]));

    await readRarEntry(path, ([name]) => name, LIMIT).catch(() => null);

    expect(await readdir(workspace)).toEqual(['book.cbr', 'tmp']);
    await expectNothingLeftBehind();
  });

  it('still reads an archive whose end is damaged', async () => {
    const path = await save('book.cbr', buildRar([{ name: '1.jpg', data: 'first' }], { damagedEnd: true }));

    expect(await text(readRarEntry(path, named('1.jpg'), LIMIT))).toBe('first');
  });

  it('fails on a file that is not a RAR, and the next one still opens', async () => {
    const broken = await save('broken.cbr', Buffer.from('not an archive'));
    const good = await save('good.cbr', buildRar([{ name: '1.jpg', data: 'first' }]));

    await expect(readRarEntry(broken, named('1.jpg'), LIMIT)).rejects.toThrow();
    expect(await text(readRarEntry(good, named('1.jpg'), LIMIT))).toBe('first');
  });
});

describe('readSevenZipEntry', () => {
  it('returns the chosen file without loading the archive, and cleans up', async () => {
    const path = await save('book.cb7', await buildSevenZip({ '1.jpg': 'first', 'pages/第一話 2.jpg': 'second' }));

    expect(await text(readSevenZipEntry(path, named('pages/第一話 2.jpg'), LIMIT))).toBe('second');
    expect(vi.mocked(readFile).mock.calls.map(([target]) => target)).not.toContain(path);
    await expectNothingLeftBehind();
  });

  it('offers files only, never folders', async () => {
    const path = await save('book.cb7', await buildSevenZip({ 'pages.jpg/1.jpg': 'first' }));
    const choose = vi.fn().mockReturnValue(undefined);

    await expect(readSevenZipEntry(path, choose, LIMIT)).resolves.toBeNull();
    expect(choose).toHaveBeenCalledWith(['pages.jpg/1.jpg']);
  });

  it('refuses a file that would expand past the limit', async () => {
    const path = await save('book.cb7', await buildSevenZip({ '1.jpg': 'x'.repeat(LIMIT + 1) }));

    await expect(readSevenZipEntry(path, named('1.jpg'), LIMIT)).resolves.toBeNull();
    await expectNothingLeftBehind();
  });

  it('takes every name literally', async () => {
    const names = ['-dash.jpg', '@list.jpg', 'star*.jpg', 'who?.jpg'];
    const path = await save('book.cb7', await buildSevenZip({ ...Object.fromEntries(names.map((name) => [name, name])), 'whom.jpg': 'other' }));

    for (const name of names) expect(await text(readSevenZipEntry(path, named(name), LIMIT))).toBe(name);
  });

  it('opens only the archive it was given when the name reads as a pattern', async () => {
    const path = await save('who?.cb7', await buildSevenZip({ '1.jpg': 'asked for' }));
    await save('whom.cb7', await buildSevenZip({ '1.jpg': 'another comic' }));

    expect(await text(readSevenZipEntry(path, named('1.jpg'), LIMIT))).toBe('asked for');
  });

  it('follows a link to an archive in another folder', async () => {
    await mkdir(join(workspace, 'elsewhere'));
    await save('elsewhere/real.cb7', await buildSevenZip({ '1.jpg': 'first' }));
    await symlink(join(workspace, 'elsewhere/real.cb7'), join(workspace, 'linked.cb7'));

    expect(await text(readSevenZipEntry(join(workspace, 'linked.cb7'), named('1.jpg'), LIMIT))).toBe('first');
  });

  it.each([
    ['its files', []],
    ['its file names too', ['-mhe=on']],
  ])('gives up on an archive that encrypts %s, without waiting for a password', async (_what, switches) => {
    const path = await save('book.cb7', await buildSevenZip({ '1.jpg': 'first' }, ['-psecret', ...switches]));

    await expect(readSevenZipEntry(path, named('1.jpg'), LIMIT).catch(() => null)).resolves.toBeNull();
    await expectNothingLeftBehind();
  });

  it('gives up on a file that is not an archive, and the next one still opens', async () => {
    const broken = await save('broken.cb7', Buffer.from('not an archive'));
    const good = await save('good.cb7', await buildSevenZip({ '1.jpg': 'first' }));

    await expect(readSevenZipEntry(broken, named('1.jpg'), LIMIT).catch(() => null)).resolves.toBeNull();
    expect(await text(readSevenZipEntry(good, named('1.jpg'), LIMIT))).toBe('first');
  });
});

describe('parseSevenZipListing', () => {
  const list = (attributes: string) => parseSevenZipListing(['----------', 'Path = 1.jpg', 'Size = 5', `Attributes = ${attributes}`]);

  it.each(['A', 'RA', '', 'A -rw-r--r--'])('reads "%s" as a file', (attributes) => {
    expect(list(attributes)).toEqual([{ name: '1.jpg', sizeBytes: 5, isReadable: true }]);
  });

  it.each(['D', 'D drwxr-xr-x', 'RHD', 'A lrwxr-xr-x'])('reads "%s" as a folder or link', (attributes) => {
    expect(list(attributes)[0]).toMatchObject({ isReadable: false });
  });

  it('ignores what comes before the entries, including the archive itself', () => {
    const lines = ['  0%    7-Zip (z)', '--', 'Path = /mount/book.cb7', 'Type = 7z', '', '----------', 'Path = a = b.jpg', 'Size = 1'];
    expect(parseSevenZipListing(lines)).toEqual([{ name: 'a = b.jpg', sizeBytes: 1, isReadable: true }]);
  });

  it('counts a file that needs a password as unreadable', () => {
    expect(parseSevenZipListing(['----------', 'Path = 1.jpg', 'Size = 5', 'Attributes = A', 'Encrypted = +'])[0]).toMatchObject({
      isReadable: false,
    });
  });

  it('gives an entry without a size none that would fit a limit', () => {
    expect(parseSevenZipListing(['----------', 'Path = 1.jpg', 'Size = '])[0]?.sizeBytes).toBeNaN();
  });
});
