import type { BookFileTextRow } from '../../../db/schema';
import { createHash } from 'crypto';

import { AiJobPause, AiUnitSkipped } from '../../ai-jobs/ai-feature';
import { AiError } from '../../ai-jobs/ai-jobs.ports';
import { parseJsonReply } from './json-reply';
import { labReplay } from './lab-replay.testing';
import { mergeNames } from './merge-step';
import {
  REVIEW_SYSTEM,
  applyReview,
  firstSighting,
  readReviewAnswer,
  reviewAiStep,
  reviewBatches,
  reviewGroups,
  reviewLine,
  reviewRequests,
} from './review-step';
import { passageOrder } from './step-context';
import { storyLexicon } from './story-lexicon';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from './step-context.testing';
import type { StoryMergedEntity } from './story-guide.types';

function book(chapters: string[][], entries: Record<string, readonly SyntheticEntry[]>) {
  const text = syntheticText(chapters);
  const merge = mergeNames(text.passages, syntheticNames(text, entries));
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  const review = (answered: unknown[]) => applyReview(reviewGroups(answered, merge, text), merge, text);
  return { text, merge, id, review };
}

/** The cabman is Jeff until chapter 3 shows he is Jefferson Hope. */
const cabman = (chapter3: string) =>
  book([['Jeff drove the cab while Holmes watched.'], ['Jefferson Hope sat in the cell.'], [chapter3]], {
    c1p1: [['Jeff'], ['Holmes']],
    c2p1: [['Jefferson Hope']],
    c3p1: chapter3.includes('Jefferson Hope') ? [['Jefferson Hope']] : [['Holmes']],
  });

describe('review prompt', () => {
  it('is the pinned prompt: a change to it bumps the step version', () => {
    expect(createHash('sha256').update(REVIEW_SYSTEM).digest('hex').slice(0, 16)).toBe('0cf894a7cc2b1774');
  });

  it('asks to join the marked lines of one narrator under several names', () => {
    expect(REVIEW_SYSTEM).toContain('A line that ends with "narrator"');
    expect(REVIEW_SYSTEM).toContain('The mark alone never joins two lines.');
  });

  it('lists each entity on one line', () => {
    const entity: StoryMergedEntity = {
      id: 4,
      name: 'Sherlock Holmes',
      first: 'c1p1',
      names: ['Sherlock Holmes', 'Holmes', 'Mr. Holmes'].map((text) => ({
        key: text.toLowerCase().replace('.', ''),
        text,
        at: { passage: 'c1p1', offset: 0, text },
      })),
      kinds: [{ passage: 'c1p1', kind: 'character' }],
      what: [{ passage: 'c1p1', text: 'A detective' }],
      passages: ['c2p1', 'c1p1', 'c2p2'],
    };
    expect(
      reviewLine(
        entity,
        new Map([
          ['c1p1', 1],
          ['c2p1', 2],
          ['c2p2', 2],
        ]),
      ),
    ).toBe('4 | Sherlock Holmes | Holmes, Mr. Holmes | character | 1,2 | A detective');
  });

  it('ends the line of an entity that tells passages as "I" with "narrator", and no other', () => {
    const entity = (id: number, name: string, narrated?: number): StoryMergedEntity => ({
      id,
      name,
      first: 'c1p1',
      names: [{ key: name.toLowerCase(), text: name, at: { passage: 'c1p1', offset: 0, text: name } }],
      kinds: [{ passage: 'c1p1', kind: 'character' }],
      what: [{ passage: 'c1p1', text: 'A schoolgirl' }],
      passages: ['c1p1'],
      ...(narrated ? { narrated } : {}),
    });
    const chapters = new Map([['c1p1', 1]]);
    expect(reviewLine(entity(0, 'Lenuccia', 3), chapters)).toBe('0 | Lenuccia |  | character | 1 | A schoolgirl | narrator');
    expect(reviewLine(entity(1, 'Lila'), chapters)).toBe('1 | Lila |  | character | 1 | A schoolgirl');
  });

  it('asks at medium effort with the whole cast when it fits', () => {
    const { text, merge } = cabman('Holmes laughed.');
    const requests = reviewRequests(merge, text);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ system: REVIEW_SYSTEM, maxOutputTokens: 16000, effort: 'medium' });
    expect(requests[0].user.split('\n')).toHaveLength(merge.entities.length);
  });
});

describe('reviewBatches', () => {
  const entity = (id: number, name: string): StoryMergedEntity => ({
    id,
    name,
    first: 'c1p1',
    names: [{ key: name.toLowerCase(), text: name, at: { passage: 'c1p1', offset: 0, text: name } }],
    kinds: [],
    what: [],
    passages: [],
  });

  it('keeps entities that share a name word together, and cuts a large word with an overlap', () => {
    const entities = [
      entity(0, 'Anna Grey'),
      entity(1, 'Tom Grey'),
      entity(2, 'Ben Smith'),
      entity(3, 'Cara Smith'),
      entity(4, 'Dan Smith'),
      entity(5, 'Eve Smith'),
      entity(6, 'Fay Smith'),
      entity(7, 'Gus Smith'),
      entity(8, 'Lone'),
    ];
    const lines = entities.map(() => 'x'.repeat(9));
    expect(reviewBatches(entities, lines, 1000)).toEqual([[0, 1, 2, 3, 4, 5, 6, 7, 8]]);
    const batches = reviewBatches(entities, lines, 40);
    expect(batches).toEqual([
      [2, 3, 4, 5],
      [5, 6, 7],
      [0, 1, 8],
    ]);
    expect(batches.every((batch) => batch.length * 10 <= 40)).toBe(true);
  });
});

describe('reviewGroups', () => {
  it('keeps real ids, needs two, and never dates a join before the later member appears', () => {
    const { text, merge, id } = cabman('Holmes laughed.');
    const groups = reviewGroups(
      [
        { ids: [id('Jeff'), id('Jefferson Hope'), 99, -1, 'x', id('Jeff')], from: 1 },
        { ids: [id('Jeff'), id('Jefferson Hope')], from: '3' },
        { ids: [id('Jeff'), id('Jefferson Hope')] },
        { ids: [id('Holmes')] },
        'junk',
      ],
      merge,
      text,
    );
    expect(groups).toEqual([
      { ids: [id('Jeff'), id('Jefferson Hope')], from: 2, modelFrom: 1 },
      { ids: [id('Jeff'), id('Jefferson Hope')], from: 3, modelFrom: 3 },
      { ids: [id('Jeff'), id('Jefferson Hope')], from: 2, modelFrom: null },
    ]);
  });
});

describe('applyReview', () => {
  it('joins an ordinary group at the later member’s first appearance', () => {
    const { id, review, merge, text } = cabman('Holmes laughed.');
    const result = review([{ ids: [id('Jefferson Hope'), id('Jeff')], from: 1 }]);
    expect(result.joins).toEqual([
      { member: id('Jefferson Hope'), into: id('Jeff'), chapter: 2, at: { passage: 'c2p1', offset: 0, text: 'Jefferson Hope' }, reveal: false },
    ]);
    expect(result.joins[0].at).toEqual(firstSighting(merge.entities[id('Jefferson Hope')], passageOrder(text)));
    expect(result.cast).toHaveLength(2);
    expect(result.cast[0]).toEqual({ id: id('Jeff'), name: 'Jeff', kind: 'character', members: [id('Jeff'), id('Jefferson Hope')] });
  });

  it('joins a reveal at a short quote naming both, from the chapter given', () => {
    const { id, review } = cabman('Holmes said the cabman Jeff was Jefferson Hope all along.');
    const result = review([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 3 }]);
    expect(result.joins).toEqual([
      {
        member: id('Jeff'),
        into: id('Jefferson Hope'),
        chapter: 3,
        at: { passage: 'c3p1', offset: 23, text: 'Jeff was Jefferson Hope' },
        reveal: true,
      },
    ]);
    expect(result.blocked).toEqual([]);
  });

  it('keeps a reveal without a quote as two entries', () => {
    const { id, review } = cabman('Holmes laughed.');
    const result = review([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 3 }]);
    expect(result.joins).toEqual([]);
    expect(result.cast).toHaveLength(3);
    expect(result.blocked).toEqual([
      { id: id('Jeff'), reason: 'reveal-without-quote' },
      { id: id('Jefferson Hope'), reason: 'reveal-without-quote' },
    ]);
  });

  it('keeps a reveal whose only quote is too long as two entries', () => {
    const { id, review } = cabman(`Jeff ${'and then the long road went on '.repeat(3)}to Jefferson Hope.`);
    expect(review([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 3 }]).joins).toEqual([]);
  });

  it('keeps out honorifics, a surname two people share, other kinds and a person with a conflicting name', () => {
    const { id, review } = book(
      [
        ['Enoch Drebber and Joseph Drebber met Sir and Holmes on Baker Street.'],
        ['Drebber sat. Sherlock Holmes of Baker Street laughed. Harry Potter and James Potter waved.'],
      ],
      {
        c1p1: [['Enoch Drebber'], ['Joseph Drebber'], ['Sir'], ['Holmes'], ['Baker Street', [], 'place']],
        c2p1: [['Drebber'], ['Sherlock Holmes'], ['Baker Street', [], 'place'], ['Harry Potter'], ['James Potter']],
      },
    );
    const result = review([
      { ids: [id('Holmes'), id('Sir')] },
      { ids: [id('Enoch Drebber'), id('Drebber')] },
      { ids: [id('Holmes'), id('Sherlock Holmes'), id('Baker Street')] },
      { ids: [id('Harry Potter'), id('James Potter')] },
    ]);
    expect(result.blocked).toEqual([
      { id: id('Sir'), reason: 'honorific' },
      { id: id('Drebber'), reason: 'shared-surname' },
      { id: id('Baker Street'), reason: 'other-kind' },
      { id: id('James Potter'), reason: 'another-person' },
    ]);
    expect(result.joins.map((join) => [join.member, join.into])).toEqual([[id('Sherlock Holmes'), id('Holmes')]]);
  });

  it('names a cast entity after the member with the most passages, which the others join', () => {
    const { id, review } = book([['Jeff ran.'], ['Jeff Hope ran.'], ['Jeff Hope sat.']], {
      c1p1: [['Jeff']],
      c2p1: [['Jeff Hope']],
      c3p1: [['Jeff Hope']],
    });
    const result = review([{ ids: [id('Jeff'), id('Jeff Hope')] }]);
    expect(result.cast).toEqual([{ id: id('Jeff Hope'), name: 'Jeff Hope', kind: 'character', members: [id('Jeff Hope'), id('Jeff')] }]);
    expect(result.joins).toMatchObject([{ member: id('Jeff'), into: id('Jeff Hope'), chapter: 2, reveal: false }]);
  });
});

describe('applyReview evidence for a group that is not a reveal', () => {
  const bennets = (texts: string[][], entries: Record<string, SyntheticEntry[]>) => book(texts, entries);

  it('keeps a title and surname apart from a full name when several people carry the surname and the chapters list both', () => {
    const { id, review } = bennets([['Mr. Bennet read. Jane Bennet and Lydia Bennet sat.']], {
      c1p1: [['Mr. Bennet'], ['Jane Bennet'], ['Lydia Bennet']],
    });
    const result = review([{ ids: [id('Jane Bennet'), id('Mr. Bennet')], from: 1 }]);
    expect(result.joins).toEqual([]);
    expect(result.blocked).toEqual([{ id: id('Mr. Bennet'), reason: 'another-person' }]);
  });

  it('still joins them when the surname is carried by one person, or the chapters never list both together', () => {
    const one = bennets([['Mr. Bennet read. Thomas Bennet sat.']], { c1p1: [['Mr. Bennet'], ['Thomas Bennet']] });
    expect(one.review([{ ids: [one.id('Thomas Bennet'), one.id('Mr. Bennet')], from: 1 }]).joins).toHaveLength(1);
    const apart = bennets([['Mr. Bennet read.'], ['Thomas Bennet and Lydia Bennet sat.']], {
      c1p1: [['Mr. Bennet']],
      c2p1: [['Thomas Bennet'], ['Lydia Bennet']],
    });
    expect(apart.review([{ ids: [apart.id('Thomas Bennet'), apart.id('Mr. Bennet')], from: 2 }]).joins).toHaveLength(1);
  });

  it('keeps two full names with the same first name and different family names apart', () => {
    const { id, review } = bennets([['George Wickham spoke.'], ['George Darcy rode.']], {
      c1p1: [['George Wickham']],
      c2p1: [['George Darcy']],
    });
    const result = review([{ ids: [id('George Wickham'), id('George Darcy')], from: 2 }]);
    expect(result.joins).toEqual([]);
    expect(result.blocked.map((item) => item.reason)).toEqual(['another-person']);
  });

  it('keeps names that share no word apart, unless the text says one is the other', () => {
    const entries = { c1p1: [['Colonel Fitzwilliam'] as SyntheticEntry], c2p1: [['Charlotte Lucas'] as SyntheticEntry] };
    const plain = bennets([['Colonel Fitzwilliam rode.'], ['Charlotte Lucas sat.']], entries);
    const result = plain.review([{ ids: [plain.id('Colonel Fitzwilliam'), plain.id('Charlotte Lucas')], from: 2 }]);
    expect(result.joins).toEqual([]);
    expect(result.blocked.map((item) => item.reason).sort()).toEqual(['no-name-link', 'no-name-link']);

    const near = bennets([['Colonel Fitzwilliam rode.'], ['Charlotte Lucas, known as Colonel Fitzwilliam, sat.']], entries);
    const cued = near.review([{ ids: [near.id('Colonel Fitzwilliam'), near.id('Charlotte Lucas')], from: 2 }]);
    expect(cued.joins).toHaveLength(1);
    expect(cued.blocked).toEqual([]);
  });

  it('leaves a reveal to its quote, whatever the names', () => {
    const { id, review } = bennets([['Strider sat.'], ['Aragorn rose.'], ['Strider was Aragorn all along.']], {
      c1p1: [['Strider']],
      c2p1: [['Aragorn']],
      c3p1: [['Strider'], ['Aragorn']],
    });
    expect(review([{ ids: [id('Strider'), id('Aragorn')], from: 3 }]).joins).toHaveLength(1);
  });
});

describe('reviewAiStep', () => {
  function threeBatches(reply: Parameters<typeof fakeStepContext>[1]) {
    const names = ['Jeff', 'Jefferson Hope', 'Pat', 'Patrick Burns', 'Liz', 'Liza Stone'];
    // Pad the descriptions so only two entries fit per request at the production context size.
    const description = 'x'.repeat(90_000);
    const { text, merge } = book([[names.join(' ')]], {
      c1p1: names.map((name) => [name, [], 'character', description]),
    });
    return fakeStepContext({ text: { book: text }, merge: { book: merge } }, reply);
  }

  it('reviews the cast on the careful slot and applies the answer', async () => {
    const { text, merge, id } = cabman('Holmes laughed.');
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () =>
      JSON.stringify({ groups: [{ ids: [id('Jeff'), id('Jefferson Hope')], from: 2 }] }),
    );
    const step = reviewAiStep();
    expect(step).toMatchObject({ id: 'review', version: 4, slot: 'careful', dependsOn: ['text', 'merge'] });
    expect(step.units(ctx)).toEqual([{ id: 'cast' }]);
    expect(step.fingerprint(ctx, { id: 'cast' })).toMatch(/^[0-9a-f]{64}$/);
    const result = await step.run(ctx, { id: 'cast' });
    expect(result).toMatchObject({ joins: [{ member: id('Jefferson Hope'), chapter: 2 }] });
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0].effort).toBe('medium');
  });

  it('leaves the cast out after two answers with no groups', async () => {
    const { text, merge } = cabman('Holmes laughed.');
    const ctx = fakeStepContext({ text: { book: text }, merge: { book: merge } }, () => '{"answer": "none"}');
    await expect(reviewAiStep().run(ctx, { id: 'cast' })).rejects.toMatchObject({ reason: 'invalid-json' });
    expect(ctx.requests).toHaveLength(2);
  });

  it.each([
    ['truncated JSON', '{"groups":[{"ids":[2,3]},{"ids":[2,2]},', 4],
    ['output limit', new AiError('too-long'), 3],
    ['invalid provider JSON', new AiError('invalid-json'), 3],
  ] as const)('keeps both surrounding batches after %s and leaves the missing pair apart', async (_, failure, calls) => {
    const ctx = threeBatches(({ user }) => {
      if (user.startsWith('2 |')) return failure;
      const ids = user.startsWith('0 |') ? [0, 1] : [4, 5];
      return JSON.stringify({ groups: [{ ids }, { ids: [ids[0], ids[0]] }] });
    });
    const result = await reviewAiStep().run(ctx, { id: 'cast' });
    expect(ctx.requests).toHaveLength(calls);
    expect(result).toMatchObject({
      groups: [{ ids: [0, 1] }, { ids: [4, 5] }],
      cast: [{ members: [0, 1] }, { members: [2] }, { members: [3] }, { members: [4, 5] }],
    });
  });

  it('counts a valid empty answer as a reviewed batch even when every other batch fails', async () => {
    const ctx = threeBatches((_, index) => (index === 1 ? '{"groups":[]}' : new AiError('too-long')));
    const result = await reviewAiStep().run(ctx, { id: 'cast' });
    expect(result).toMatchObject({ groups: [], joins: [] });
    expect(ctx.requests).toHaveLength(3);
  });

  it('still leaves the review out when every batch fails', async () => {
    const ctx = threeBatches(() => new AiError('too-long'));
    await expect(reviewAiStep().run(ctx, { id: 'cast' })).rejects.toMatchObject({ code: 'too-long' });
    expect(ctx.requests).toHaveLength(3);
  });

  it.each([
    new AiJobPause('over-estimate'),
    new AiError('cancelled'),
    new AiError('provider-down'),
    new AiUnitSkipped('refused'),
    new AiUnitSkipped('filtered'),
    new Error('unexpected failure'),
  ])('propagates $message immediately even after a successful batch', async (error) => {
    const ctx = threeBatches((_, index) => (index === 0 ? '{"groups":[]}' : error));
    await expect(reviewAiStep().run(ctx, { id: 'cast' })).rejects.toBe(error);
    expect(ctx.requests).toHaveLength(2);
  });
});

describe('the saved public-domain review', () => {
  it('builds the lab cast from the saved reply, every join dated', async () => {
    const replay = await labReplay();
    const { merge, review, text } = replay;
    expect(readReviewAnswer(parseJsonReply(replay.lab.review.raw) ?? {})).toHaveLength(replay.lab.review.groups.length);
    const sets = (groups: number[][]) => groups.map((ids) => [...ids].sort((a, b) => a - b).join(',')).sort();
    const labFinal = replay.lab.final as { ids: number[] }[];
    expect(review.cast).toHaveLength(251);
    expect(sets(review.cast.map((entity) => entity.members))).toEqual(sets(labFinal.map((entity) => entity.ids)));
    expect(review.groups.map((group) => [group.ids, group.from])).toEqual(replay.lab.review.groups.map((group) => [group.ids, group.from]));

    const order = passageOrder(text);
    expect(review.joins).toHaveLength(12);
    expect(review.joins.filter((join) => join.reveal)).toHaveLength(0);
    for (const join of review.joins) {
      const sighting = firstSighting(merge.entities[join.member], order);
      const into = firstSighting(merge.entities[join.into], order);
      const later = order.get(sighting.passage)! >= order.get(into.passage)! ? sighting : into;
      expect(order.get(join.at.passage)).toBeGreaterThanOrEqual(order.get(later.passage)!);
    }
    expect(review.blocked).toEqual([
      { id: 156, reason: 'shared-surname' },
      { id: 163, reason: 'shared-surname' },
      { id: 202, reason: 'honorific' },
    ]);
  });
});

it('keeps a French title on its own out of a review join even with identical upstream cast entries', async () => {
  const { text, merge } = book([['Mme. On attend Mme Caron.']], { c1p1: [['Mme'], ['Mme Caron']] });
  const step = reviewAiStep();
  const inputs = { text: { book: text }, merge: { book: merge } };
  const ctx = (language: string) => fakeStepContext(inputs, () => '{"groups":[{"ids":[0,1]}]}', { text: { language } as BookFileTextRow });
  const unit = { id: 'cast' };
  const en = ctx('en');
  const fr = ctx('fr');
  expect(await step.run(en, unit)).toMatchObject({ cast: [{ members: [0, 1] }] });
  expect(await step.run(fr, unit)).toMatchObject({ blocked: [{ id: 0, reason: 'honorific' }] });
  expect(step.fingerprint(fr, unit)).not.toBe(step.fingerprint(en, unit));
  expect(step.fingerprint(ctx('es'), unit)).toBe(step.fingerprint(en, unit));
});

it('keeps co-present French characters with distinct surname particles apart when the model joins them', () => {
  const { text, merge } = book([['Luc de La Perrière retrouve Luc Perrière, son voisin.']], {
    c1p1: [['Luc de La Perrière'], ['Luc Perrière']],
  });
  const result = applyReview(reviewGroups([{ ids: [0, 1] }], merge, text), merge, text, storyLexicon('fr'));
  expect(result.cast.map((person) => person.members)).toEqual([[0], [1]]);
  expect(result.blocked).toEqual([{ id: 1, reason: 'another-person' }]);
});

it('keeps a particle difference conservative in one passage and permits an explicit cross-passage join', () => {
  const french = storyLexicon('fr');
  const same = book([['Charles de Montfort signe aussi Charles Montfort.']], { c1p1: [['Charles de Montfort'], ['Charles Montfort']] });
  const review = applyReview(reviewGroups([{ ids: [0, 1] }], same.merge, same.text), same.merge, same.text, french);
  expect(review.cast.map(({ members }) => members)).toEqual([[0], [1]]);

  const later = book([['Charles de Montfort cache sa signature.'], ['Charles Montfort montre sa signature : il se nomme Charles de Montfort.']], {
    c1p1: [['Charles de Montfort']],
    c2p1: [['Charles Montfort']],
  });
  const reveal = applyReview(reviewGroups([{ ids: [0, 1], from: 2 }], later.merge, later.text), later.merge, later.text, french);
  expect(reveal.cast.map(({ members }) => members)).toEqual([[0, 1]]);
  expect(reveal.joins).toMatchObject([{ chapter: 2, at: { passage: 'c2p1', offset: 0 } }]);
});
