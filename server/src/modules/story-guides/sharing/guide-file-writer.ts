import { promisify } from 'util';
import { gzip } from 'zlib';
import type { StoryGuideAnchor, StoryGuidePayloadV1 } from '@bookorbit/types';

import type { StoryGuideBookHints, StoryGuideFixRow, StoryGuidePrintRow } from '../../../db/schema';
import { asAnchor } from '../fixes/apply-fixes';
import { guideBody, mapGuideBody, type GuideLine } from '../print/guide-body';
import { packSketch } from '../print/pack';
import { anchorKey, compareAnchors, guideAnchors } from '../print/spots';
import {
  fixDataWith,
  GUIDE_FILE_FOLD,
  GUIDE_FILE_FORMAT,
  GUIDE_FILE_MIN_READER,
  GUIDE_FILE_VERSION,
  isFixKind,
  type GuideFileFix,
  type GuideFileFrom,
  type GuideFileJson,
} from './guide-file';

const gzipAsync = promisify(gzip);

/** The byte of a gzip header that names the system it was made on, and its value for "unknown". */
const GZIP_OS_BYTE = 9;
const GZIP_OS_UNKNOWN = 255;

export type GuideFilePrint = Pick<StoryGuidePrintRow, 'letters' | 'words' | 'language' | 'sketch' | 'landmarks' | 'spots' | 'sections'>;

export interface GuideFileInput {
  payload: StoryGuidePayloadV1;
  /** The print of this very guide: its spots are `guideAnchors(payload)`, in that order. */
  print: GuideFilePrint;
  book: StoryGuideBookHints;
  /** Live fixes in the order they apply. */
  fixes: readonly Pick<StoryGuideFixRow, 'id' | 'kind' | 'target' | 'data' | 'fromSection' | 'fromOffset'>[];
  appVersion: string;
  exportedOn: Date;
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Finds the spot a fix means, or the next one, so that nothing shows earlier in another copy. */
class SpotNumbers {
  private readonly numbers: ReadonlyMap<string, number>;

  constructor(
    private readonly anchors: readonly StoryGuideAnchor[],
    private readonly sections: readonly number[],
  ) {
    this.numbers = new Map(anchors.map((anchor, index) => [anchorKey(anchor), index]));
  }

  find(anchor: StoryGuideAnchor): number | null {
    return this.numbers.get(anchorKey(anchor)) ?? null;
  }

  own(anchor: StoryGuideAnchor): number {
    const number = this.find(anchor);
    if (number === null) throw new Error('the guide has a place that is not among its own');
    return number;
  }

  ownOrNext(anchor: StoryGuideAnchor): number | null {
    const own = this.find(anchor);
    if (own !== null) return own;
    const next = this.anchors.findIndex((candidate) => compareAnchors(candidate, anchor) > 0);
    return next < 0 ? null : next;
  }

  /** A fix shows from the end of the story section before its place, so that end is what is named. */
  from(section: number): GuideFileFrom {
    const before = this.sections.filter((s) => s < section).at(-1);
    if (before === undefined) return 'start';
    return this.ownOrNext({ s: before, end: true }) ?? 'end';
  }
}

function fixesForFile(fixes: GuideFileInput['fixes'], spots: SpotNumbers): GuideFileFix[] {
  return fixes.flatMap((fix) => {
    if (!isFixKind(fix.kind)) return [];
    const data = fixDataWith(fix.kind, fix.data, (value) => {
      const anchor = asAnchor(value);
      if (!anchor) return null;
      // A line that is gone must not hide the next one in its place.
      return fix.kind === 'line-hide' ? spots.find(anchor) : spots.ownOrNext(anchor);
    });
    if (!data) return [];
    return {
      id: fix.id,
      kind: fix.kind,
      target: { key: fix.target.key, names: fix.target.names },
      data,
      from: fix.fromSection === null ? null : spots.from(fix.fromSection),
    };
  });
}

/** A guide as the JSON of a file. Built field by field, so nothing else of the server can get into it. */
export function guideFileJson({ payload, print, book, fixes, appVersion, exportedOn }: GuideFileInput): GuideFileJson {
  const spots = new SpotNumbers(
    guideAnchors(payload),
    payload.sections.map((section) => section.s),
  );
  const { body } = mapGuideBody(
    guideBody(payload),
    (anchor) => spots.own(anchor),
    () => false,
  );
  const line = ({ through, text }: GuideLine<number>) => ({ through, text });
  const lists = (entry: (typeof body.entities)[number] | (typeof body.entities)[number]['joins'][number]) => ({
    names: entry.names.map(({ text, at }) => ({ text, at })),
    lines: entry.lines.map(line),
    ...(entry.profiles ? { profiles: entry.profiles.map(line) } : {}),
  });
  return {
    format: GUIDE_FILE_FORMAT,
    version: GUIDE_FILE_VERSION,
    minReader: GUIDE_FILE_MIN_READER,
    exportedOn: day(exportedOn),
    app: { name: 'bookorbit', version: appVersion },
    book: {
      title: book.title,
      authors: book.authors,
      isbns: book.isbns,
      series: book.series ? { name: book.series.name, index: book.series.index } : null,
      language: payload.language,
      words: print.words,
      letters: print.letters,
    },
    guide: {
      pipeline: payload.pipeline,
      builtOn: day(new Date(payload.builtAt)),
      models: {
        ...(payload.models.fast ? { fast: payload.models.fast } : {}),
        ...(payload.models.careful ? { careful: payload.models.careful } : {}),
      },
      coverage: payload.coverage,
      entities: body.entities.map((entity) => ({
        key: entity.key,
        name: entity.name,
        kind: entity.kind,
        ...lists(entity),
        joins: entity.joins.map((join) => ({ key: join.key, name: join.name, at: join.at, ...lists(join) })),
      })),
      ties: body.ties.map(({ key, a, type, b, label, quotes, count }) => ({ key, a, type, b, label, quotes, count })),
      ...(body.summaries ? { summaries: body.summaries.map(line) } : {}),
    },
    text: {
      fold: GUIDE_FILE_FOLD,
      sketch: packSketch(print.sketch).toString('base64'),
      marks: Buffer.from(print.landmarks).toString('base64'),
      spots: Buffer.from(print.spots).toString('base64'),
      chapters: print.sections.map(({ title, from, to }) => ({ title, from, to })),
    },
    fixes: fixesForFile(fixes, spots),
  };
}

/** The same JSON always gives the same bytes, whatever system it is written on. */
export async function packGuideFile(json: GuideFileJson): Promise<Buffer> {
  const packed = await gzipAsync(JSON.stringify(json), { level: 9 });
  packed[GZIP_OS_BYTE] = GZIP_OS_UNKNOWN;
  return packed;
}
