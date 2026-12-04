import { STORY_GUIDE_FIX_KINDS, type StoryGuideFixKind, type StoryGuideFixTarget } from '@bookorbit/types';

import type { StoryGuideBookHints } from '../../../db/schema';
import type { GuideBody } from '../print/guide-body';
import type { PackedSource } from '../print/story-print-tasks';
import type { PrintSection } from '../print/story-print';

/**
 * The `.storyguide` file: one guide as gzipped JSON, with every place in the book given as the number
 * of a spot and no words of the book. `docs/STORY_GUIDE_FILE.md` describes it for other apps, and a
 * file written today is read by every later version: fields are only ever added.
 */
export const GUIDE_FILE_FORMAT = 'bookorbit-story-guide';
export const GUIDE_FILE_VERSION = 1;
/** The oldest reader that understands what this one writes. It only goes up when an old one would get it wrong. */
export const GUIDE_FILE_MIN_READER = 1;
/** The folding and hashes of `text`. A file cannot be folded again, so every version stays readable. */
export const GUIDE_FILE_FOLD = 1;
export const GUIDE_FILE_EXTENSION = '.storyguide';

/** Where a fix that adds text shows from: after the chapter a spot is in, from the start, or after the end. */
export type GuideFileFrom = number | 'start' | 'end';

/** A fix for everyone, with no account and no times. They apply in the order they stand in. */
export interface GuideFileFix {
  id: string;
  kind: StoryGuideFixKind;
  target: StoryGuideFixTarget;
  /** As in `StoryGuideFixData`, but `through` is the number of a spot. */
  data: Record<string, unknown>;
  from: GuideFileFrom | null;
}

export interface GuideFileBook extends StoryGuideBookHints {
  language: string;
  words: number;
  letters: number;
}

export interface GuideFileModels {
  fast?: string;
  careful?: string;
}

/** The JSON inside a file, as this server writes it. */
export interface GuideFileJson {
  format: typeof GUIDE_FILE_FORMAT;
  version: number;
  minReader: number;
  exportedOn: string;
  app: { name: string; version: string };
  book: GuideFileBook;
  guide: {
    pipeline: string;
    /** The day it was built, without a time. */
    builtOn: string;
    models: GuideFileModels;
    coverage: number;
    entities: unknown[];
    ties: unknown[];
    summaries?: unknown[];
  };
  text: {
    fold: number;
    sketch: string;
    marks: string;
    spots: string;
    chapters: { title: string | null; from: number; to: number }[];
  };
  fixes: GuideFileFix[];
}

/** A file that passed every check, in objects of this server's own making. */
export interface GuideFile {
  exportedOn: string | null;
  app: { name: string; version: string } | null;
  book: GuideFileBook;
  guide: { pipeline: string; builtOn: string; models: GuideFileModels; coverage: number; body: GuideBody<number> };
  source: PackedSource;
  spots: number;
  sketch: number[];
  sections: PrintSection[];
  fixes: GuideFileFix[];
  /** Single items that made no sense and were left out. */
  dropped: number;
}

const FIX_KINDS: ReadonlySet<string> = new Set(STORY_GUIDE_FIX_KINDS);

export function isFixKind(kind: unknown): kind is StoryGuideFixKind {
  return typeof kind === 'string' && FIX_KINDS.has(kind);
}

/** The fields of a fix's data that its kind reads, and no others, with `through` given anew. Null when it has no place. */
export function fixDataWith(
  kind: StoryGuideFixKind,
  data: Record<string, unknown>,
  through: (value: unknown) => unknown,
): Record<string, unknown> | null {
  const target = (value: unknown): StoryGuideFixTarget => {
    const { key, names } = (value ?? {}) as Record<string, unknown>;
    return { key: key as string, names: names as string[] };
  };
  const sides = () => ({ ...(data.a === undefined ? {} : { a: data.a }), ...(data.b === undefined ? {} : { b: data.b }) });
  switch (kind) {
    case 'rename':
    case 'split':
      return { name: data.name };
    case 'kind':
    case 'guide-kind':
      return { kind: data.kind };
    case 'merge':
      return { into: target(data.into) };
    case 'hide':
      return {};
    case 'line': {
      if (data.through === undefined) return { text: data.text };
      const place = through(data.through);
      return place === null ? null : { text: data.text, through: place };
    }
    case 'line-hide': {
      const place = through(data.through);
      return place === null ? null : { through: place };
    }
    case 'tie-hide':
      return sides();
    case 'tie-type':
      return { type: data.type, ...sides() };
    case 'tie-add':
      return { type: data.type, b: target(data.b) };
  }
}
