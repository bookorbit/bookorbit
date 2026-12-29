import { ZipArchive } from 'archiver';
import { createWriteStream } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { XMLParser } from 'fast-xml-parser';
import * as unzipper from 'unzipper';

import { ComicFormatExtractor } from '../../../metadata/extractors/comic-format.extractor';
import { createBookWriteFieldMask } from '../../file-write.constants';
import type { BookWritePayload } from '../../interfaces/book-write-payload.interface';
import { CbzFormatWriter } from './cbz-format-writer';

/**
 * Every element ComicInfo defines, with the values a plain copy would damage: leading zeros, a trailing
 * zero, a number in scientific notation, a month without a day, a barcode that is no ISBN, two links.
 */
const COMIC_INFO_TAGS = {
  Title: 'The Promise',
  Series: 'Little Nemo',
  Number: '003',
  Count: '12',
  Volume: '1991',
  AlternateSeries: 'Crossover',
  AlternateNumber: '001',
  AlternateCount: '4',
  Summary: 'A dream.',
  Notes: 'Tagged by hand',
  Year: '1991',
  Month: '7',
  Writer: 'Writer One, Writer Two',
  Penciller: 'Penciller One',
  Inker: 'Inker One',
  Colorist: 'Colorist One',
  Letterer: 'Letterer One',
  CoverArtist: 'Cover Artist One',
  Editor: 'Editor One',
  Translator: 'Translator One',
  Publisher: 'Publisher One',
  Imprint: 'Imprint One',
  Genre: 'Fantasy',
  Tags: 'dream',
  Web: 'https://metron.cloud/issue/little-nemo-1991-3/ https://www.example.com/nemo',
  PageCount: '24',
  LanguageISO: 'en',
  Format: 'Annual',
  BlackAndWhite: 'No',
  Manga: 'YesAndRightToLeft',
  Characters: 'Nemo',
  Teams: 'Dreamers',
  Locations: 'Slumberland',
  ScanInformation: '1e3',
  StoryArc: 'The Dream',
  StoryArcNumber: '1.10',
  SeriesGroup: 'Classics',
  AgeRating: 'Teen',
  CommunityRating: '4.3',
  MainCharacterOrTeam: 'Nemo',
  Review: 'Good &#38; a caf&#233;',
  GTIN: '761941200019',
} as const;

const COMIC_INFO_XML = [
  '<?xml version="1.0"?><ComicInfo>',
  ...Object.entries(COMIC_INFO_TAGS).map(([tag, value]) => `<${tag}>${value}</${tag}>`),
  '<Pages><Page Image="0" Type="FrontCover" Bookmark="A &amp; B" /><Page Image="01" DoublePage="true" /></Pages>',
  '</ComicInfo>',
].join('');

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false, htmlEntities: true });

let testRoot: string;

beforeEach(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'bookorbit-comic-info-'));
});

afterEach(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

async function writeComic(entries: Record<string, string>): Promise<string> {
  const filePath = join(testRoot, 'comic.cbz');
  const output = createWriteStream(filePath);
  const archive = new ZipArchive({ zlib: { level: 6 } });

  await new Promise<void>((resolve, reject) => {
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    for (const [name, content] of Object.entries(entries)) archive.append(Buffer.from(content), { name });
    void archive.finalize();
  });
  return filePath;
}

async function readEntry(filePath: string, name: string): Promise<string | undefined> {
  const zip = await unzipper.Open.file(filePath);
  return (await zip.files.find((entry) => entry.path === name)?.buffer())?.toString('utf-8');
}

function tagsOf(xml: string): Record<string, unknown> {
  const { ComicInfo } = parser.parse(xml) as { ComicInfo: Record<string, unknown> };
  return Object.fromEntries(Object.entries(ComicInfo).filter(([key]) => !key.startsWith('@_')));
}

/** What a scan stores for the file, in the shape write-back loads it again. */
async function scan(filePath: string): Promise<BookWritePayload> {
  const { comicMetadata, ...data } = (await new ComicFormatExtractor('cbz').extract(filePath, { cover: false }))!;
  return {
    ...(data as BookWritePayload),
    comicIssueNumber: comicMetadata?.issueNumber ?? null,
    comicVolumeName: comicMetadata?.volumeName ?? null,
    comicPencillers: comicMetadata?.pencillers ?? [],
    comicInkers: comicMetadata?.inkers ?? [],
    comicColorists: comicMetadata?.colorists ?? [],
    comicLetterers: comicMetadata?.letterers ?? [],
    comicCoverArtists: comicMetadata?.coverArtists ?? [],
    comicCharacters: comicMetadata?.characters ?? [],
    comicTeams: comicMetadata?.teams ?? [],
    comicLocations: comicMetadata?.locations ?? [],
    comicStoryArcs: comicMetadata?.storyArcs ?? [],
  };
}

async function write(filePath: string, payload: BookWritePayload): Promise<void> {
  const fieldMask = createBookWriteFieldMask();
  // The service leaves out a field BookOrbit holds nothing for and never wrote. Here that is the file's
  // own rating and page count, which a scan does not store, and its barcode, which is no ISBN.
  for (const field of ['rating', 'pageCount', 'isbn13'] as const) if (payload[field] == null) fieldMask.delete(field);
  await new CbzFormatWriter().write(filePath, payload, { fieldMask, dryRun: false });
}

describe('ComicInfo round trip', () => {
  it('changes nothing but the edited title in a fully tagged comic', async () => {
    const filePath = await writeComic({ 'ComicInfo.xml': COMIC_INFO_XML, '001.jpg': 'page' });

    await write(filePath, { ...(await scan(filePath)), title: 'A New Title' });

    const written = tagsOf((await readEntry(filePath, 'ComicInfo.xml'))!);
    expect(written).toEqual({ ...tagsOf(COMIC_INFO_XML), Title: 'A New Title' });
  });

  it('stays the same however often it is written', async () => {
    const filePath = await writeComic({ 'ComicInfo.xml': COMIC_INFO_XML, '001.jpg': 'page' });
    await write(filePath, await scan(filePath));
    const first = await readEntry(filePath, 'ComicInfo.xml');

    await write(filePath, await scan(filePath));

    expect(await readEntry(filePath, 'ComicInfo.xml')).toBe(first);
  });

  it('leaves a ComicInfo.xml inside a folder alone, since a scan never reads it', async () => {
    const filePath = await writeComic({ 'Little Nemo 003/ComicInfo.xml': COMIC_INFO_XML, 'Little Nemo 003/001.jpg': 'page' });

    await write(filePath, { ...(await scan(filePath)), title: 'A New Title' });

    expect(await readEntry(filePath, 'Little Nemo 003/ComicInfo.xml')).toBe(COMIC_INFO_XML);
    expect(tagsOf((await readEntry(filePath, 'ComicInfo.xml'))!)).toEqual({ Title: 'A New Title' });
  });
});
