import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { buildSevenZip } from '../../../common/test-utils/archive-fixtures';
import { extractCb7Cover } from './cover-cb7';

describe('extractCb7Cover', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'bookorbit-cover-cb7-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** Every file holds its own name, so a cover says which page it came from. */
  async function coverOf(names: string[]): Promise<string | undefined> {
    const path = join(workspace, 'book.cb7');
    await writeFile(path, await buildSevenZip(Object.fromEntries(names.map((name) => [name, name]))));
    return (await extractCb7Cover(path))?.toString();
  }

  it('picks the naturally-sorted first visible image', async () => {
    expect(await coverOf(['10.jpg', '2.jpg', '.hidden.jpg', '__MACOSX/._1.jpg', 'ComicInfo.xml'])).toBe('2.jpg');
  });

  it('orders by file name before folder, as the reader does', async () => {
    expect(await coverOf(['a/2.jpg', 'b/1.jpg', 'c/1.jpg'])).toBe('b/1.jpg');
  });

  it('returns null when the archive has no image', async () => {
    expect(await coverOf(['notes.txt'])).toBeUndefined();
  });

  it('returns null for a file that is not a 7z, or is missing', async () => {
    const path = join(workspace, 'broken.cb7');
    await writeFile(path, 'not an archive');

    await expect(extractCb7Cover(path)).resolves.toBeNull();
    await expect(extractCb7Cover(join(workspace, 'missing.cb7'))).resolves.toBeNull();
  });
});
