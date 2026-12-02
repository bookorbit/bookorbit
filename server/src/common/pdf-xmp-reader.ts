import { XMLParser } from 'fast-xml-parser';
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import { parseSeriesIndex } from '@bookorbit/types';

import { BOOKORBIT_NS_PREFIX } from './bookorbit-ns';
import { parsePublishedDateKey, parsePublishedYear } from './utils/published-date.utils';

export interface XmpParsed {
  title: string | null;
  subtitle: string | null;
  description: string | null;
  publisher: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  language: string | null;
  authors: { name: string; sortName: string | null }[];
  genres: string[];
  tags: string[];
  isbn10: string | null;
  isbn13: string | null;
  seriesName: string | null;
  seriesIndex: string | null;
  rating: number | null;
  pageCount: number | null;
  /** An empty page count is how BookOrbit records that there is none, so the pages are not counted instead. */
  pageCountCleared: boolean;
  googleBooksId: string | null;
  goodreadsId: string | null;
  amazonId: string | null;
  hardcoverId: string | null;
  hardcoverEditionId: string | null;
  openLibraryId: string | null;
  ranobedbId: string | null;
  koboId: string | null;
  lubimyczytacId: string | null;
  aladinId: string | null;
  itunesId: string | null;
}

const escapedUtf16Bom = String.raw`\376\377`;
const pdfLiteralLine = /^((?:[\x20-\x5b\x5d-\x7e]|\\[0-3][0-7]{2}|\\[\\()nrtbf])+)(?:\r?\n\s*)?$/;
const xmlText = /^[\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]+$/u;
const utf16be = new TextDecoder('utf-16be', { fatal: true });

function decodeXmpText(value: string): string {
  // Older Ghostscript versions wrote PDF literal-string bytes directly into XMP text nodes.
  const text = value.trimStart();
  if (!text.startsWith(escapedUtf16Bom)) return text.trimEnd();

  const payload = pdfLiteralLine.exec(text.slice(escapedUtf16Bom.length))?.[1];
  if (!payload) return text.trimEnd();
  try {
    const decoded = utf16be.decode(PDFString.of(payload).asBytes());
    return xmlText.test(decoded) ? decoded.trim() : text.trimEnd();
  } catch {
    return text.trimEnd();
  }
}

const xmpParser = new XMLParser({
  ignoreAttributes: false,
  trimValues: false, // A trailing space may be the low byte of a UTF-16 code unit.
  tagValueProcessor: (_, value: string) => decodeXmpText(value),
  attributeValueProcessor: (_, value: string) => value.trim(),
  attributeNamePrefix: '@_',
  isArray: (name) => name === 'rdf:li' || name === 'rdf:Description',
  textNodeName: '#text',
  allowBooleanAttributes: true,
  parseTagValue: false, // keep all values as strings: prevents leading-zero loss on ISBNs
});

export function extractXmpXml(doc: PDFDocument): string | null {
  const ref = doc.catalog.get(PDFName.of('Metadata'));
  if (!ref) return null;
  const stream = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
  if (!(stream instanceof PDFRawStream)) return null;
  try {
    return decodePacket(decodePDFRawStream(stream).decode());
  } catch {
    return decodePacket(stream.contents);
  }
}

// A packet may also be UTF-16, which its first "<" gives away when there is no byte order mark.
function decodePacket(bytes: Uint8Array): string {
  const start = `${bytes[0]},${bytes[1]}`;
  if (start === '254,255' || start === '0,60') return new TextDecoder('utf-16be').decode(bytes);
  if (start === '255,254' || start === '60,0') return new TextDecoder('utf-16le').decode(bytes);
  return Buffer.from(bytes).toString('utf-8');
}

// Handles plain text, rdf:Alt (Calibre-style i18n), and rdf:Seq/Bag first-item fallback.
function getText(val: unknown): string | null {
  if (typeof val === 'string') return val.trim() || null;
  if (typeof val === 'number') return String(val);
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    // rdf:Alt: prefer x-default lang
    const alt = obj['rdf:Alt'] as Record<string, unknown> | undefined;
    if (alt) {
      const lis = (alt['rdf:li'] as unknown[]) ?? [];
      const def = lis.find((l) => typeof l === 'object' && (l as Record<string, unknown>)['@_xml:lang'] === 'x-default');
      const pick = def ?? lis[0];
      if (!pick) return null;
      return typeof pick === 'string' ? pick.trim() || null : getText((pick as Record<string, unknown>)['#text']);
    }
    // Seq/Bag: take first item as scalar
    const container = (obj['rdf:Seq'] ?? obj['rdf:Bag']) as Record<string, unknown> | undefined;
    if (container) {
      const lis = (container['rdf:li'] as unknown[]) ?? [];
      return lis.length ? getText(lis[0]) : null;
    }
    return getText(obj['#text']);
  }
  return null;
}

// Extracts an ordered or unordered list from rdf:Seq, rdf:Bag, or a plain string.
function getList(val: unknown): string[] {
  if (!val) return [];
  if (typeof val === 'string') return val.trim() ? [val.trim()] : [];
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const container = (obj['rdf:Seq'] ?? obj['rdf:Bag'] ?? obj['rdf:Alt']) as Record<string, unknown> | undefined;
    if (container) {
      return ((container['rdf:li'] as unknown[]) ?? [])
        .map((l) => (typeof l === 'string' ? l.trim() : (getText(l as Record<string, unknown>) ?? '')))
        .filter(Boolean);
    }
  }
  return [];
}

function str(val: unknown): string | null {
  const t = getText(val);
  return t ?? null;
}

function splitListText(val: unknown): string[] {
  const t = getText(val);
  if (!t) return [];
  return t
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function num(val: unknown): number | null {
  const t = getText(val);
  if (!t) return null;
  const n = Number(t);
  return isFinite(n) ? n : null;
}

function parseYear(val: unknown): number | null {
  const t = getText(val);
  return parsePublishedYear(t) ?? null;
}

export function parseXmp(xmpXml: string): XmpParsed | null {
  let root: Record<string, unknown>;
  try {
    root = xmpParser.parse(xmpXml) as Record<string, unknown>;
  } catch {
    return null;
  }

  const rdfRoot = (root['x:xmpmeta'] as Record<string, unknown> | undefined)?.['rdf:RDF'] ?? (root['rdf:RDF'] as Record<string, unknown> | undefined);
  if (!rdfRoot) return null;

  const descriptions = (rdfRoot['rdf:Description'] as Record<string, unknown>[]) ?? [];
  if (!descriptions.length) return null;

  // Merge all rdf:Description blocks into a flat map of all fields.
  const merged: Record<string, unknown> = {};
  for (const desc of descriptions) {
    for (const [k, v] of Object.entries(desc)) {
      if (!k.startsWith('@_') && !(k in merged)) merged[k] = v;
    }
  }

  const px = BOOKORBIT_NS_PREFIX;
  const tags = getList(merged[`${px}:tags`]);

  return {
    title: str(merged['dc:title']),
    subtitle: str(merged[`${px}:subtitle`]),
    description: str(merged['dc:description']),
    publisher: str(merged['dc:publisher']),
    publishedDate: parsePublishedDateKey(getText(merged['dc:date'])) ?? null,
    publishedYear: parseYear(merged['dc:date']),
    language: str(merged['dc:language']),
    authors: getList(merged['dc:creator']).map((name) => ({ name, sortName: null })),
    genres: getList(merged['dc:subject']),
    tags: tags.length ? tags : splitListText(merged['pdf:Keywords']),
    isbn10: str(merged[`${px}:isbn10`]),
    isbn13: str(merged[`${px}:isbn13`]),
    seriesName: str(merged[`${px}:seriesName`]),
    seriesIndex: parseSeriesIndex(str(merged[`${px}:seriesIndex`])),
    rating: num(merged[`${px}:rating`]),
    pageCount: num(merged[`${px}:pageCount`]),
    pageCountCleared: `${px}:pageCount` in merged && num(merged[`${px}:pageCount`]) === null,
    googleBooksId: str(merged[`${px}:googleBooksId`]),
    goodreadsId: str(merged[`${px}:goodreadsId`]),
    amazonId: str(merged[`${px}:amazonId`]),
    hardcoverId: str(merged[`${px}:hardcoverId`]),
    hardcoverEditionId: str(merged[`${px}:hardcoverEditionId`]),
    openLibraryId: str(merged[`${px}:openLibraryId`]),
    ranobedbId: str(merged[`${px}:ranobedbId`]),
    koboId: str(merged[`${px}:koboId`]),
    lubimyczytacId: str(merged[`${px}:lubimyczytacId`]),
    aladinId: str(merged[`${px}:aladinId`]),
    itunesId: str(merged[`${px}:itunesId`]),
  };
}
