import type { StoryGuidePayloadV1 } from '@bookorbit/types';

import { assembleStoryGuide } from '../pipeline/assemble-step';
import { labReplay } from '../pipeline/lab-replay.testing';
import { publicDomainText } from '../testing/story-guide-fixtures';
import { storySections } from '../text/story-sections';

let cached: Promise<StoryGuidePayloadV1> | null = null;

/**
 * A whole guide of A Study in Scarlet's EPUB: the cast of its saved run with every real anchor, and
 * made-up lines, profiles, ties and summaries at real places.
 */
export function publicDomainGuide(): Promise<StoryGuidePayloadV1> {
  cached ??= (async () => {
    const { book, text } = await publicDomainText();
    const replay = await labReplay();
    const throughs = text.chapters.flatMap((chapter) =>
      chapter.parts.map((part) => ({ chapter: chapter.number, part: chapter.parts.length > 1 ? part.part : null })),
    );
    const cast = replay.review.cast.slice(0, 12);
    const { payload } = assembleStoryGuide({
      textKey: text.key,
      pipeline: 'x1.te1.na1.me1.re1.ti1.li1.pr1.su1.as1',
      builtAt: '2026-11-09T10:00:00.000Z',
      language: 'en',
      models: { fast: 'fast-model', careful: 'careful-model' },
      coverage: 1,
      sections: storySections(book),
      text,
      raw: new Map(book.sections.map((section) => [section.index, section.text])),
      merge: replay.merge,
      review: replay.review,
      ties: replay.review.cast.slice(1, 12).map((entity) => ({
        passage: replay.merge.entities[entity.id].names[0].at.passage,
        narrator: null,
        kept: [
          {
            a: cast[0].name,
            type: 'friend_of',
            b: entity.name,
            aEntity: cast[0].id,
            bEntity: entity.id,
            quote: replay.merge.entities[entity.id].names[0].at,
            evidence: 'quote',
          },
        ],
        dropped: [],
      })),
      lines: throughs.map((through, index) => ({
        through,
        lines: cast.map((entity) => ({ entity: entity.id, name: entity.name, text: `${entity.name} by part ${index + 1}` })),
        dropped: [],
        rewritten: 0,
      })),
      profiles: throughs.map((through, index) => ({
        through,
        profiles: cast.map((entity) => ({ entity: entity.id, name: entity.name, text: `What ${entity.name} has done by part ${index + 1}.` })),
        dropped: [],
        rewritten: 0,
      })),
      summaries: throughs.map((through, index) => ({ through, text: `Part ${index + 1} happens.`, dropped: null, rewritten: false })),
    });
    return payload;
  })();
  return cached;
}
