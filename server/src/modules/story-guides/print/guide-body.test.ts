import type { StoryGuideAnchor } from '@bookorbit/types';

import { guideBody, mapGuideBody, type GuideBody } from './guide-body';
import { publicDomainGuide } from './public-domain-guide.testing';
import { anchorKey, guideAnchors } from './spots';

const same = (a: number, b: number) => a === b;

function body(): GuideBody<number> {
  return {
    entities: [
      {
        key: 'violetta',
        name: 'Violetta',
        kind: 'character',
        names: [
          { text: 'Violetta', at: 2 },
          { text: 'Vi', at: 5 },
        ],
        joins: [
          {
            key: 'the-masked-girl',
            name: 'the masked girl',
            names: [{ text: 'the masked girl', at: 1 }],
            lines: [{ through: 4, text: 'A thief' }],
            at: 6,
          },
        ],
        lines: [
          { through: 4, text: 'A daughter' },
          { through: 8, text: 'A thief after all' },
        ],
        profiles: [{ through: 8, text: 'Took the egg.' }],
        fixed: false,
      },
      { key: 'tom', name: 'Tom', kind: 'character', names: [{ text: 'Tom', at: 3 }], joins: [], lines: [], fixed: false },
    ],
    ties: [
      { key: 'tom|loves|violetta', a: 'tom', type: 'loves', b: 'violetta', label: 'loves', at: 3, quotes: [3, 7], count: 4, fixed: false },
      {
        key: 'the-masked-girl|enemy_of|tom',
        a: 'the-masked-girl',
        type: 'enemy_of',
        b: 'tom',
        label: 'enemy of',
        at: 1,
        quotes: [1],
        count: 1,
        fixed: false,
      },
    ],
    summaries: [
      { through: 4, text: 'Chapter one.' },
      { through: 8, text: 'Chapter two.' },
    ],
  };
}

const without = (...gone: number[]) => mapGuideBody(body(), (at) => (gone.includes(at) ? null : at), same);

describe('mapGuideBody', () => {
  it('changes nothing when every place is kept, and makes new objects', () => {
    const input = body();
    const { body: mapped, losses } = mapGuideBody(input, (at) => at, same);
    expect(mapped).toEqual(input);
    expect(mapped.entities[0]).not.toBe(input.entities[0]);
    expect(losses).toEqual({ entries: 0, names: 0, lines: 0, ties: 0, summaries: 0 });
  });

  it('leaves out a name, a line and a summary without a place', () => {
    const { body: mapped, losses } = without(5, 8);
    expect(mapped.entities[0].names).toEqual([{ text: 'Violetta', at: 2 }]);
    expect(mapped.entities[0].lines).toEqual([{ through: 4, text: 'A daughter' }]);
    expect(mapped.entities[0].profiles).toEqual([]);
    expect(mapped.summaries).toEqual([{ through: 4, text: 'Chapter one.' }]);
    expect(losses).toEqual({ entries: 0, names: 1, lines: 2, ties: 0, summaries: 1 });
  });

  it('leaves out an entry without names, with its joins and every tie on either', () => {
    const { body: mapped, losses } = without(2, 5);
    expect(mapped.entities.map((entity) => entity.key)).toEqual(['tom']);
    expect(mapped.ties).toEqual([]);
    expect(losses).toMatchObject({ entries: 2, ties: 2 });
  });

  it('leaves out a join without its place, and the ties on its key', () => {
    const { body: mapped } = without(6);
    expect(mapped.entities[0].joins).toEqual([]);
    expect(mapped.ties.map((tie) => tie.key)).toEqual(['tom|loves|violetta']);
  });

  it('keeps a tie while one of its quotes has a place', () => {
    expect(without(3).body.ties.map((tie) => tie.key)).not.toContain('tom|loves|violetta');
    const { body: mapped } = without(7);
    expect(mapped.ties[0]).toMatchObject({ at: 3, quotes: [3], count: 3 });
    const first = mapGuideBody(body(), (at) => (at === 1 ? null : at), same).body.ties;
    expect(first.map((tie) => tie.key)).toEqual(['tom|loves|violetta']);
  });

  it('joins lines that now end at the same place, keeping the last', () => {
    const { body: mapped } = mapGuideBody(body(), (at) => (at === 4 ? 8 : at), same);
    expect(mapped.entities[0].lines).toEqual([{ through: 8, text: 'A thief after all' }]);
    expect(mapped.summaries).toEqual([{ through: 8, text: 'Chapter two.' }]);
  });

  it('has no lists a guide from before them lacks', () => {
    const old = body();
    delete old.summaries;
    delete old.entities[0].profiles;
    const { body: mapped } = mapGuideBody(old, (at) => at, same);
    expect(mapped).not.toHaveProperty('summaries');
    expect(mapped.entities[0]).not.toHaveProperty('profiles');
  });
});

describe('guideAnchors', () => {
  it('lists every place of a guide once, in reading order', async () => {
    const guide = await publicDomainGuide();
    const anchors = guideAnchors(guide);
    const keys = anchors.map(anchorKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThan(100);
    const seen = new Set<string>();
    mapGuideBody(
      guideBody(guide),
      (anchor: StoryGuideAnchor) => {
        seen.add(anchorKey(anchor));
        return anchor;
      },
      (a, b) => a === b,
    );
    for (const tie of guide.ties) seen.add(anchorKey(tie.at));
    expect(seen).toEqual(new Set(keys));
    const place = (anchor: StoryGuideAnchor) => anchor.s * 1e7 + ('end' in anchor ? 9e6 : anchor.o);
    for (let i = 1; i < anchors.length; i++) expect(place(anchors[i])).toBeGreaterThanOrEqual(place(anchors[i - 1]));
  });
});
