import { readFile } from 'fs/promises';
import { XMLParser } from 'fast-xml-parser';
import { createExtractorFromData, UnrarError } from 'node-unrar-js';
import { parseSeriesIndex } from '@bookorbit/types';
import { extractCbzZipEntry, isSupportedCbzZipCompression, readCbzZipIndex } from '../../../common/cbz-zip-reader';
import { getSevenZip } from '../../../common/sevenzip';
import { identifyComicInfoLink, splitComicInfoWeb, type ComicInfoLinkProviderKey } from '../../../common/utils/comic-info-web.utils';
import { parsePublishedDateKey, parsePublishedYear } from '../../../common/utils/published-date.utils';
import { normalizeSeriesTotalBooks } from '../../../common/utils/series-total-books.utils';
import { cleanupSevenZipArtifacts, createSevenZipTempId, type SevenZipInstance } from './sevenzip-vfs';

export interface ParsedCbzComicMetadata {
  issueNumber: string | null;
  volumeName: string | null;
  pencillers: string[];
  inkers: string[];
  colorists: string[];
  letterers: string[];
  coverArtists: string[];
  characters: string[];
  teams: string[];
  locations: string[];
  storyArcs: string[];
}

export interface ParsedCbzMetadata {
  title: string | null;
  subtitle: string | null;
  seriesName: string | null;
  seriesIndex: string | null;
  /** Total books the tagger recorded for the series, from ComicInfo Count or ComicBookInfo numberOfIssues. */
  seriesTotalBooks: number | null;
  description: string | null;
  publisher: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  /** Only when the year and month are known and the day is not. */
  publishedMonth: number | null;
  language: string | null;
  pageCount: number | null;
  rating: number | null;
  isbn10: string | null;
  isbn13: string | null;
  authors: { name: string; sortName: string | null }[];
  genres: string[];
  tags: string[];
  googleBooksId: string | null;
  goodreadsId: string | null;
  amazonId: string | null;
  hardcoverId: string | null;
  hardcoverEditionId: string | null;
  openLibraryId: string | null;
  ranobedbId: string | null;
  koboId: string | null;
  comicvineId: string | null;
  lubimyczytacId: string | null;
  aladinId: string | null;
  itunesId: string | null;
  comicMetadata: ParsedCbzComicMetadata | null;
}

function monthOrNull(year: number | null, month: number | null): number | null {
  return year !== null && month !== null && Number.isInteger(month) && month >= 1 && month <= 12 ? month : null;
}

// ── Parsers ───────────────────────────────────────────────────────────────────

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  htmlEntities: true,
});

function splitDelimited(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseProjectxManagedNotes(notes: string | null): Map<string, string> {
  const fields = new Map<string, string>();
  if (!notes) return fields;

  for (const line of notes.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^\[bookorbit:([^\]]+)\]\s*(.*)$/);
    if (!match) continue;
    const [, key, value] = match;
    fields.set(key, value.trim());
  }

  return fields;
}

function parseProviderIdsFromWeb(web: string | null): Partial<Record<ComicInfoLinkProviderKey, string>> {
  const ids: Partial<Record<ComicInfoLinkProviderKey, string>> = {};
  for (const link of splitComicInfoWeb(web)) {
    const provider = identifyComicInfoLink(link);
    if (provider) ids[provider.key] ??= provider.id;
  }
  return ids;
}

function parseComicVineIdFromNotes(notes: string | null): string | null {
  if (!notes) return null;
  // ComicTagger writes "using info from <source> on <date>. [Issue ID 140529]" for every metadata
  // source it supports, so the id only belongs to Comic Vine when that source names it.
  return /using info from Comic\s*Vine\b[^[]*\[Issue ID (\d+)\]/i.exec(notes)?.[1] ?? null;
}

function parseCbxRating(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(5, Math.max(0, parsed));
}

function parseIsbn13(value: string | null): string | null {
  if (!value) return null;
  const digits = value.replace(/[^\d]/g, '');
  return digits.length === 13 ? digits : null;
}

function parseComicInfoXml(xmlBuf: Buffer): ParsedCbzMetadata | null {
  try {
    const parsed = xmlParser.parse(xmlBuf.toString('utf-8')) as Record<string, unknown>;
    const ci = parsed['ComicInfo'] as Record<string, unknown> | undefined;
    if (!ci) return null;

    const str = (key: string): string | null => {
      const v = ci[key];
      if (v == null || v === '') return null;
      const s = typeof v === 'string' ? v : JSON.stringify(v);
      return s.trim() || null;
    };
    const num = (key: string) => {
      const v = parseFloat(str(key) ?? '');
      return isNaN(v) ? null : v;
    };

    const writers = splitDelimited(str('Writer'));
    const rawYear = num('Year');
    const year = rawYear !== null ? (parsePublishedYear(Math.floor(rawYear)) ?? null) : null;
    const month = num('Month');
    const day = num('Day');
    const publishedDate =
      year !== null && month !== null && day !== null
        ? (parsePublishedDateKey(`${year}-${String(Math.floor(month)).padStart(2, '0')}-${String(Math.floor(day)).padStart(2, '0')}`) ?? null)
        : null;
    const notesText = str('Notes');
    const managedNotes = parseProjectxManagedNotes(notesText);
    const providerIdsFromWeb = parseProviderIdsFromWeb(str('Web'));
    const comicvineId = managedNotes.get('comicvineId') ?? providerIdsFromWeb.comicvineId ?? parseComicVineIdFromNotes(notesText) ?? null;

    const genres = splitDelimited(str('Genre'));
    const tags = splitDelimited(str('Tags'));
    const uniqueGenres = [...new Set(genres)];
    const uniqueTags = [...new Set(tags)];

    const pencillers = splitDelimited(str('Penciller'));
    const inkers = splitDelimited(str('Inker'));
    const colorists = splitDelimited(str('Colorist'));
    const letterers = splitDelimited(str('Letterer'));
    const coverArtists = splitDelimited(str('CoverArtist'));
    const characters = splitDelimited(str('Characters'));
    const teams = splitDelimited(str('Teams'));
    const locations = splitDelimited(str('Locations'));
    const storyArcs = splitDelimited(str('StoryArc'));

    const hasComicFields =
      str('Number') !== null ||
      str('Series') !== null ||
      pencillers.length > 0 ||
      inkers.length > 0 ||
      colorists.length > 0 ||
      letterers.length > 0 ||
      coverArtists.length > 0 ||
      characters.length > 0 ||
      teams.length > 0 ||
      locations.length > 0 ||
      storyArcs.length > 0;

    return {
      title: str('Title'),
      subtitle: managedNotes.get('subtitle') ?? null,
      seriesName: str('Series'),
      seriesIndex: parseSeriesIndex(str('Number')),
      seriesTotalBooks: normalizeSeriesTotalBooks(num('Count')) ?? null,
      description: str('Summary') ?? str('Description'),
      publisher: str('Publisher'),
      publishedDate,
      publishedYear: year,
      publishedMonth: publishedDate ? null : monthOrNull(year, month),
      language: str('LanguageISO'),
      pageCount: num('PageCount'),
      rating: parseCbxRating(str('CommunityRating')),
      isbn10: managedNotes.get('isbn10') ?? null,
      isbn13: parseIsbn13(str('GTIN')),
      authors: writers.map((name) => ({ name, sortName: null })),
      genres: uniqueGenres,
      tags: uniqueTags,
      googleBooksId: managedNotes.get('googleBooksId') ?? providerIdsFromWeb.googleBooksId ?? null,
      goodreadsId: managedNotes.get('goodreadsId') ?? providerIdsFromWeb.goodreadsId ?? null,
      amazonId: managedNotes.get('amazonId') ?? providerIdsFromWeb.amazonId ?? null,
      hardcoverId: managedNotes.get('hardcoverId') ?? providerIdsFromWeb.hardcoverId ?? null,
      hardcoverEditionId: managedNotes.get('hardcoverEditionId') ?? null,
      openLibraryId: managedNotes.get('openLibraryId') ?? providerIdsFromWeb.openLibraryId ?? null,
      ranobedbId: managedNotes.get('ranobedbId') ?? null,
      koboId: managedNotes.get('koboId') ?? providerIdsFromWeb.koboId ?? null,
      comicvineId,
      lubimyczytacId: managedNotes.get('lubimyczytacId') ?? null,
      aladinId: managedNotes.get('aladinId') ?? null,
      itunesId: null,
      comicMetadata: hasComicFields
        ? {
            issueNumber: str('Number'),
            volumeName: str('Volume'),
            pencillers,
            inkers,
            colorists,
            letterers,
            coverArtists,
            characters,
            teams,
            locations,
            storyArcs,
          }
        : null,
    };
  } catch {
    return null;
  }
}

function parseComicBookInfoJson(comment: string): ParsedCbzMetadata | null {
  try {
    const data = JSON.parse(comment) as Record<string, unknown>;
    const cbi = data['ComicBookInfo/1.0'] as Record<string, unknown> | undefined;
    if (!cbi) return null;

    const writers = ((cbi['credits'] as { person: string; role: string }[]) ?? [])
      .filter((c) => c.role === 'Writer')
      .map((c) => ({ name: c.person, sortName: null }));

    const genres = [...new Set(splitDelimited(typeof cbi['genre'] === 'string' ? cbi['genre'] : null))];
    const tags = ((cbi['tags'] as string[]) ?? []).filter(Boolean);

    const publicationYear = parsePublishedYear(cbi['publicationYear']) ?? null;
    const publicationMonth = Number(cbi['publicationMonth']);
    const publicationDay = Number(cbi['publicationDay']);
    const publishedDate =
      publicationYear !== null && Number.isInteger(publicationMonth) && Number.isInteger(publicationDay)
        ? (parsePublishedDateKey(`${publicationYear}-${String(publicationMonth).padStart(2, '0')}-${String(publicationDay).padStart(2, '0')}`) ??
          null)
        : null;

    return {
      title: (cbi['title'] as string) ?? null,
      subtitle: null,
      seriesName: (cbi['series'] as string) ?? null,
      seriesIndex: parseSeriesIndex(cbi['issue']),
      seriesTotalBooks: normalizeSeriesTotalBooks(cbi['numberOfIssues']) ?? null,
      description: (cbi['comments'] as string) ?? null,
      publisher: (cbi['publisher'] as string) ?? null,
      publishedDate,
      publishedYear: publicationYear,
      publishedMonth: publishedDate ? null : monthOrNull(publicationYear, publicationMonth),
      language: null,
      pageCount: null,
      rating: null,
      isbn10: null,
      isbn13: null,
      authors: writers,
      genres,
      tags,
      googleBooksId: null,
      goodreadsId: null,
      amazonId: null,
      hardcoverId: null,
      hardcoverEditionId: null,
      openLibraryId: null,
      ranobedbId: null,
      koboId: null,
      comicvineId: null,
      lubimyczytacId: null,
      aladinId: null,
      itunesId: null,
      comicMetadata: null,
    };
  } catch {
    return null;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/** ComicInfo.xml is a few kilobytes of text; this leaves room for a long summary and no more. */
const MAX_COMIC_INFO_BYTES = 8 * 1024 * 1024;

/**
 * Extract metadata from a CBZ file.
 * Tries ComicInfo.xml first (embedded file), then ComicBookInfo JSON (ZIP comment).
 */
export async function extractCbzMetadata(absolutePath: string): Promise<ParsedCbzMetadata | null> {
  try {
    const index = await readCbzZipIndex(absolutePath);
    if (!index) return null;

    const comicInfoEntry = index.entries.find((entry) => entry.name.toLowerCase() === 'comicinfo.xml' && isSupportedCbzZipCompression(entry));
    if (comicInfoEntry) {
      const comicInfoBuf = await extractCbzZipEntry(absolutePath, comicInfoEntry, MAX_COMIC_INFO_BYTES);
      if (comicInfoBuf) {
        const parsed = parseComicInfoXml(comicInfoBuf);
        if (parsed) return parsed;
      }
    }

    if (index.comment) {
      const parsed = parseComicBookInfoJson(index.comment);
      if (parsed) return parsed;
    }

    return null;
  } catch {
    return null;
  }
}

/** Extract ComicInfo.xml metadata from a CBR (RAR) file. */
export async function extractCbrMetadata(absolutePath: string): Promise<ParsedCbzMetadata | null> {
  try {
    const buf = await readFile(absolutePath);
    const ab = toArrayBuffer(buf);

    const extractor = await createExtractorFromData({ data: ab });
    const { files } = extractor.extract({ files: (h) => h.name.toLowerCase() === 'comicinfo.xml' });

    let xmlBuf: Buffer | undefined;
    try {
      for (const file of files) {
        if (!file.fileHeader.flags.directory && file.extraction) xmlBuf = Buffer.from(file.extraction);
      }
    } catch (err) {
      // Some RAR 1.5 archives throw ERAR_BAD_DATA at the end-of-archive marker.
      // If we already extracted the file we needed, use it.
      if (!(err instanceof UnrarError)) throw err;
    }

    return xmlBuf ? parseComicInfoXml(xmlBuf) : null;
  } catch {
    return null;
  }
}

/** Extract ComicInfo.xml metadata from a CB7 (7-Zip) file. */
export async function extractCb7Metadata(absolutePath: string): Promise<ParsedCbzMetadata | null> {
  let sz: SevenZipInstance | null = null;
  let archivePath: string | null = null;
  let outDir: string | null = null;

  try {
    sz = await getSevenZip();
    const buf = await readFile(absolutePath);

    const id = createSevenZipTempId('meta');
    archivePath = `/${id}`;
    outDir = `/${id}_out`;

    const fd = sz.FS.open(archivePath, 'w+');
    sz.FS.write(fd, buf, 0, buf.length);
    sz.FS.close(fd);

    try {
      sz.FS.mkdir(outDir);
    } catch {
      // already exists
    }

    // Extract only ComicInfo.xml — avoids decompressing the whole solid block.
    sz.callMain(['e', archivePath, `-o${outDir}`, 'ComicInfo.xml', '-y']);

    let result: ParsedCbzMetadata | null = null;
    try {
      const xmlData = sz.FS.readFile(`${outDir}/ComicInfo.xml`);
      result = parseComicInfoXml(Buffer.from(xmlData));
    } catch {
      // ComicInfo.xml not present — that's fine
    }

    return result;
  } catch {
    return null;
  } finally {
    if (sz && archivePath && outDir) {
      cleanupSevenZipArtifacts(sz, archivePath, outDir);
    }
  }
}
