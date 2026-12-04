import type { StoryGuideAnchor, StoryGuideFixPosition, StoryGuidePayloadV1, StoryGuidePrevious } from '@bookorbit/types';

import type { StoryGuideFixCopy } from '../fixes/story-guide-fixes.repository';
import type { GuideBody } from '../print/guide-body';
import type { StorySection } from '../text/story-sections';
import { fixDataWith, type GuideFile, type GuideFileFix, type GuideFileFrom } from './guide-file';
import type { StoryGuidePreviousInfo } from './story-guide-sharing.repository';

/** Where an imported guide came from, as its artifact keeps it. */
export interface StoryGuideImportOrigin {
  kind: 'import';
  importId: number;
  importedAt: string;
  /** How much of the file's text is in this copy. */
  located: number;
  /** The file's own facts: the day it was built, and the names of the models that built it. */
  builtAt: string;
  models: GuideFile['guide']['models'];
  /** Fixes for everyone it brought here. They go when it goes. */
  fixIds: string[];
}

/** A file names only the day a guide was built, so the middle of it stands for the time in every time zone. */
export function builtAtOf(builtOn: string): string {
  return `${builtOn}T12:00:00.000Z`;
}

/** The guide an import replaced, as its book's managers are told of it. */
export function previousGuide({ sha256, origin, builtAt, expiresAt }: StoryGuidePreviousInfo): StoryGuidePrevious {
  const from = origin as Partial<StoryGuideImportOrigin> | null;
  return { tag: sha256, imported: from?.kind === 'import', builtAt: from?.builtAt ?? builtAt.toISOString(), until: expiresAt.toISOString() };
}

/** A guide from a file as an ordinary guide of one text. */
export function importedGuide(
  file: GuideFile,
  body: GuideBody<StoryGuideAnchor>,
  target: { textKey: string; sections: readonly StorySection[] },
): StoryGuidePayloadV1 {
  const { pipeline, builtOn, models, coverage } = file.guide;
  return {
    format: 1,
    textKey: target.textKey,
    pipeline,
    builtAt: builtAtOf(builtOn),
    language: file.book.language,
    models,
    coverage,
    fixesRevision: 0,
    sections: target.sections.map(({ s, title, chars, h }) => ({ s, title, chars, h })),
    ...body,
  };
}

/** Takes the places of a file's fixes to a text. `anchors` has one for each spot, null where it has no place. */
class FixPlaces {
  constructor(
    private readonly anchors: readonly (StoryGuideAnchor | null)[],
    private readonly sections: readonly number[],
  ) {}

  /** The spot's place, or the next one there is, so that nothing shows early. */
  atOrAfter(spot: number): StoryGuideAnchor | null {
    for (let index = spot; index < this.anchors.length; index++) if (this.anchors[index]) return this.anchors[index];
    return null;
  }

  at(spot: number): StoryGuideAnchor | null {
    return this.anchors[spot] ?? null;
  }

  /** A fix shows from the end of the chapter it names, so it starts with the chapter after that. */
  from(from: GuideFileFrom): StoryGuideFixPosition {
    if (from === 'start') return { s: this.sections[0] ?? 0, o: 0 };
    const last = this.sections.at(-1) ?? 0;
    const end = from === 'end' ? null : this.atOrAfter(from);
    const after = end ? end.s : last;
    return { s: this.sections.find((s) => s > after) ?? after + 1, o: 0 };
  }
}

/**
 * The file's fixes for everyone as rows of a text. They keep their order by counting on from `at`,
 * which also puts them after the fixes the text has. One whose place is not there is left out.
 */
export function importedFixes(
  fixes: readonly GuideFileFix[],
  anchors: readonly (StoryGuideAnchor | null)[],
  sections: readonly number[],
  { at, userId }: { at: Date; userId: number },
): StoryGuideFixCopy[] {
  const places = new FixPlaces(anchors, sections);
  return fixes.flatMap((fix, index) => {
    const data = fixDataWith(fix.kind, fix.data, (value) =>
      fix.kind === 'line-hide' ? places.at(value as number) : places.atOrAfter(value as number),
    );
    if (!data) return [];
    const from = fix.from === null ? null : places.from(fix.from);
    const time = new Date(at.getTime() + index);
    return {
      id: fix.id,
      kind: fix.kind,
      target: fix.target,
      data,
      fromSection: from?.s ?? null,
      fromOffset: from?.o ?? null,
      clientUpdatedAt: time,
      madeAt: time,
      deleted: false,
      updatedBy: userId,
    };
  });
}
