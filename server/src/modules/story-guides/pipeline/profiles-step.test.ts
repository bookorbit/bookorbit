import { laterNames } from './lines-step';
import { mergeNames } from './merge-step';
import {
  PROFILES_SCHEMA,
  PROFILES_SYSTEM,
  PROFILES_REWRITE_SYSTEM,
  profileProblem,
  profilesAiStep,
  profilesRequest,
  profilesRows,
  profilesState,
  readProfilesAnswer,
  unitText,
  writeProfiles,
} from './profiles-step';
import { applyReview, reviewGroups } from './review-step';
import { fakeStepContext, syntheticNames, syntheticText } from './step-context.testing';
import { storyLexicon } from './story-lexicon';
import type { StoryProfilesResult } from './story-guide.types';

/** The cabman is Jeff until chapter 3 shows he is Jefferson Hope. */
function cabman() {
  const text = syntheticText([
    ['Jeff drove the cab. Holmes watched Jeff.'],
    ['Jefferson Hope sat in the cell. Mr. Holmes smiled on Baker Street.'],
    ['Jeff was Jefferson Hope, he told Holmes.'],
  ]);
  const names = syntheticNames(text, {
    c1p1: [
      ['Jeff', [], 'character', 'A cab driver'],
      ['Holmes', [], 'character', 'A detective'],
    ],
    c2p1: [
      ['Jefferson Hope', [], 'character', 'A prisoner'],
      ['Mr. Holmes', ['Holmes'], 'character', 'a detective'],
      ['Baker Street', [], 'place', 'A street'],
    ],
    c3p1: [
      ['Jefferson Hope', ['Jeff'], 'character', 'A confessed killer'],
      ['Holmes', [], 'character', 'The one who caught him'],
    ],
  });
  const merge = mergeNames(text.passages, names);
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  const review = applyReview(reviewGroups([{ ids: [id('Jeff'), id('Jefferson Hope')], from: 3 }], merge, text), merge, text);
  return {
    text,
    merge,
    review,
    id,
    rows: (index: number, state = new Map<number, string>()) => profilesRows(index, text, merge, review, state),
  };
}

const reply = (profiles: Record<string, string>) =>
  JSON.stringify({ profiles: Object.entries(profiles).map(([name, profile]) => ({ name, profile })) });

describe('profilesRows', () => {
  it('sends the characters present with the names met so far, members apart until their join', () => {
    const { rows, id } = cabman();
    expect(rows(0)).toEqual([
      { entity: id('Holmes'), name: 'Holmes', aliases: [], current: null, joined: [] },
      { entity: id('Jeff'), name: 'Jeff', aliases: [], current: null, joined: [] },
    ]);
    expect(rows(1, new Map([[id('Holmes'), 'A detective who watches the cab driver.']]))).toEqual([
      { entity: id('Holmes'), name: 'Holmes', aliases: ['Mr. Holmes'], current: 'A detective who watches the cab driver.', joined: [] },
      { entity: id('Jefferson Hope'), name: 'Jefferson Hope', aliases: [], current: null, joined: [] },
    ]);
    expect(rows(2).find((row) => row.entity === id('Jefferson Hope'))!.aliases).toEqual(['Jeff']);
  });

  it("brings a member's profile into its entity's row in the unit of its join only", () => {
    const { rows, id } = cabman();
    const state = new Map([
      [id('Jeff'), 'A cab driver whom Holmes watches.'],
      [id('Jefferson Hope'), 'A prisoner in a cell.'],
    ]);
    expect(rows(2, state).find((row) => row.entity === id('Jefferson Hope'))).toMatchObject({
      current: 'A prisoner in a cell.',
      joined: [{ name: 'Jeff', profile: 'A cab driver whom Holmes watches.' }],
    });
    expect(rows(1, state).find((row) => row.entity === id('Jefferson Hope'))!.joined).toEqual([]);
  });
});

describe('unitText', () => {
  it("is the unit's passages in order", () => {
    const text = syntheticText([['a', 'b', 'c'], ['d']], { 1: [2, 1] });
    expect(unitText(0, text)).toBe(`${text.passages[0].text}\n\n${text.passages[1].text}`);
    expect(unitText(2, text)).toBe(text.passages[3].text);
  });
});

describe('profiles prompt', () => {
  it('sends the chapter, then each character with its other names, current profile and joined entries, with the schema', () => {
    expect(
      profilesRequest('Jeff drove the cab.', [
        { entity: 1, name: 'Holmes', aliases: ['Mr. Holmes'], current: 'A detective.', joined: [] },
        { entity: 2, name: 'Jefferson Hope', aliases: ['Jeff'], current: null, joined: [{ name: 'Jeff', profile: 'A cab driver.' }] },
      ]),
    ).toEqual({
      system: PROFILES_SYSTEM,
      user:
        '<chapter>\nJeff drove the cab.\n</chapter>\n\nCharacters:\n' +
        '- Holmes | also: Mr. Holmes | current: A detective.\n' +
        '- Jefferson Hope | also: Jeff | current: none | kept apart until now as Jeff: A cab driver.',
      schema: PROFILES_SCHEMA,
      maxOutputTokens: 12000,
      effort: 'medium',
    });
  });

  it('reads the profiles list, skipping malformed items and stray closing braces, and refuses an answer without one', () => {
    expect(
      readProfilesAnswer({
        profiles: [{ name: 'Mr. Holmes', profile: 'A detective.' }, { name: 'Jeff' }, null, { name: 'Ann', profile: 'A cook. }' }],
      }),
    ).toEqual(
      new Map([
        ['mr holmes', 'A detective.'],
        ['ann', 'A cook.'],
      ]),
    );
    expect(readProfilesAnswer({ profiles: { Holmes: 'A detective.' } })).toBeNull();
  });
});

describe('profile checks', () => {
  const none = { later: [], visible: [] };

  it('fails a profile naming an entity first anchored after its unit', () => {
    const { text, merge } = cabman();
    expect(profileProblem('A cab driver. He is really Jefferson Hope.', laterNames(0, text, merge))).toEqual({
      reason: 'names-later-entity',
      detail: 'names Jefferson Hope, who has not been introduced yet',
    });
    expect(profileProblem('A cab driver whom Holmes watches.', laterNames(0, text, merge))).toBeNull();
  });

  it('fails a profile over a hundred words and one that says the narrator, but lets "or" through', () => {
    expect(profileProblem(Array.from({ length: 101 }, () => 'word').join(' '), none)?.reason).toBe('too-long');
    expect(profileProblem(Array.from({ length: 100 }, () => 'word').join(' '), none)).toBeNull();
    expect(profileProblem('The narrator’s brother.', none)?.reason).toBe('narrator');
    expect(profileProblem('He can neither read or write.', none)).toBeNull();
  });
});

describe('writeProfiles', () => {
  const { rows, text, merge, id } = cabman();
  const through = { chapter: 1, part: null };
  const later = laterNames(0, text, merge);

  it('keeps only changed profiles and gives a failing one a rewrite without the chapter', async () => {
    const current = rows(0, new Map([[id('Holmes'), 'A detective.']]));
    const ctx = fakeStepContext({}, (_, index) =>
      index === 0
        ? reply({ Holmes: 'A detective.', Jeff: 'A cab driver who is really Jefferson Hope.' })
        : reply({ jeff: 'A cab driver whom Holmes watches.' }),
    );
    const result = await writeProfiles(ctx, through, 'Jeff drove the cab. Holmes watched Jeff.', current, later);
    expect(result).toEqual({
      through,
      profiles: [{ entity: id('Jeff'), name: 'Jeff', text: 'A cab driver whom Holmes watches.' }],
      dropped: [],
      rewritten: 1,
    });
    expect(ctx.requests).toHaveLength(2);
    expect(ctx.requests[1]).toMatchObject({
      system: PROFILES_REWRITE_SYSTEM,
      user: '- Jeff: "A cab driver who is really Jefferson Hope." (names Jefferson Hope, who has not been introduced yet)',
      schema: PROFILES_SCHEMA,
    });
  });

  it("keeps a joined entry's profile for a character with none that the answer leaves out", async () => {
    const result = await writeProfiles(
      fakeStepContext({}, () => reply({})),
      { chapter: 3, part: null },
      'Jeff was Jefferson Hope.',
      rows(2, new Map([[id('Jeff'), 'A cab driver whom Holmes watches.']])),
      laterNames(2, text, merge),
    );
    expect(result.profiles).toEqual([{ entity: id('Jefferson Hope'), name: 'Jefferson Hope', text: 'A cab driver whom Holmes watches.' }]);
  });

  it('drops a profile that fails again, keeping the previous one', async () => {
    const answer = reply({ Jeff: 'A cab driver who is really Jefferson Hope.' });
    const result = await writeProfiles(
      fakeStepContext({}, () => answer),
      through,
      'Jeff drove the cab.',
      rows(0),
      later,
    );
    expect(result.profiles).toEqual([]);
    expect(result.dropped).toEqual([
      { entity: id('Jeff'), name: 'Jeff', text: 'A cab driver who is really Jefferson Hope.', reason: 'names-later-entity' },
    ]);
  });

  it('asks nothing for a unit with no characters', async () => {
    const ctx = fakeStepContext({}, () => reply({}));
    expect(await writeProfiles(ctx, through, '', [], later)).toEqual({ through, profiles: [], dropped: [], rewritten: 0 });
    expect(ctx.requests).toHaveLength(0);
  });
});

describe('profilesState', () => {
  it('replays the units in order', () => {
    const results: StoryProfilesResult[] = [
      { through: { chapter: 1, part: null }, profiles: [{ entity: 1, name: 'Ann', text: 'First.' }], dropped: [], rewritten: 0 },
      { through: { chapter: 2, part: null }, profiles: [{ entity: 1, name: 'Ann', text: 'Second.' }], dropped: [], rewritten: 0 },
    ];
    expect(profilesState(results)).toEqual(new Map([[1, 'Second.']]));
  });
});

describe('profilesAiStep', () => {
  it('chains the lines units in order on the fast slot after the review', () => {
    const step = profilesAiStep();
    expect(step).toMatchObject({ id: 'profiles', slot: 'fast', sequential: true, dependsOn: ['text', 'merge', 'review'] });
  });
});

describe('French canonical profile response keys', () => {
  const french = storyLexicon('fr');
  const through = { chapter: 1, part: null };
  const makeRow = (name: string, entity = 0) => ({ entity, name, aliases: [], current: 'Elle attend.', joined: [] });
  const replyWith = (...profiles: { name: string; profile: string }[]) => JSON.stringify({ profiles });
  const forms = ['NFC', 'NFD'] as const;

  it.each(forms.flatMap((stored) => forms.map((model) => [stored, model] as const)))(
    'accepts initial and rewritten profiles with %s rows and %s responses',
    async (stored, model) => {
      const row = makeRow('Élodie'.normalize(stored));
      const name = 'Élodie'.normalize(model);
      const profile = 'Elle veille au port.';
      const later = { lexicon: french, visible: [], later: [{ text: 'Épervier', pattern: /Épervier|E\u0301pervier/gu }] };
      const initial = fakeStepContext({}, () => replyWith({ name, profile }));
      expect((await writeProfiles(initial, through, '', [row], later)).profiles).toEqual([{ entity: 0, name: row.name, text: profile }]);
      const rewrite = fakeStepContext({}, (_, index) =>
        index === 0 ? replyWith({ name: row.name, profile: 'Elle est Épervier.' }) : replyWith({ name, profile }),
      );
      expect(await writeProfiles(rewrite, through, '', [row], later)).toEqual({
        through,
        profiles: [{ entity: 0, name: row.name, text: profile }],
        dropped: [],
        rewritten: 1,
      });
    },
  );

  it('accepts redundant identical answers, rejects conflicting keys and keeps accent distinctions', async () => {
    const rows = [makeRow('Élodie'), makeRow('Elodie', 1)];
    const later = { lexicon: french, visible: [], later: [] };
    const exact = { name: 'Élodie', profile: 'Elle veille au port.' };
    const equivalent = { name: 'E\u0301lodie', profile: exact.profile };
    const unaccented = { name: 'Elodie', profile: 'Elle reste en ville.' };
    const compatible = fakeStepContext({}, () => replyWith(exact, equivalent, unaccented));
    expect((await writeProfiles(compatible, through, '', rows, later)).profiles.map(({ entity }) => entity)).toEqual([0, 1]);
    const conflict = { ...equivalent, profile: 'Elle arrive demain.' };
    for (const answers of [
      [exact, conflict, exact, unaccented],
      [conflict, exact, unaccented],
    ]) {
      const ctx = fakeStepContext({}, () => replyWith(...answers));
      expect((await writeProfiles(ctx, through, '', rows, later)).profiles.map(({ entity }) => entity)).toEqual([1]);
    }
    const ambiguous = fakeStepContext({}, () => replyWith(exact));
    expect((await writeProfiles(ambiguous, through, '', [rows[0], makeRow(equivalent.name, 1)], later)).profiles).toEqual([]);
  });

  it('keeps prior profile state when the reply is missing, invalid, a placeholder or an ambiguous rewrite', async () => {
    const row = makeRow('E\u0301lodie');
    const name = 'Élodie';
    const later = { lexicon: french, visible: [], later: [{ text: 'Épervier', pattern: /Épervier/gu }] };
    for (const raw of [replyWith(), JSON.stringify({ profiles: [{ name, profile: 42 }] }), replyWith({ name, profile: 'Inconnue' })]) {
      const ctx = fakeStepContext({}, () => raw);
      expect(await writeProfiles(ctx, through, '', [row], later)).toEqual({ through, profiles: [], dropped: [], rewritten: 0 });
    }
    const invalid = 'Elle est Épervier.';
    for (const [raw, rejected] of [
      ['{}', invalid],
      [replyWith({ name, profile: 'Inconnue' }), 'Inconnue'],
      [replyWith({ name, profile: 'Elle arrive.' }, { name: row.name, profile: 'Elle repart.' }), invalid],
    ]) {
      const ctx = fakeStepContext({}, (_, index) => (index === 0 ? replyWith({ name, profile: invalid }) : raw));
      expect(await writeProfiles(ctx, through, '', [row], later)).toEqual({
        through,
        profiles: [],
        dropped: [{ entity: 0, name: row.name, text: rejected, reason: 'names-later-entity' }],
        rewritten: 1,
      });
    }
  });

  it.each(['en', 'es', 'hu'])('keeps the existing %s name key and ignores canonical-only matches', async (language) => {
    const row = makeRow('E\u0301lodie');
    const later = { lexicon: storyLexicon(language), visible: [], later: [] };
    const ctx = fakeStepContext({}, () => replyWith({ name: 'Élodie', profile: 'Elle veille au port.' }));
    expect((await writeProfiles(ctx, through, '', [row], later)).profiles).toEqual([]);
  });
});
