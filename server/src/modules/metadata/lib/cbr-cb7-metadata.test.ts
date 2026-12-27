import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { buildRar, buildSevenZip } from '../../../common/test-utils/archive-fixtures';
import { extractCb7Metadata, extractCbrMetadata } from './cbz-metadata';

const COMIC_INFO = '<ComicInfo><Title>Night Shift</Title><Series>Harbor</Series><Number>3</Number></ComicInfo>';

const FORMATS = [
  {
    format: 'cbr',
    extract: extractCbrMetadata,
    build: (files: Record<string, string>) => Promise.resolve(buildRar(Object.entries(files).map(([name, data]) => ({ name, data })))),
  },
  { format: 'cb7', extract: extractCb7Metadata, build: (files: Record<string, string>) => buildSevenZip(files) },
];

describe.each(FORMATS)('ComicInfo.xml in a $format', ({ format, extract, build }) => {
  let workspace: string;
  let path: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), `bookorbit-${format}-metadata-`));
    path = join(workspace, `book.${format}`);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it.each(['ComicInfo.xml', 'comicinfo.XML'])('is read as %s', async (name) => {
    await writeFile(path, await build({ '1.jpg': 'page', [name]: COMIC_INFO }));

    await expect(extract(path)).resolves.toMatchObject({ title: 'Night Shift', seriesName: 'Harbor', seriesIndex: '3' });
  });

  it('only counts at the top of the archive', async () => {
    await writeFile(path, await build({ '1.jpg': 'page', 'extras/ComicInfo.xml': COMIC_INFO }));

    await expect(extract(path)).resolves.toBeNull();
  });

  it('is null when missing, and for a file that cannot be opened', async () => {
    await writeFile(path, await build({ '1.jpg': 'page' }));
    await expect(extract(path)).resolves.toBeNull();

    await writeFile(path, 'not an archive');
    await expect(extract(path)).resolves.toBeNull();
  });
});
