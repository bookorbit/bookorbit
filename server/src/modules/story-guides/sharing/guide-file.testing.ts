import { join } from 'path';
import type { StoryGuidePayloadV1 } from '@bookorbit/types';

import type { StoryGuideBookHints } from '../../../db/schema';
import { publicDomainGuide } from '../print/public-domain-guide.testing';
import { compareAnchors, guideAnchors } from '../print/spots';
import { foldBook, placeGuide, printOf } from '../print/story-print';
import { packLandmarks, packSpots, unpackLandmarks, unpackSpots } from '../print/pack';
import type { FoldedText } from '../print/fold';
import { FIXTURES_DIR, publicDomainText } from '../testing/story-guide-fixtures';
import { storySections, type StorySection } from '../text/story-sections';
import type { GuideFile } from './guide-file';
import { guideFileJson, type GuideFileInput } from './guide-file-writer';

/** A file written by the first version, which every later one has to read. */
export const FIRST_GUIDE_FILE = join(FIXTURES_DIR, 'a-study-in-scarlet-v1.storyguide');

export const PUBLIC_DOMAIN_BOOK: StoryGuideBookHints = {
  title: 'A Study in Scarlet',
  authors: ['Arthur Conan Doyle'],
  isbns: ['9780140439083'],
  series: { name: 'Sherlock Holmes', index: '1' },
};

/** The fixture's guide with what its run left out: a person who joins another, and ties between people. */
export async function wholeGuide(): Promise<StoryGuidePayloadV1> {
  const guide = await publicDomainGuide();
  const [a, b, c, d] = guide.entities.filter((entity) => entity.lines.length > 5);
  const at = [d.names[0].at, ...guide.entities.slice(40, 46).map((entity) => entity.names[0].at)].sort(compareAnchors);
  const tie = (x: typeof a, type: string, y: typeof a, quotes: typeof at) => ({
    key: `${x.key}|${type}|${y.key}`,
    ...{ a: x.key, type, b: y.key, label: type.replace('_', ' '), at: quotes[0], quotes, count: quotes.length + 2, fixed: false },
  });
  const join = { key: d.key, name: d.name, names: d.names, lines: d.lines, profiles: d.profiles, at: at[5] };
  return {
    ...guide,
    entities: guide.entities.filter((entity) => entity !== d).map((entity) => (entity === a ? { ...a, joins: [join] } : entity)),
    ties: [
      tie(a, 'friend_of', b, at.slice(1, 4)),
      tie(b, 'works_for', c, at.slice(2, 3)),
      tie(c, 'knows', join as unknown as typeof a, at.slice(4, 6)),
    ],
  };
}

export interface PublicDomainFile {
  guide: StoryGuidePayloadV1;
  text: FoldedText;
  sections: StorySection[];
  input: GuideFileInput;
}

/** Everything a file of A Study in Scarlet's guide is written from, and the text to place it in. */
export async function publicDomainFile(fixes: GuideFileInput['fixes'] = []): Promise<PublicDomainFile> {
  const [guide, { book }] = await Promise.all([wholeGuide(), publicDomainText()]);
  const sections = storySections(book);
  const text = foldBook(book, sections);
  const { letters, sketch, landmarks, spots, sections: chapters } = printOf(text, sections, guideAnchors(guide));
  const print = {
    letters,
    words: sections.reduce((total, section) => total + section.words, 0),
    language: 'en',
    sketch,
    landmarks: packLandmarks(landmarks),
    spots: packSpots(spots),
    sections: chapters,
  };
  return {
    guide,
    text,
    sections,
    input: { payload: guide, print, book: PUBLIC_DOMAIN_BOOK, fixes, appVersion: '3.13.0', exportedOn: new Date('2026-12-02T09:30:00.000Z') },
  };
}

export async function publicDomainJson(fixes?: GuideFileInput['fixes']) {
  return guideFileJson((await publicDomainFile(fixes)).input);
}

/** Places a file's guide in a text, as the worker does. */
export function placeFile({ source, guide }: GuideFile, text: FoldedText) {
  const { letters, landmarks, spots } = source;
  return placeGuide({ landmarks: unpackLandmarks(landmarks, letters), spots: unpackSpots(spots, letters) }, guide.body, text);
}
