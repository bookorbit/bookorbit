import { XMLParser, XMLBuilder } from 'fast-xml-parser';

import type { BookWritePayload, BookWritePayloadKey } from '../../interfaces/book-write-payload.interface';
import { COMIC_INFO_MANAGED_NOTES_KEYS, COMIC_INFO_PROVIDER_ID_KEYS, COMIC_INFO_PROVIDER_WEB_URL_BUILDERS } from '../../file-write.constants';
import { identifyComicInfoLink, splitComicInfoWeb } from '../../../../common/utils/comic-info-web.utils';
import { htmlToPlainText } from '../../../../common/utils/html-to-text.utils';
import { parsePublishedDateKey } from '../../../../common/utils/published-date.utils';
import { isRunYearQualifiedName } from '../../../../common/utils/series-run-year.utils';

type ComicInfoObject = Record<string, unknown>;

// ComicInfo elements are an xs:sequence, so a document only validates when they appear in this
// order. Listed per v2.1; v2.0 is the same order minus the elements it does not define.
const COMIC_INFO_ELEMENT_ORDER = [
  'Title',
  'Series',
  'Number',
  'Count',
  'Volume',
  'AlternateSeries',
  'AlternateNumber',
  'AlternateCount',
  'Summary',
  'Notes',
  'Year',
  'Month',
  'Day',
  'Writer',
  'Penciller',
  'Inker',
  'Colorist',
  'Letterer',
  'CoverArtist',
  'Editor',
  'Translator',
  'Publisher',
  'Imprint',
  'Genre',
  'Tags',
  'Web',
  'PageCount',
  'LanguageISO',
  'Format',
  'BlackAndWhite',
  'Manga',
  'Characters',
  'Teams',
  'Locations',
  'ScanInformation',
  'StoryArc',
  'StoryArcNumber',
  'SeriesGroup',
  'AgeRating',
  'Pages',
  'CommunityRating',
  'MainCharacterOrTeam',
  'Review',
  'GTIN',
] as const;

// Elements BookOrbit does not manage go back exactly as they were read: parsed as numbers, "001" would
// return as "1", and an undecoded "&#233;" would be escaped a second time.
const PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  trimValues: true,
  htmlEntities: true,
});

const BUILDER = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  format: true,
  indentBy: '  ',
  suppressBooleanAttributes: false,
});

function parseComicInfoXml(xml: string): ComicInfoObject {
  try {
    const parsed = PARSER.parse(xml) as { ComicInfo?: ComicInfoObject };
    return parsed.ComicInfo ?? {};
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return {};
  }
}

export function buildComicInfoXml(existingXml: string | null, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>): string {
  const info: ComicInfoObject = existingXml ? parseComicInfoXml(existingXml) : {};

  setComicInfoField(info, fieldMask, 'title', 'Title', payload.title);
  setComicInfoField(info, fieldMask, 'description', 'Summary', payload.description, htmlToPlainText);
  setComicInfoField(info, fieldMask, 'publisher', 'Publisher', payload.publisher);
  setSeriesField(info, fieldMask, payload.seriesName);
  setIssueNumberField(info, fieldMask, payload);
  setVolumeField(info, fieldMask, payload);
  setComicInfoPublicationDate(info, fieldMask, payload);
  setComicInfoField(info, fieldMask, 'pageCount', 'PageCount', parseComicInfoInteger(payload.pageCount));
  setComicInfoField(info, fieldMask, 'language', 'LanguageISO', payload.language);
  setComicInfoField(info, fieldMask, 'authors', 'Writer', payload.authors?.length ? payload.authors.map((a) => a.name).join(', ') : null);
  setComicInfoField(info, fieldMask, 'genres', 'Genre', payload.genres?.length ? payload.genres.join(', ') : null);
  setComicInfoField(info, fieldMask, 'tags', 'Tags', payload.tags?.length ? payload.tags.join(', ') : null);
  setComicInfoField(info, fieldMask, 'rating', 'CommunityRating', payload.rating, formatRating);
  setComicInfoField(info, fieldMask, 'isbn13', 'GTIN', payload.isbn13);
  setComicInfoListField(info, fieldMask, 'comicPencillers', 'Penciller', payload.comicPencillers);
  setComicInfoListField(info, fieldMask, 'comicInkers', 'Inker', payload.comicInkers);
  setComicInfoListField(info, fieldMask, 'comicColorists', 'Colorist', payload.comicColorists);
  setComicInfoListField(info, fieldMask, 'comicLetterers', 'Letterer', payload.comicLetterers);
  setComicInfoListField(info, fieldMask, 'comicCoverArtists', 'CoverArtist', payload.comicCoverArtists);
  setComicInfoListField(info, fieldMask, 'comicCharacters', 'Characters', payload.comicCharacters);
  setComicInfoListField(info, fieldMask, 'comicTeams', 'Teams', payload.comicTeams);
  setComicInfoListField(info, fieldMask, 'comicLocations', 'Locations', payload.comicLocations);
  setComicInfoListField(info, fieldMask, 'comicStoryArcs', 'StoryArc', payload.comicStoryArcs);

  const hasProviderSelection = COMIC_INFO_PROVIDER_ID_KEYS.some((key) => fieldMask.has(key));
  if (hasProviderSelection) {
    const links = resolveWebLinks(typeof info['Web'] === 'string' ? info['Web'] : null, payload, fieldMask);
    if (links.length > 0) {
      info['Web'] = links.join(' ');
    } else {
      delete info['Web'];
    }
  }

  const hasManagedNotesSelection = COMIC_INFO_MANAGED_NOTES_KEYS.some((key) => fieldMask.has(key));
  if (hasManagedNotesSelection) {
    const existingNotes = typeof info['Notes'] === 'string' ? info['Notes'] : null;
    const notes = buildNotes(existingNotes, payload, fieldMask);
    if (notes != null) {
      info['Notes'] = notes;
    } else {
      delete info['Notes'];
    }
  }

  if (!info['@_xmlns:xsi']) {
    info['@_xmlns:xsi'] = 'http://www.w3.org/2001/XMLSchema-instance';
    info['@_xmlns:xsd'] = 'http://www.w3.org/2001/XMLSchema';
  }

  const xmlBody = BUILDER.build({ ComicInfo: orderComicInfoElements(info) });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${xmlBody}`;
}

function orderComicInfoElements(info: ComicInfoObject): ComicInfoObject {
  const ordered: ComicInfoObject = {};

  for (const [key, value] of Object.entries(info)) {
    if (key.startsWith('@_')) ordered[key] = value;
  }
  for (const key of COMIC_INFO_ELEMENT_ORDER) {
    if (key in info) ordered[key] = info[key];
  }
  for (const [key, value] of Object.entries(info)) {
    if (!(key in ordered)) ordered[key] = value;
  }

  return ordered;
}

function parseComicInfoInteger(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null;
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;

  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function setNumericComicInfoElement(info: ComicInfoObject, comicInfoKey: string, value: number | null): void {
  if (value == null) {
    delete info[comicInfoKey];
    return;
  }
  info[comicInfoKey] = value;
}

// BookOrbit and ComicInfo both count to five. Only an import stores a higher value, from a ten-point scale.
function formatRating(val: number): string {
  return Math.min(5, Math.max(0, val > 5 ? val / 2 : val)).toFixed(1);
}

function setSeriesField(info: ComicInfoObject, fieldMask: Set<BookWritePayloadKey>, seriesName: BookWritePayload['seriesName']): void {
  const existing = info['Series'];
  // Appending BookOrbit's run year would change how other readers identify this series.
  if (typeof existing === 'string' && isRunYearQualifiedName(seriesName, existing)) return;
  setComicInfoField(info, fieldMask, 'seriesName', 'Series', seriesName);
}

function setVolumeField(info: ComicInfoObject, fieldMask: Set<BookWritePayloadKey>, payload: BookWritePayload): void {
  // <Volume> is xs:int, but comicVolumeName holds a ComicVine volume name, which is usually a title
  // ("Bone"). Emitting that makes strict readers discard the whole document, so keep only integers,
  // and let a number the file already has stand when there is none to replace it with.
  const volume = parseComicInfoInteger(payload.comicVolumeName);
  if (volume === null && payload.comicVolumeName?.trim() && parseComicInfoInteger(info['Volume']) !== null) return;
  setComicInfoField(info, fieldMask, 'comicVolumeName', 'Volume', volume);
}

function setComicInfoPublicationDate(info: ComicInfoObject, fieldMask: Set<BookWritePayloadKey>, payload: BookWritePayload): void {
  const shouldWrite = fieldMask.has('publishedDate') || fieldMask.has('publishedYear');
  if (!shouldWrite) return;
  if (payload.publishedDate) {
    setNumericComicInfoElement(info, 'Year', parseComicInfoInteger(payload.publishedDate.slice(0, 4)));
    setNumericComicInfoElement(info, 'Month', parseComicInfoInteger(payload.publishedDate.slice(5, 7)));
    if (payload.publishedDatePrecision === 'month') delete info['Day'];
    else setNumericComicInfoElement(info, 'Day', parseComicInfoInteger(payload.publishedDate.slice(8, 10)));
    return;
  }
  if (payload.publishedYear != null) {
    const year = parseComicInfoInteger(payload.publishedYear);
    // A month without a day is no date BookOrbit can store, so it belongs to the file while the year stands.
    const keepsPartialDate = year !== null && parseComicInfoInteger(info['Year']) === year && !hasCompleteDate(info);
    setNumericComicInfoElement(info, 'Year', year);
    if (keepsPartialDate) return;
    delete info['Month'];
    delete info['Day'];
    return;
  }
  delete info['Year'];
  delete info['Month'];
  delete info['Day'];
}

function hasCompleteDate(info: ComicInfoObject): boolean {
  const [year, month, day] = ['Year', 'Month', 'Day'].map((key) => parseComicInfoInteger(info[key]));
  if (year == null || month == null || day == null) return false;
  return parsePublishedDateKey(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`) != null;
}

function setIssueNumberField(info: ComicInfoObject, fieldMask: Set<BookWritePayloadKey>, payload: BookWritePayload): void {
  const comicIssueNumber = payload.comicIssueNumber?.trim();
  if (fieldMask.has('comicIssueNumber')) {
    if (comicIssueNumber) {
      setComicInfoField(info, fieldMask, 'comicIssueNumber', 'Number', comicIssueNumber);
      return;
    }
    if (!fieldMask.has('seriesIndex')) {
      setComicInfoField(info, fieldMask, 'comicIssueNumber', 'Number', comicIssueNumber ?? null);
      return;
    }
  }

  setComicInfoField(info, fieldMask, 'seriesIndex', 'Number', payload.seriesIndex);
}

/**
 * The links Web ends up with: every link the file has, except one to a provider record the book no
 * longer points at, led by the book's own provider link when the file has none for that provider.
 */
function resolveWebLinks(existing: string | null, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>): string[] {
  const links = splitComicInfoWeb(existing).filter((link) => {
    const provider = identifyComicInfoLink(link);
    return provider === null || !fieldMask.has(provider.key) || payload[provider.key] === provider.id;
  });

  const key = COMIC_INFO_PROVIDER_ID_KEYS.find((candidate) => fieldMask.has(candidate) && payload[candidate]);
  if (key && !links.some((link) => identifyComicInfoLink(link)?.key === key)) {
    links.unshift(COMIC_INFO_PROVIDER_WEB_URL_BUILDERS[key](payload[key]!));
  }
  return links;
}

function buildNotes(existing: string | null, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>): string | null {
  const lines: string[] = [];
  const existingManaged = new Map<string, string>();
  const managedKeys = new Set(COMIC_INFO_MANAGED_NOTES_KEYS.map((k) => String(k)));

  if (existing) {
    for (const line of existing.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      const match = trimmed.match(/^\[bookorbit:([^\]]+)\]\s*(.*)$/);
      if (match) {
        const [, key, value] = match;
        if (managedKeys.has(key)) {
          existingManaged.set(key, value);
        } else {
          lines.push(trimmed);
        }
        continue;
      }
      lines.push(trimmed);
    }
  }

  const ids: [BookWritePayloadKey, string | null][] = COMIC_INFO_MANAGED_NOTES_KEYS.map((key) => [key, resolveManagedTextField(payload, key)]);

  for (const [key, val] of ids) {
    if (fieldMask.has(key)) {
      if (val != null && val !== '') lines.push(`[bookorbit:${key}] ${val}`);
      continue;
    }

    const existingVal = existingManaged.get(String(key));
    if (existingVal != null && existingVal !== '') {
      lines.push(`[bookorbit:${key}] ${existingVal}`);
    }
  }

  return lines.length > 0 ? lines.join('\n') : null;
}

function resolveManagedTextField(payload: BookWritePayload, key: BookWritePayloadKey): string | null {
  const value = payload[key];
  return typeof value === 'string' ? value : null;
}

function setComicInfoListField(
  info: ComicInfoObject,
  fieldMask: Set<BookWritePayloadKey>,
  key: BookWritePayloadKey,
  comicInfoKey: string,
  values: string[] | null | undefined,
): void {
  setComicInfoField(
    info,
    fieldMask,
    key,
    comicInfoKey,
    values
      ?.map((value) => value.trim())
      .filter(Boolean)
      .join(', ') ?? null,
  );
}

function setComicInfoField<TValue>(
  info: ComicInfoObject,
  fieldMask: Set<BookWritePayloadKey>,
  key: BookWritePayloadKey,
  comicInfoKey: string,
  value: TValue | null | undefined,
  formatter?: (value: TValue) => string | number,
): void {
  if (!fieldMask.has(key)) return;
  if (value == null || (typeof value === 'string' && value === '')) {
    delete info[comicInfoKey];
    return;
  }

  info[comicInfoKey] = formatter ? formatter(value) : value;
}
