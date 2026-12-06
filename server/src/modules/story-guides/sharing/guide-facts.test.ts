import { describe, expect, it } from 'vitest';
import type { StoryGuideEntity, StoryGuidePayloadV1 } from '@bookorbit/types';

import { comparePeople, guideCounts, guideFacts, modelNamesOf, sectionReached } from './guide-facts';

const person = (
  name: string,
  options: Partial<StoryGuideEntity> & { known?: [string, number][]; says?: [string, number][] } = {},
): StoryGuideEntity => {
  const { known = [[name, 0]], says = [[`${name} so far`, 1]], ...rest } = options;
  return {
    key: name.toLowerCase(),
    name,
    kind: 'character',
    names: known.map(([text, s]) => ({ text, at: { s, o: 0, q: text } })),
    joins: [],
    lines: says.map(([text, s]) => ({ text, through: { s, end: true as const } })),
    fixed: false,
    ...rest,
  };
};
const guide = (...entities: StoryGuideEntity[]) => ({ entities, ties: [] }) as unknown as StoryGuidePayloadV1;

describe('guideFacts', () => {
  it('counts what the card shows and names each model once, the careful one first', () => {
    const facts = guideFacts(
      {
        ...guide(person('Holmes'), person('London', { kind: 'place' }), person('The Agency', { kind: 'group' }), person('Rache', { kind: 'idea' })),
        summaries: [],
      },
      { builtAt: '2026-11-28T12:00:00.000Z', models: { fast: 'small', careful: 'large' }, fixes: 3 },
    );
    expect(facts).toEqual({
      builtAt: '2026-11-28T12:00:00.000Z',
      models: ['large', 'small'],
      people: 1,
      places: 1,
      terms: 1,
      ties: 0,
      summaries: 0,
      fixes: 3,
    });
    expect(modelNamesOf({ fast: 'one', careful: 'one' })).toEqual(['one']);
    expect(modelNamesOf({})).toEqual([]);
  });
});

describe('guideCounts', () => {
  it('counts each kind, and leaves groups out of the terms', () => {
    const body = {
      ...guide(
        person('Holmes'),
        person('Watson'),
        person('London', { kind: 'place' }),
        person('The Agency', { kind: 'group' }),
        person('Rache', { kind: 'idea' }),
        person('A revolver', { kind: 'object' }),
      ),
      ties: [{}, {}, {}],
      summaries: [{}, {}],
    };
    expect(guideCounts(body as unknown as Parameters<typeof guideCounts>[0])).toEqual({ people: 2, places: 1, terms: 2, ties: 3, summaries: 2 });
  });

  it('reads a guide built before chapter summaries as having none, and an empty one as holding nothing', () => {
    expect(guideCounts(guide(person('Holmes')) as unknown as Parameters<typeof guideCounts>[0])).toMatchObject({ people: 1, summaries: 0 });
    expect(guideCounts({ entities: [], ties: [] })).toEqual({ people: 0, places: 0, terms: 0, ties: 0, summaries: 0 });
  });
});

describe('sectionReached', () => {
  const sections = [
    { s: 3, chars: 100 },
    { s: 4, chars: 100 },
    { s: 6, chars: 100 },
    { s: 7, chars: 100 },
  ];

  it('counts only whole sections, and leaves room for pages that are not part of the story', () => {
    expect(sectionReached(0, sections)).toBe(-1);
    expect(sectionReached(25, sections)).toBe(-1);
    expect(sectionReached(30, sections)).toBe(3);
    expect(sectionReached(54.9, sections)).toBe(3);
    expect(sectionReached(55, sections)).toBe(4);
    expect(sectionReached(97, sections)).toBe(6);
  });

  it('counts everything once the book is finished', () => {
    expect(sectionReached(98, sections)).toBe(7);
    expect(sectionReached(100, [])).toBe(-1);
  });
});

describe('comparePeople', () => {
  it('gives the latest each guide says by the section somebody has finished', () => {
    const says: [string, number][] = [
      ['A doctor.', 1],
      ['A doctor who is married.', 5],
    ];
    const now = guide(person('Watson', { says }));
    const file = guide(
      person('Watson', { says: [['An army doctor.', 2]], profiles: [{ text: 'An army doctor, home from the war.', through: { s: 2, end: true } }] }),
    );
    expect(comparePeople(now, file, 3)).toEqual([{ name: 'Watson', current: 'A doctor.', imported: 'An army doctor, home from the war.' }]);
    expect(comparePeople(now, file, 6)[0].current).toBe('A doctor who is married.');
    expect(comparePeople(now, file, 1)).toEqual([]);
    expect(comparePeople(now, file, -1)).toEqual([]);
  });

  it('never joins two people by a name the book gives later', () => {
    const now = guide(person('Jefferson Hope'));
    const file = guide(
      person('The cabman', {
        known: [
          ['The cabman', 0],
          ['Jefferson Hope', 9],
        ],
      }),
    );
    expect(comparePeople(now, file, 4)).toEqual([]);
    expect(comparePeople(now, file, 9)).toHaveLength(1);
  });

  it('goes by the name somebody has at that point, not by the one they end up with', () => {
    const later = person('Queen Anne', {
      known: [
        ['Anne', 0],
        ['Queen Anne', 8],
      ],
    });
    expect(comparePeople(guide(later), guide(person('Anne')), 4)[0].name).toBe('Anne');
  });

  it('prefers the person who goes by the name, and pairs nobody twice', () => {
    const file = guide(
      person('Mr. Weasley', {
        known: [
          ['Weasley', 0],
          ['Mr. Weasley', 0],
        ],
      }),
      person('Weasley', { says: [['The youngest.', 0]] }),
    );
    expect(comparePeople(guide(person('Weasley')), file, 2)[0].imported).toBe('The youngest.');
    expect(comparePeople(guide(person('Weasley'), person('weasley')), guide(person('Weasley')), 2)).toHaveLength(1);
  });

  it('leaves out places and people only one guide knows', () => {
    const now = guide(person('London', { kind: 'place' }), person('Holmes'));
    expect(comparePeople(now, guide(person('London', { kind: 'place' }), person('Watson')), 2)).toEqual([]);
  });
});
