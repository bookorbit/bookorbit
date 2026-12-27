import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { buildRar } from '../../../common/test-utils/archive-fixtures';
import { extractCbrCover } from './cover-cbr';

describe('extractCbrCover', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'bookorbit-cover-cbr-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** Every file holds its own name, so a cover says which page it came from. */
  async function coverOf(names: string[]): Promise<string | undefined> {
    const path = join(workspace, 'book.cbr');
    await writeFile(path, buildRar(names.map((name) => ({ name, data: name }))));
    return (await extractCbrCover(path))?.toString();
  }

  it('picks the naturally-sorted first visible image', async () => {
    expect(await coverOf(['10.jpg', '2.jpg', '.hidden.jpg', '__MACOSX/._1.jpg', 'ComicInfo.xml'])).toBe('2.jpg');
  });

  it('chooses a complete base filename before a filename that extends its stem', async () => {
    expect(await coverOf(['IMG_0004_Seite_001_1L.jpg', 'IMG.jpg'])).toBe('IMG.jpg');
  });

  it('returns null when the archive has no visible image', async () => {
    expect(await coverOf(['notes.txt', '.hidden.jpg'])).toBeUndefined();
  });

  it('returns null for a file that is not a RAR, or is missing', async () => {
    const path = join(workspace, 'broken.cbr');
    await writeFile(path, 'not an archive');

    await expect(extractCbrCover(path)).resolves.toBeNull();
    await expect(extractCbrCover(join(workspace, 'missing.cbr'))).resolves.toBeNull();
  });
});
