import {
  ANNOTATION_HIGHLIGHT_COLORS,
  ANNOTATION_IMPORT_ERROR_CODES,
  ANNOTATION_IMPORT_MAX_BOOK_ROWS,
  ANNOTATION_IMPORT_MAX_ROWS,
  ANNOTATION_IMPORT_MAX_TEXT_LENGTH,
  type AnnotationImportColumn,
  type AnnotationImportRow,
} from '@bookorbit/types';

import { canonicalIsbn13 } from '../../common/text-match/isbn-normalize';
import { normalizeTitleText } from '../../common/text-match/title-match';
import { quoteKey } from '../position-converter/quote-locator.core';
import { ANNOTATION_STYLES } from './annotation.constants';
import { normalizeAnnotationNote } from './annotation-note.utils';

export type AnnotationImportErrorCode = (typeof ANNOTATION_IMPORT_ERROR_CODES)[keyof typeof ANNOTATION_IMPORT_ERROR_CODES];

export class AnnotationImportFileError extends Error {
  constructor(
    readonly code: AnnotationImportErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AnnotationImportFileError';
  }
}

export interface ParsedImportBook {
  title: string;
  author: string | null;
  isbn: string | null;
  rows: AnnotationImportRow[];
}

export interface ParsedImportFile {
  skippedRows: number;
  books: ParsedImportBook[];
}

const TITLE_MAX = 1000;
const CHAPTER_MAX = 500;
const CFI_MAX = 2000;
const DELIMITERS = [',', ';', '\t'] as const;
const LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/gu;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
/** A day first, so an ambiguous 03/04/2024 is left out rather than guessed. */
const ISO_DATE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Names each column goes by, letters and digits only: the CSV export's, the JSON export's, then close spellings. */
const COLUMN_NAMES: Record<AnnotationImportColumn, readonly string[]> = {
  book: ['book', 'booktitle', 'title'],
  author: ['author', 'authors', 'bookauthor'],
  isbn: ['isbn', 'isbn13', 'isbn10'],
  chapter: ['chapter', 'chaptertitle'],
  text: ['text', 'highlight', 'quote'],
  note: ['note', 'notes'],
  color: ['color', 'colour'],
  style: ['style'],
  cfi: ['cfi'],
  highlightedAt: ['highlightedat', 'createdat'],
};

type RawRow = (column: AnnotationImportColumn) => string;

function columnKey(name: string): string {
  return name.toLowerCase().replace(LETTER_OR_DIGIT, '');
}

function missingColumns(): AnnotationImportFileError {
  return new AnnotationImportFileError(ANNOTATION_IMPORT_ERROR_CODES.missingColumns, 'The file needs a "book" and a "text" column');
}

function unreadable(message: string): AnnotationImportFileError {
  return new AnnotationImportFileError(ANNOTATION_IMPORT_ERROR_CODES.unreadable, message);
}

/** Text of the file without its byte order mark. */
function decode(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // Excel saves plain "CSV" in the Windows code page.
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

/** Splits CSV text into records (RFC 4180: quoted fields, doubled quotes, line breaks inside quotes). */
export function parseCsvRecords(text: string, delimiter: string, maxRecords = Number.POSITIVE_INFINITY): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  const endField = () => {
    record.push(field);
    field = '';
  };
  const endRecord = () => {
    endField();
    if (record.some((value) => value.trim() !== '')) records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) endField();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
      if (records.length >= maxRecords) return records;
    } else field += ch;
  }
  if (quoted) throw unreadable('A quoted value in the file never ends');
  endRecord();
  return records;
}

function columnIndexes(header: readonly string[]): Partial<Record<AnnotationImportColumn, number>> {
  const names = header.map(columnKey);
  const indexes: Partial<Record<AnnotationImportColumn, number>> = {};
  for (const [column, aliases] of Object.entries(COLUMN_NAMES) as [AnnotationImportColumn, readonly string[]][]) {
    const alias = aliases.find((name) => names.includes(name));
    if (alias) indexes[column] = names.indexOf(alias);
  }
  return indexes;
}

function readCsv(text: string): RawRow[] {
  const firstLine = text.slice(0, Math.max(0, text.search(/[\r\n]/)) || text.length);
  const delimiter = DELIMITERS.find((candidate) => {
    const indexes = columnIndexes(firstLine.split(candidate).map((name) => name.replace(/^\s*"|"\s*$/g, '')));
    return indexes.book !== undefined && indexes.text !== undefined;
  });
  if (!delimiter) throw missingColumns();
  // One more than allowed, plus the header, tells a file that is too long without reading the rest.
  const [header, ...records] = parseCsvRecords(text, delimiter, ANNOTATION_IMPORT_MAX_ROWS + 2);
  const indexes = columnIndexes(header);
  return records.map((record) => (column) => {
    const index = indexes[column];
    return index === undefined ? '' : (record[index] ?? '');
  });
}

function readJson(text: string): RawRow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw unreadable('The file is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw unreadable('The JSON file must hold a list of highlights');
  const entries = parsed.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && !Array.isArray(entry));
  const rows = entries.map((entry) => {
    const names = Object.keys(entry);
    const indexes = columnIndexes(names);
    return { indexes, names, entry };
  });
  if (rows.length > 0 && !rows.some(({ indexes }) => indexes.book !== undefined && indexes.text !== undefined)) throw missingColumns();
  return rows.map(({ indexes, names, entry }) => (column) => {
    const index = indexes[column];
    const value = index === undefined ? null : entry[names[index]];
    return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  });
}

function clean(value: string, max: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Keeps paragraph breaks, and drops characters Postgres cannot store. */
function cleanText(value: string): string {
  return value.replaceAll('\0', '').replace(/\r\n?/g, '\n').trim().slice(0, ANNOTATION_IMPORT_MAX_TEXT_LENGTH);
}

export function importedColor(value: string): string | null {
  const color = value.trim();
  if (HEX_COLOR.test(color)) return color.toUpperCase();
  const name = color.toLowerCase();
  return ANNOTATION_HIGHLIGHT_COLORS.find((known) => known.name === name)?.hex ?? null;
}

/** Reads an ISO date, as UTC when it names no zone. Null for any other shape, and for a time still to come. */
export function importedDate(value: string, now = Date.now()): string | null {
  const match = ISO_DATE.exec(value.trim());
  if (!match) return null;
  const [, day, time, zone] = match;
  const date = new Date(`${day}T${time ?? '00:00'}${(zone ?? 'Z').toUpperCase()}`);
  const at = date.getTime();
  return Number.isNaN(at) || at < 0 || at > now + DAY_MS ? null : date.toISOString();
}

function toRow(raw: RawRow): AnnotationImportRow | null {
  const text = cleanText(raw('text'));
  if (!text) return null;
  const style = raw('style').trim().toLowerCase();
  const cfi = raw('cfi').trim();
  return {
    text,
    note: normalizeAnnotationNote(cleanText(raw('note'))),
    color: importedColor(raw('color')),
    style: (ANNOTATION_STYLES as readonly string[]).includes(style) ? style : null,
    chapter: clean(raw('chapter'), CHAPTER_MAX) || null,
    cfi: cfi && cfi.length <= CFI_MAX ? cfi : null,
    highlightedAt: importedDate(raw('highlightedAt')),
  };
}

/** Reads a CSV or JSON file of highlights into one entry per book, in the order the file first names each. */
export function parseAnnotationImportFile(buffer: Buffer): ParsedImportFile {
  const text = decode(buffer);
  if (text.trim() === '') throw new AnnotationImportFileError(ANNOTATION_IMPORT_ERROR_CODES.empty, 'The file is empty');
  const isJson = /^\s*[[{]/.test(text);
  const rawRows = isJson ? readJson(text) : readCsv(text);
  if (rawRows.length > ANNOTATION_IMPORT_MAX_ROWS) {
    throw new AnnotationImportFileError(
      ANNOTATION_IMPORT_ERROR_CODES.tooManyRows,
      `The file holds more than ${ANNOTATION_IMPORT_MAX_ROWS} highlights`,
    );
  }

  const groups = new Map<string, { book: ParsedImportBook; byQuote: Map<string, AnnotationImportRow> }>();
  let skippedRows = 0;
  for (const raw of rawRows) {
    const title = clean(raw('book'), TITLE_MAX);
    const row = title ? toRow(raw) : null;
    if (!row) {
      skippedRows += 1;
      continue;
    }
    const author = clean(raw('author'), TITLE_MAX) || null;
    const isbn = canonicalIsbn13(raw('isbn')) ?? null;
    const key = [normalizeTitleText(title) || title, author ? normalizeTitleText(author) : '', isbn ?? ''].join('\n');
    let group = groups.get(key);
    if (!group) {
      group = { book: { title, author, isbn, rows: [] }, byQuote: new Map() };
      groups.set(key, group);
    }
    // The same words at the same place are one highlight written down twice.
    const quote = `${quoteKey(row.text)}\n${row.cfi ?? ''}`;
    const twin = group.byQuote.get(quote);
    if (twin) {
      twin.note ??= row.note;
      continue;
    }
    group.byQuote.set(quote, row);
    group.book.rows.push(row);
  }

  const books = [...groups.values()].map((group) => group.book);
  if (books.length === 0) throw new AnnotationImportFileError(ANNOTATION_IMPORT_ERROR_CODES.empty, 'The file holds no highlights');
  const largest = books.find((book) => book.rows.length > ANNOTATION_IMPORT_MAX_BOOK_ROWS);
  if (largest) {
    throw new AnnotationImportFileError(
      ANNOTATION_IMPORT_ERROR_CODES.tooManyRows,
      `One book in the file holds more than ${ANNOTATION_IMPORT_MAX_BOOK_ROWS} highlights`,
    );
  }
  return { skippedRows, books };
}
