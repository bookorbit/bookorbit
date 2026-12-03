import { promisify } from 'util';
import { gunzip } from 'zlib';
import {
  STORY_GUIDE_FIX_KEY_MAX_LENGTH,
  STORY_GUIDE_FIX_NAME_MAX_LENGTH,
  STORY_GUIDE_FIX_NAMES_MAX,
  STORY_GUIDE_FIXES_PER_TEXT_MAX,
  STORY_GUIDE_IMPORT_MAX_BYTES,
  type StoryGuideEntityKind,
  type StoryGuideFixTarget,
  type StoryGuideImportReason,
} from '@bookorbit/types';

import { storyGuideFixProblem } from '../fixes/story-guide-fix-data';
import type { GuideBody, GuideEntity, GuideJoin, GuideLine, GuideName, GuideTie } from '../print/guide-body';
import { PrintFormatError, unpackLandmarks, unpackSketch, unpackSpots } from '../print/pack';
import { LANDMARK_STEP, MIN_LANDMARKS } from '../print/print-rules';
import { LANDMARKS_MAX } from '../print/pack';
import { isStoryGuideLanguage } from '../text/story-language';
import { fixDataWith, GUIDE_FILE_FOLD, GUIDE_FILE_FORMAT, GUIDE_FILE_VERSION, isFixKind, type GuideFile, type GuideFileFix } from './guide-file';

const gunzipAsync = promisify(gunzip);

/** About ten times the largest guide seen, each. */
export const GUIDE_FILE_LIMITS = {
  unpackedBytes: 16 * 1024 * 1024,
  entities: 10_000,
  names: 200,
  joins: 100,
  lines: 2_000,
  ties: 5_000,
  quotes: 10,
  summaries: 2_000,
  chapters: 5_000,
  letters: LANDMARKS_MAX * LANDMARK_STEP,
  nameLength: 200,
  lineLength: 500,
  profileLength: 3_000,
  summaryLength: 4_000,
} as const;

/** More single items than this that make no sense, and the file as a whole is not to be trusted. */
const DROPPED_SHARE_MAX = 0.05;
const GZIP_MAGIC = [0x1f, 0x8b] as const;
const KIND_MAX = 40;
const TITLE_MAX = 500;
const HINTS_MAX = 20;
const MODEL_MAX = 200;

export type GuideFileReason = Extract<StoryGuideImportReason, 'not-a-guide' | 'damaged' | 'too-large' | 'newer-version' | 'language'>;

/** Why a file cannot be used, in a code the page explains. */
export class GuideFileError extends Error {
  constructor(
    readonly reason: GuideFileReason,
    message: string,
    /** What the page may name: the version that made the file, or its language. */
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = 'GuideFileError';
  }
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Control characters other than a line break, marks that turn text around, and the byte order mark.
// eslint-disable-next-line no-control-regex
const UNWANTED = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Text as a page can show it, or null when it is not text, is empty or is too long. */
function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.length > max * 2) return null;
  const text = value.replace(LONE_SURROGATE, '').replace(UNWANTED, ' ').trim();
  return text.length > 0 && text.length <= max ? text : null;
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

function object(value: unknown, what: string): Json {
  if (!isObject(value)) throw new GuideFileError('damaged', `${what} is missing`);
  return value;
}

function list(value: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(value)) throw new GuideFileError('damaged', `${what} is not a list`);
  if (value.length > max) throw new GuideFileError('too-large', `${what} has ${value.length} items`);
  return value;
}

function base64(value: unknown, what: string): Buffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new GuideFileError('damaged', `${what} is not base64`);
  return Buffer.from(value, 'base64');
}

function dateOnly(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T12:00:00.000Z`);
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value ? null : value;
}

/**
 * Reads the items of a guide into new objects, field by field. An item that makes no sense by itself
 * is left out and counted; nothing that was not asked for is taken over.
 */
class BodyReader {
  items = 0;
  dropped = 0;

  constructor(private readonly spots: number) {}

  private each<T>(values: readonly unknown[], read: (value: Json) => T | null): T[] {
    return values.flatMap((value) => {
      this.items++;
      const item = isObject(value) ? read(value) : null;
      if (item !== null) return [item];
      this.dropped++;
      return [];
    });
  }

  private spot(value: unknown): number | null {
    return isInteger(value, 0, this.spots - 1) ? value : null;
  }

  private key(value: unknown): string | null {
    const key = cleanText(value, STORY_GUIDE_FIX_KEY_MAX_LENGTH);
    return key === null || key !== value || key.includes('|') ? null : key;
  }

  private names(value: unknown): GuideName<number>[] {
    return this.each(list(value, 'names', GUIDE_FILE_LIMITS.names), (item) => {
      const text = cleanText(item.text, GUIDE_FILE_LIMITS.nameLength);
      const at = this.spot(item.at);
      return text === null || at === null ? null : { text, at };
    });
  }

  /** A reader is shown the last line whose place they have passed, so lines are put in reading order. */
  private lines(value: unknown, what: string, length: number, most: number = GUIDE_FILE_LIMITS.lines): GuideLine<number>[] {
    const lines = this.each(list(value, what, most), (item) => {
      const text = cleanText(item.text, length);
      const through = this.spot(item.through);
      return text === null || through === null ? null : { through, text };
    });
    return lines.sort((a, b) => a.through - b.through);
  }

  private lists(item: Json) {
    return {
      names: this.names(item.names),
      lines: this.lines(item.lines, 'lines', GUIDE_FILE_LIMITS.lineLength),
      ...(item.profiles === undefined ? {} : { profiles: this.lines(item.profiles, 'profiles', GUIDE_FILE_LIMITS.profileLength) }),
    };
  }

  read(guide: Json): GuideBody<number> {
    const keys = new Set<string>();
    const free = (key: string | null): key is string => key !== null && !keys.has(key);
    const entities = this.each(list(guide.entities, 'entities', GUIDE_FILE_LIMITS.entities), (item): GuideEntity<number> | null => {
      const key = this.key(item.key);
      const name = cleanText(item.name, GUIDE_FILE_LIMITS.nameLength);
      const kind = typeof item.kind === 'string' && item.kind.length <= KIND_MAX && /^[a-z][a-z-]*$/.test(item.kind) ? item.kind : null;
      if (!free(key) || name === null || kind === null) return null;
      const own = this.lists(item);
      if (own.names.length === 0) return null;
      keys.add(key);
      const joins = this.each(list(item.joins, 'joins', GUIDE_FILE_LIMITS.joins), (value): GuideJoin<number> | null => {
        const joinKey = this.key(value.key);
        const joinName = cleanText(value.name, GUIDE_FILE_LIMITS.nameLength);
        const at = this.spot(value.at);
        if (!free(joinKey) || joinName === null || at === null) return null;
        const joined = this.lists(value);
        if (joined.names.length === 0) return null;
        keys.add(joinKey);
        return { key: joinKey, name: joinName, ...joined, at };
      });
      const { names, ...rest } = own;
      // A kind this server does not know is shown under Terms, by it and by the apps.
      return { key, name, kind: kind as StoryGuideEntityKind, names, joins, ...rest, fixed: false };
    });

    const tieKeys = new Set<string>();
    const ties = this.each(list(guide.ties, 'ties', GUIDE_FILE_LIMITS.ties), (item): GuideTie<number> | null => {
      const { a, b, type, key } = item;
      if (typeof a !== 'string' || typeof b !== 'string' || a === b || !keys.has(a) || !keys.has(b)) return null;
      if (typeof type !== 'string' || type.length > KIND_MAX || !/^[a-z][a-z_]*$/.test(type)) return null;
      const label = cleanText(item.label, GUIDE_FILE_LIMITS.nameLength);
      const quotes = list(item.quotes, 'quotes', GUIDE_FILE_LIMITS.quotes).map((quote) => this.spot(quote));
      if (key !== `${a}|${type}|${b}` || tieKeys.has(key) || label === null || quotes.length === 0) return null;
      const places = quotes.filter((quote): quote is number => quote !== null).sort((x, y) => x - y);
      if (places.length !== quotes.length) return null;
      tieKeys.add(key);
      const count = isInteger(item.count, places.length, 1_000_000) ? item.count : places.length;
      return { key, a, type, b, label, at: places[0], quotes: places, count, fixed: false };
    });

    const { summaries } = guide;
    return {
      entities,
      ties,
      ...(summaries === undefined
        ? {}
        : { summaries: this.lines(summaries, 'summaries', GUIDE_FILE_LIMITS.summaryLength, GUIDE_FILE_LIMITS.summaries) }),
    };
  }

  fixes(values: readonly unknown[]): GuideFileFix[] {
    const ids = new Set<string>();
    return this.each(values, (item) => {
      const { id, kind, from } = item;
      const target = this.target(item.target);
      if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
      if (ids.has(id.toLowerCase()) || !isFixKind(kind) || !target || !isObject(item.data)) return null;
      if (from !== null && from !== 'start' && from !== 'end' && this.spot(from) === null) return null;
      const data = fixDataWith(kind, item.data, (value) => this.spot(value));
      if (!data) return null;
      for (const field of ['name', 'text']) {
        if (data[field] === undefined) continue;
        data[field] = cleanText(data[field], GUIDE_FILE_LIMITS.lineLength);
      }
      // The same rules as a fix an app sends, with any place standing in for its own.
      const checked = data.through === undefined ? data : { ...data, through: { s: 0, end: true } };
      if (storyGuideFixProblem({ kind, targetKey: target.key, data: checked, hasFrom: from !== null, deleted: false }) !== null) return null;
      ids.add(id.toLowerCase());
      return { id: id.toLowerCase(), kind, target, data, from: from as GuideFileFix['from'] };
    });
  }

  private target(value: unknown): StoryGuideFixTarget | null {
    if (!isObject(value) || !Array.isArray(value.names) || value.names.length > STORY_GUIDE_FIX_NAMES_MAX) return null;
    const key = cleanText(value.key, STORY_GUIDE_FIX_KEY_MAX_LENGTH);
    const names = value.names.map((name) => cleanText(name, STORY_GUIDE_FIX_NAME_MAX_LENGTH));
    return key === null || key !== value.key || names.includes(null) ? null : { key, names: names as string[] };
  }
}

function readHints(book: Json): GuideFile['book'] {
  const texts = (value: unknown, max: number): string[] =>
    (Array.isArray(value) ? value.slice(0, HINTS_MAX) : []).flatMap((item) => cleanText(item, max) ?? []);
  const series = isObject(book.series) ? cleanText(book.series.name, TITLE_MAX) : null;
  if (!isInteger(book.words, 0, Number.MAX_SAFE_INTEGER) || !isInteger(book.letters, 1, GUIDE_FILE_LIMITS.letters)) {
    throw new GuideFileError('damaged', 'the size of the book is missing');
  }
  const language = typeof book.language === 'string' ? book.language.toLowerCase() : '';
  if (!/^[a-z]{2,3}$/.test(language)) throw new GuideFileError('damaged', 'the language of the book is missing');
  if (!isStoryGuideLanguage(language)) throw new GuideFileError('language', `the book is in ${language}`, language);
  return {
    title: cleanText(book.title, TITLE_MAX),
    authors: texts(book.authors, TITLE_MAX),
    isbns: texts(book.isbns, 20).filter((isbn) => /^[0-9-]{9,17}[0-9Xx]$/.test(isbn)),
    series: series === null ? null : { name: series, index: isObject(book.series) ? cleanText(book.series.index, 20) : null },
    language,
    words: book.words,
    letters: book.letters,
  };
}

function readModels(value: unknown): GuideFile['guide']['models'] {
  const models = isObject(value) ? value : {};
  const fast = cleanText(models.fast, MODEL_MAX);
  const careful = cleanText(models.careful, MODEL_MAX);
  return { ...(fast ? { fast } : {}), ...(careful ? { careful } : {}) };
}

function readText(text: Json, letters: number): Pick<GuideFile, 'source' | 'spots' | 'sketch' | 'sections'> {
  const landmarks = base64(text.marks, 'marks');
  const spots = base64(text.spots, 'spots');
  const found = unpackLandmarks(landmarks, letters);
  if (found.length < MIN_LANDMARKS) throw new GuideFileError('damaged', `only ${found.length} marks`);
  const places = unpackSpots(spots, letters);
  const sketch = unpackSketch(base64(text.sketch, 'the sketch'));
  if (sketch.length === 0) throw new GuideFileError('damaged', 'the sketch is empty');
  const sections = list(text.chapters, 'chapters', GUIDE_FILE_LIMITS.chapters).map((value, s) => {
    const { title, from, to } = object(value, 'a chapter');
    if (!isInteger(from, 0, letters) || !isInteger(to, from, letters)) throw new GuideFileError('damaged', 'a chapter is outside the text');
    return { s, title: cleanText(title, TITLE_MAX), from, to };
  });
  return { source: { letters, landmarks, spots }, spots: places.length, sketch, sections };
}

async function unpack(file: Buffer): Promise<string> {
  if (file.length > STORY_GUIDE_IMPORT_MAX_BYTES) throw new GuideFileError('too-large', `the file has ${file.length} bytes`);
  const zipped = file[0] === GZIP_MAGIC[0] && file[1] === GZIP_MAGIC[1];
  // Some browsers unpack a gzipped download, so the JSON alone is a guide too.
  if (!zipped) {
    const start = file.subarray(0, 64).toString('utf8').trimStart();
    if (!start.startsWith('{')) throw new GuideFileError('not-a-guide', 'neither gzip nor JSON');
    return file.toString('utf8');
  }
  try {
    return (await gunzipAsync(file, { maxOutputLength: GUIDE_FILE_LIMITS.unpackedBytes })).toString('utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new GuideFileError('too-large', 'too large when unpacked');
    throw new GuideFileError('damaged', 'the file cannot be unpacked');
  }
}

function parse(text: string): Json {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new GuideFileError(text.includes(GUIDE_FILE_FORMAT) ? 'damaged' : 'not-a-guide', 'the JSON cannot be read');
  }
  if (!isObject(value) || value.format !== GUIDE_FILE_FORMAT) throw new GuideFileError('not-a-guide', 'another kind of file');
  return value;
}

/** Reads a `.storyguide` file, or throws `GuideFileError` with the reason it cannot be used. Nothing else is ever thrown. */
export async function readGuideFile(bytes: Buffer): Promise<GuideFile> {
  try {
    const file = parse(await unpack(bytes));
    const app = isObject(file.app) ? { name: cleanText(file.app.name, 100) ?? '', version: cleanText(file.app.version, 40) ?? '' } : null;
    const text = object(file.text, 'text');
    if (!isInteger(file.version, 1, 1_000_000) || !isInteger(file.minReader, 1, 1_000_000)) throw new GuideFileError('damaged', 'no version');
    if (file.minReader > GUIDE_FILE_VERSION || text.fold !== GUIDE_FILE_FOLD) {
      throw new GuideFileError('newer-version', `made for reader ${file.minReader}`, app?.version || null);
    }
    const book = readHints(object(file.book, 'book'));
    const read = readText(text, book.letters);
    const guide = object(file.guide, 'guide');
    const reader = new BodyReader(read.spots);
    const body = reader.read(guide);
    const fixes = reader.fixes(list(file.fixes ?? [], 'fixes', STORY_GUIDE_FIXES_PER_TEXT_MAX));
    if (reader.dropped > reader.items * DROPPED_SHARE_MAX)
      throw new GuideFileError('damaged', `${reader.dropped} of ${reader.items} items make no sense`);
    if (body.entities.length === 0) throw new GuideFileError('damaged', 'the guide is empty');
    const pipeline = cleanText(guide.pipeline, 100);
    const builtOn = dateOnly(guide.builtOn);
    if (pipeline === null || builtOn === null) throw new GuideFileError('damaged', 'when or how it was built is missing');
    return {
      exportedOn: dateOnly(file.exportedOn),
      app,
      book,
      guide: {
        pipeline,
        builtOn,
        models: readModels(guide.models),
        coverage: typeof guide.coverage === 'number' && guide.coverage >= 0 && guide.coverage <= 1 ? guide.coverage : 1,
        body,
      },
      ...read,
      fixes,
      dropped: reader.dropped,
    };
  } catch (error) {
    if (error instanceof GuideFileError) throw error;
    if (error instanceof PrintFormatError) throw new GuideFileError('damaged', error.message);
    // Anything a check did not foresee, such as JSON nested too deeply, is a damaged file to whoever sent it.
    throw new GuideFileError('damaged', error instanceof Error ? error.message : String(error));
  }
}
