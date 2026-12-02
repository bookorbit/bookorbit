import { parseXmp, type XmpParsed } from '../../../../common/pdf-xmp-reader';
import { normalizeMetadataText, normalizeMetadataTextKey } from '../../../../common/utils/metadata-text-normalize.utils';
import { splitPdfInfoList } from '../../../../common/utils/pdf-info.utils';
import type { BookWritePayload, BookWritePayloadKey } from '../../interfaces/book-write-payload.interface';
import { EPUB_PROVIDER_IDENTIFIER_SCHEMES } from '../../file-write.constants';
import { BOOKORBIT_NS_PREFIX } from '../shared/bookorbit-ns';
import { XmpPacket } from './pdf-xmp-packet';

const OWN_TEXT_FIELDS = ['subtitle', 'isbn13', 'isbn10', 'rating'] as const;

type ProviderIdKey = keyof typeof EPUB_PROVIDER_IDENTIFIER_SCHEMES;
const PROVIDER_ID_KEYS = Object.keys(EPUB_PROVIDER_IDENTIFIER_SCHEMES) as ProviderIdKey[];

export interface XmpBuildResult {
  xmpXml: string;
  /** What a scan read from the packet before it was changed. Null when it read none. */
  stored: XmpParsed | null;
  /** The packet says the file conforms to PDF/A-1. */
  claimsPdfA1: boolean;
}

/**
 * Brings the XMP packet of a PDF in line with what BookOrbit holds. A property changes only when its
 * value is another one than a scan reads from it, and goes when BookOrbit no longer has the value.
 * Everything BookOrbit has no field for stays as it is. Without a packet, or with one that cannot be
 * read, a new one is started.
 */
export function mergeXmp(
  existingXml: string | null,
  payload: BookWritePayload,
  fieldMask: Set<BookWritePayloadKey>,
  modifiedAt: Date,
): XmpBuildResult {
  const existing = existingXml === null ? null : XmpPacket.parse(existingXml);
  const packet = existing ?? XmpPacket.create();
  const stored = existingXml === null ? null : parseXmp(existingXml);
  const current = existing ? stored : null;

  const syncText = (property: string, currentValue: string | null | undefined, value: string | null, isSame = isSameText): void => {
    if (value === null) {
      if (currentValue != null || property.startsWith(`${BOOKORBIT_NS_PREFIX}:`)) packet.remove(property);
    } else if (!isSame(currentValue, value)) packet.setText(property, value);
  };

  if (fieldMask.has('title')) syncText('dc:title', current?.title, payload.title ?? null);
  if (fieldMask.has('description')) syncText('dc:description', current?.description, payload.description ?? null);
  if (fieldMask.has('publisher')) syncText('dc:publisher', current?.publisher, payload.publisher ?? null, isSameName);
  if (fieldMask.has('language')) syncText('dc:language', current?.language, payload.language ?? null);
  syncAuthors(packet, current, payload, fieldMask);
  syncDate(packet, current, payload, fieldMask);
  syncGenres(packet, current, payload, fieldMask);
  syncTags(packet, current, payload, fieldMask);

  for (const key of OWN_TEXT_FIELDS) {
    if (fieldMask.has(key)) syncText(own(key), toText(current?.[key]), toText(payload[key]));
  }
  for (const key of PROVIDER_ID_KEYS) {
    if (!fieldMask.has(key)) continue;
    const value = payload[key] || null;
    syncText(own(key), current?.[key], value && key === 'goodreadsId' ? normalizeGoodreadsId(value) : value);
  }
  if (fieldMask.has('seriesName') && fieldMask.has('seriesIndex')) {
    const isComplete = payload.seriesName != null && payload.seriesIndex != null;
    syncText(own('seriesName'), current?.seriesName, isComplete ? payload.seriesName! : null);
    syncText(own('seriesIndex'), current?.seriesIndex, isComplete ? String(payload.seriesIndex) : null);
  }
  // An empty page count keeps a scan from counting the pages after somebody cleared it.
  if (fieldMask.has('pageCount') && (payload.pageCount != null || !current?.pageCountCleared)) {
    syncText(own('pageCount'), toText(current?.pageCount), toText(payload.pageCount) ?? '');
  }

  const modified = modifiedAt.toISOString();
  packet.updateText('xmp:MetadataDate', modified);
  packet.updateText('xmp:ModifyDate', modified);

  return { xmpXml: packet.toString(), stored, claimsPdfA1: packet.text('pdfaid:part') === '1' };
}

function syncAuthors(packet: XmpPacket, current: XmpParsed | null, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>): void {
  if (!fieldMask.has('authors')) return;
  const names = (payload.authors ?? []).map((author) => author.name);
  const currentNames = (current?.authors ?? []).map((author) => author.name);
  if (isSameList(currentNames, names)) return;
  if (names.length === 0) packet.remove('dc:creator');
  else packet.setList('dc:creator', names, currentNames, 'rdf:Seq');
}

function syncDate(packet: XmpPacket, current: XmpParsed | null, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>): void {
  const target = resolvePublicationDate(payload, fieldMask);
  if (isSamePublicationDate(current, payload) || (!fieldMask.has('publishedDate') && !fieldMask.has('publishedYear'))) return;
  if (target === null) packet.remove('dc:date');
  else packet.setText('dc:date', target);
}

function syncGenres(packet: XmpPacket, current: XmpParsed | null, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>): void {
  if (!fieldMask.has('genres')) return;
  const currentGenres = current?.genres ?? [];
  const genres = payload.genres ?? [];
  if (isSameSet(currentGenres, genres)) return;
  if (genres.length === 0) packet.remove('dc:subject');
  else packet.setList('dc:subject', mergeInOrder(currentGenres, genres), currentGenres, 'rdf:Seq');
}

/** A scan takes the tags from BookOrbit's own property, else from the keywords. */
function syncTags(packet: XmpPacket, current: XmpParsed | null, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>): void {
  if (!fieldMask.has('tags')) return;
  const currentTags = current?.tags ?? [];
  const tags = payload.tags ?? [];
  if (isSameSet(currentTags, tags)) return;

  if (tags.length === 0) {
    packet.remove(own('tags'));
    packet.remove('pdf:Keywords');
    return;
  }
  packet.setList(own('tags'), mergeInOrder(currentTags, tags), currentTags, 'rdf:Bag');
  if (!packet.has('pdf:Keywords')) return;
  const keywords = mergeKeywords(packet.text('pdf:Keywords'), currentTags, tags);
  if (keywords === null) packet.remove('pdf:Keywords');
  else packet.updateText('pdf:Keywords', keywords);
}

/**
 * Keywords are one string in which BookOrbit's genres and tags stand beside words it never stored.
 * Those stay; the ones BookOrbit no longer holds go, and new ones are added. Null when none are left.
 */
export function mergeKeywords(keywords: string | null, previous: string[], next: string[]): string | null {
  // Earlier versions wrote nothing but BookOrbit's values, separated by spaces.
  const isOwn = keywords !== null && (keywords === previous.join(' ') || keywords === previous.join(', '));
  const previousKeys = new Set(previous.map(normalizeMetadataTextKey));
  const nextKeys = new Set(next.map(normalizeMetadataTextKey));
  const kept = (isOwn ? [] : splitPdfInfoList(keywords)).filter((keyword) => {
    const key = normalizeMetadataTextKey(keyword);
    return !previousKeys.has(key) || nextKeys.has(key);
  });
  const keptKeys = new Set(kept.map(normalizeMetadataTextKey));
  return [...kept, ...next.filter((value) => !keptKeys.has(normalizeMetadataTextKey(value)))].join(', ') || null;
}

// A date without a day, such as 1991-07, is stored as its year and stays while that year does.
export function isSamePublicationDate(current: XmpParsed | null, payload: BookWritePayload): boolean {
  if (payload.publishedDate) return current?.publishedDate === payload.publishedDate;
  return (current?.publishedDate ?? null) === null && (current?.publishedYear ?? null) === (payload.publishedYear ?? null);
}

export function resolvePublicationDate(payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>): string | null {
  if (fieldMask.has('publishedDate') && payload.publishedDate) return payload.publishedDate;
  if (fieldMask.has('publishedYear')) {
    if (payload.publishedDate) return payload.publishedDate;
    if (payload.publishedYear != null) return `${payload.publishedYear}-01-01`;
  }
  return null;
}

export function isSameText(current: string | null | undefined, value: string): boolean {
  return current != null && current.replace(/\r\n?/g, '\n').trim() === value.replace(/\r\n?/g, '\n').trim();
}

/** Names are stored with their whitespace collapsed. */
function isSameName(current: string | null | undefined, value: string): boolean {
  return normalizeMetadataText(current) === normalizeMetadataText(value);
}

export function isSameList(current: string[], values: string[]): boolean {
  return current.length === values.length && current.every((value, index) => isSameName(value, values[index]));
}

export function isSameSet(current: string[], values: string[]): boolean {
  return isSameList(
    [...new Set(current.map(normalizeMetadataText))].sort() as string[],
    [...new Set(values.map(normalizeMetadataText))].sort() as string[],
  );
}

/** The values in the order the file has them, followed by the new ones. */
function mergeInOrder(current: string[], values: string[]): string[] {
  const kept = [...new Set(current)].filter((value) => values.some((candidate) => isSameName(value, candidate)));
  return [...kept, ...values.filter((value) => !kept.some((candidate) => isSameName(candidate, value)))];
}

function own(name: string): string {
  return `${BOOKORBIT_NS_PREFIX}:${name}`;
}

function toText(value: string | number | null | undefined): string | null {
  return value == null ? null : String(value);
}

function normalizeGoodreadsId(id: string): string {
  const dash = id.indexOf('-');
  if (dash > 0) {
    const numeric = id.slice(0, dash);
    if (/^\d+$/.test(numeric)) return numeric;
  }
  return id;
}
