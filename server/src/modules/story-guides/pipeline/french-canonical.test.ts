import { assembleStoryGuide } from './assemble-step';
import { laterNames, lineProblem, writeLines } from './lines-step';
import { mergeNames } from './merge-step';
import { locateName, nameKey, ownWords } from './name-text';
import { checkNames, type RawNameEntry } from './names-step';
import { applyReview, reviewGroups } from './review-step';
import { fakeStepContext, syntheticText } from './step-context.testing';
import { storyLexicon } from './story-lexicon';
import { checkTies, findQuote, narratorFill, tiesCast, type FilledNarrator } from './ties-step';

const french = storyLexicon('fr');
const forms = ['NFC', 'NFD'] as const;
const pairs = forms.flatMap((source) => forms.map((model) => [source, model] as const));
const person = (name: string, what = '', aliases: string[] = []): RawNameEntry => ({ name, what, aliases, kind: 'character' });

function book(chapters: string[], replies: RawNameEntry[][], narrator: (string | null)[] = []) {
  const text = syntheticText(chapters.map((chapter) => [chapter]));
  for (const [index, passage] of text.passages.entries()) {
    passage.start = 0;
    passage.end = passage.text.length;
    const chapter = text.chapters[index];
    chapter.start = 0;
    chapter.end = passage.end;
    chapter.parts[0].end = passage.end;
    chapter.lines = [{ at: 0, text: passage.text }];
  }
  const names = new Map(
    text.passages.map((passage, index) => [
      passage.id,
      checkNames({ entries: replies[index], narrator: narrator[index] ?? null }, passage, { title: 'Fixture', authors: [] }, french),
    ]),
  );
  const merge = mergeNames(text.passages, names, french);
  const review = (groups: unknown[] = []) => applyReview(reviewGroups(groups, merge, text), merge, text, french);
  const raw = new Map(text.passages.map((passage) => [passage.s, passage.text]));
  const payload = (groups: unknown[] = [], ties: ReturnType<typeof checkTies>[] = []) =>
    assembleStoryGuide({
      textKey: text.key,
      pipeline: 'fixture',
      builtAt: '2026-01-01T00:00:00Z',
      language: 'fr',
      models: {},
      coverage: 1,
      sections: [],
      text,
      raw,
      merge,
      review: review(groups),
      ties,
      lines: [],
      profiles: [
        { through: { chapter: 1, part: null }, dropped: [], rewritten: 0, profiles: [{ entity: 0, text: 'Elle arrive.' }] },
        { through: { chapter: 2, part: null }, dropped: [], rewritten: 0, profiles: [{ entity: 0, text: 'Elle garde la clef.' }] },
      ],
      summaries: [],
    }).payload;
  return { text, names, merge, review, raw, payload };
}

function relationship(fixture: ReturnType<typeof book>, a: string, b: string, quote: string, type = 'sibling_of', fill?: FilledNarrator) {
  const passage = fixture.text.passages.at(-1)!;
  const cast = tiesCast(fixture.names.get(passage.id)!, passage.text, fill, french);
  return checkTies([{ a, b, quote, type }], passage, cast, fixture.merge.placement[passage.id]);
}

describe('French canonical observations', () => {
  it.each(pairs.flatMap(([source, nextSource]) => pairs.map(([model, nextModel]) => [source, nextSource, model, nextModel] as const)))(
    'keeps one equivalent observation and the original source anchor (%s %s / %s %s)',
    (source, nextSource, model, nextModel) => {
      const first = 'Élodie'.normalize(source);
      const next = 'Élodie'.normalize(nextSource);
      const name = 'Élodie'.normalize(model);
      const repeated = 'Élodie'.normalize(nextModel);
      const fixture = book(
        [`😀 ${first} salue ${next}. On l’appelle La Factrice.`, `${next} revient avec la clef. Elodie attend.`],
        [
          [person(name, 'Factrice', ['La Factrice']), person(repeated, 'Factrice', ['La Factrice'])],
          [person(repeated, 'Garde la clef'), person('Elodie', 'Attend')],
        ],
      );
      expect(fixture.names.get('c1p1')!.entries).toHaveLength(1);
      expect(fixture.merge.entities).toHaveLength(2);
      expect(fixture.merge.entities[0].what.map(({ text }) => text)).toEqual(['Factrice', 'Garde la clef']);
      expect(fixture.merge.placement.c1p1[nameKey(name)]).toBe(0);
      expect(fixture.merge.placement.c2p1[nameKey(repeated)]).toBe(0);
      const [entity] = fixture.payload().entities;
      expect(entity.name).toBe(name);
      expect(entity.names).toMatchObject([{ text: name, at: { s: 0, o: 3, q: first } }, { text: 'La Factrice' }]);
      expect(entity.names).toHaveLength(2);
      expect(entity.profiles.map(({ text }) => text)).toEqual(['Elle arrive.', 'Elle garde la clef.']);
      const differing = book([`${first} livre le courrier à ${next}.`], [[person(name, 'Factrice'), person(repeated, 'Voisine')]]);
      expect(differing.names.get('c1p1')!.entries.map(({ what }) => what)).toEqual(['Factrice', 'Voisine']);
    },
  );

  it('retains different descriptions, kinds and useful aliases even for identical display names', () => {
    const fixture = book(
      ['Élodie dite La Factrice parle à Élodie dite La Voisine.'],
      [
        [
          person('Élodie', 'Distribue le courrier', ['La Factrice']),
          person('Élodie', 'Distribue le courrier', ['La Voisine']),
          person('E\u0301lodie', 'Habite à côté'),
          { ...person('Élodie', 'Habite à côté'), kind: 'place' },
        ],
      ],
    );
    const entries = fixture.names.get('c1p1')!.entries;
    expect(entries.map(({ what, kind, aliases }) => [what, kind, aliases])).toEqual([
      ['Distribue le courrier', 'character', ['La Factrice']],
      ['Distribue le courrier', 'character', ['La Voisine']],
      ['Habite à côté', 'character', []],
      ['Habite à côté', 'place', []],
    ]);
    expect(fixture.merge.entities.map(({ names }) => names.map(({ text }) => text))).toEqual([
      ['Élodie', 'La Factrice'],
      ['Élodie', 'La Voisine'],
      ['E\u0301lodie'],
      ['Élodie'],
    ]);
  });

  it('retains separately identified characters sharing a visible first name', () => {
    const fixture = book(['Élodie Caron parle à Élodie Borel.'], [[person('Élodie Caron'), person('Élodie Borel')]]);
    expect(fixture.payload([{ ids: [0, 1] }]).entities.map(({ name }) => name)).toEqual(['Élodie Caron', 'Élodie Borel']);
  });
});

describe('French relationship evidence and ownership', () => {
  it.each(pairs.flatMap(([source, model]) => (["'", '’'] as const).map((apostrophe) => [source, model, apostrophe] as const)))(
    'adds unambiguous elided evidence and keeps exact spans (%s %s %s)',
    (source, model, apostrophe) => {
      for (const [first, kin, second, prefix] of [
        ['Zoé', 'la sœur', 'Élodie', 'd'],
        ['Joël', 'le frère', 'Anaïs', 'D'],
      ] as const) {
        const quote = `${first} est ${kin} ${prefix}${apostrophe}${second}`.normalize(source);
        const fixture = book([`😀 ${quote}.`], [[person(first.normalize(model)), person(second.normalize(model))]]);
        expect(relationship(fixture, first.normalize(source), second.normalize(source), quote).kept).toMatchObject([
          { aEntity: 0, bEntity: 1, evidence: 'quote', quote: { offset: 3, text: quote } },
        ]);
      }
    },
  );

  it.each([
    ['D’Artagnan', 'Artagnan'],
    ["Jean d'Ormesson", 'Ormesson'],
    ["O'Connor", 'Connor'],
  ])('gives precedence to %s over another character named %s', (name, distractor) => {
    const quote = `Joël est le frère de ${name}`;
    const source = `${distractor} et Zoé attendent.\n\n${'Une longue pause. '.repeat(130)}\n\n${quote}.`;
    const fixture = book([source], [[person('Joël'), person(name), person(distractor), person('Zoé')]]);
    expect(relationship(fixture, 'Joël', name, quote).kept).toMatchObject([{ bEntity: 1, evidence: 'quote' }]);
    for (const other of [distractor, 'Zoé']) {
      const result = relationship(fixture, 'Joël', other, quote);
      expect(result.kept).toEqual([]);
      expect(result.dropped[0].reason).toBe('a side is not named near the quote');
    }
  });

  it('does not use an elided suffix claimed by two cast entities', () => {
    const quote = 'Joël est le frère d’Évrard';
    const source = `Léon Évrard et Paul Évrard attendent.\n\n${'Une longue pause. '.repeat(130)}\n\n${quote}.`;
    const fixture = book([source], [[person('Joël'), person('Léon Évrard'), person('Paul Évrard')]]);
    for (const name of ['Léon Évrard', 'Paul Évrard']) {
      expect(relationship(fixture, 'Joël', name, quote).dropped[0].reason).toBe('a side is not named near the quote');
    }
  });

  it('does not give unrelated nearby names direct quotation evidence', () => {
    const quote = 'Joël est le frère de D’Artagnan';
    const fixture = book(
      [`Artagnan et Zoé attendent.\n\nIl sourit.\n\n${quote}.`],
      [[person('Joël'), person('D’Artagnan'), person('Artagnan'), person('Zoé')]],
    );
    expect(relationship(fixture, 'Joël', 'D’Artagnan', quote).kept).toMatchObject([{ bEntity: 1, evidence: 'quote' }]);
    for (const name of ['Artagnan', 'Zoé']) {
      expect(relationship(fixture, 'Joël', name, quote).kept.some(({ evidence }) => evidence === 'quote')).toBe(false);
    }
  });

  it.each(pairs)('masks family titles without touching the actual quote (%s %s)', (source, model) => {
    for (const explicit of [false, true]) {
      const quote = `Joël sourit à Tante Irène${explicit ? ', sa tante' : ''}`.normalize(source);
      const aunt = 'Tante Irène'.normalize(model);
      const fixture = book([`😀 ${quote}.`], [[person('Joël'.normalize(model)), person(aunt)]]);
      const ties = relationship(fixture, aunt, 'Joël', quote, 'aunt_or_uncle_of');
      if (explicit) expect(ties.kept).toMatchObject([{ aEntity: 1, bEntity: 0, quote: { offset: 3, text: quote } }]);
      else expect(ties.dropped[0].reason).toBe('family only by a title');
    }
  });

  it.each(pairs)('resolves filled narrator and ordinary endpoints to their own placements (%s %s)', (source, model) => {
    const quote = 'Zoé est ma sœur'.normalize(source);
    const narrator = 'Élodie'.normalize(model);
    const fixture = book(
      ['Élodie arrive. Je suis ici. Je suis prête et je reste.'.normalize(source), `Je vous dis ce que je sais et je reste : ${quote}.`],
      [[person(narrator)], [person('Zoé'.normalize(model))]],
      [narrator],
    );
    const fill = narratorFill(fixture.text.passages, fixture.names, fixture.merge, fixture.review(), french).get('c2p1');
    expect(fill).toMatchObject({ name: narrator, entity: 0 });
    expect(relationship(fixture, 'Élodie'.normalize(source), 'Zoé'.normalize(source), quote, 'sibling_of', fill).kept).toMatchObject([
      { a: narrator, aEntity: 0, bEntity: 1, quote: { text: quote } },
    ]);
    const conflict = { name: 'Zoé'.normalize(model), names: ['Zoé'.normalize(model)], entity: 7 };
    const competing = book([`${quote}. Joël ouvre la porte.`], [[person('Zoé'.normalize(model)), person('Joël')]]);
    expect(relationship(competing, 'Zoé'.normalize(source), 'Joël', quote, 'sibling_of', conflict).dropped[0].reason).toBe('name not in the cast');
  });

  it('rejects crossed and exact forms of a shared alias but accepts equivalent aliases of one placed entity', () => {
    const quote = 'Élodie est la sœur de Zoé';
    const fixture = book([`${quote}. Jeanne attend. Anaïs arrive.`], [[person('Jeanne'), person('Anaïs'), person('Zoé')]]);
    const passage = fixture.text.passages[0];
    const names = fixture.names.get(passage.id)!;
    names.entries[0].aliases = ['Élodie', 'E\u0301lodie'];
    for (const form of forms) {
      expect(relationship(fixture, 'Élodie'.normalize(form), 'Zoé', quote).kept).toMatchObject([{ aEntity: 0, bEntity: 2 }]);
    }
    names.entries[1].aliases = ['E\u0301lodie'];
    for (const form of forms) {
      expect(relationship(fixture, 'Élodie'.normalize(form), 'Zoé', quote).dropped[0].reason).toBe('name not in the cast');
    }
  });
});

describe('French title filtering and bounded literal patterns', () => {
  it.each(pairs)('filters Maître before resolving a titled alias in Names, Merge and Review (%s %s)', (titleForm, surnameForm) => {
    const title = `${'Maître'.normalize(titleForm)} ${'Évrard'.normalize(surnameForm)}`;
    const leon = 'Léon Évrard';
    expect(ownWords(title, french)).toEqual(['évrard']);
    const aliased = book([`${title} arrive.`, `${leon} signe : ${title}.`], [[person(title)], [person(leon, '', [title])]]);
    expect(aliased.names.get('c2p1')!.entries[0].aliases).toEqual([title]);
    expect(aliased.merge.entities).toHaveLength(1);
    const separate = book([`${title} arrive.`, `${leon} signe.`, 'Paul Évrard parle.'], [[person(title)], [person(leon)], [person('Paul Évrard')]]);
    expect(separate.review([{ ids: [0, 1] }]).cast.map(({ members }) => members)).toContainEqual([0, 1]);
    expect(separate.review([{ ids: [1, 2] }]).cast).toHaveLength(3);
  });

  it.each(['Élodie', 'E\u0301lodie', '김', 'Lư\u0303', 'É\u0327', 'E\u0301lodie d’Ormé'])(
    'recognizes the exact literal %s after an astral character',
    (name) => {
      const text = `😀 ${name} arrive.`;
      expect(locateName(text, name, null, true)).toEqual({ offset: 3, text: name });
      expect(locateName(`😀 x${name}x arrive.`, name, null, true)).toBeNull();
      expect(book([text], [[person(name)]]).names.get('c1p1')!.entries[0].at[name].text).toBe(name);
    },
  );
});

describe('French Review canonically equivalent revelations', () => {
  it.each(pairs)('recovers the explicit chapter-3 Épervier reveal with its original anchor (%s %s)', (source, model) => {
    const quote = 'Élodie est surnommée Épervier'.normalize(source);
    const fixture = book(
      ['Élodie arrive.', 'Épervier attend.', `😀 ${quote}.`, 'Épervier repart.'],
      [[person('Élodie'.normalize(model))], [person('Épervier'.normalize(model))], [], [person('Épervier'.normalize(model))]],
    );
    const group = [{ ids: [0, 1], from: 3 }];
    const review = fixture.review(group);
    expect(review.joins).toMatchObject([{ chapter: 3, at: { passage: 'c3p1', offset: 3, text: quote } }]);
    const anchor = fixture.payload(group).entities[0].joins[0].at;
    expect(anchor).toMatchObject({ s: 2, o: 3, q: quote });
    expect([1, 2, 3].map((section) => anchor.s <= section)).toEqual([false, true, true]);
  });

  it.each(pairs)('recognizes an implicit alias cue at the first chapter that names it (%s %s)', (source, model) => {
    const quote = 'Épervier est le surnom, alias Élodie'.normalize(source);
    const fixture = book(['Élodie arrive.', `😀 ${quote}.`], [[person('Élodie'.normalize(model))], [person('Épervier'.normalize(model))]]);
    expect(fixture.review([{ ids: [0, 1] }]).joins).toMatchObject([{ chapter: 2, at: { passage: 'c2p1', offset: 3 } }]);
  });

  it('does not count the same occurrence twice for an ambiguous alias', () => {
    const fixture = book(
      ['Élodie Caron arrive.', 'Élodie descend.', '😀 E\u0301lodie Caron attend.'],
      [[person('Élodie Caron')], [person('Élodie')], []],
    );
    expect(fixture.review([{ ids: [0, 1], from: 3 }]).joins).toEqual([]);
  });

  it('rejects an implicit join without a cue and a timed join without whole-name corroboration', () => {
    const fixture = book(
      ['Élodie arrive.', 'Épervier attend.', '😀 Élodie croise Éperviers.'],
      [[person('E\u0301lodie')], [person('E\u0301pervier')], []],
    );
    expect(fixture.review([{ ids: [0, 1] }]).joins).toEqual([]);
    expect(fixture.review([{ ids: [0, 1], from: 3 }]).joins).toEqual([]);
  });
});

describe('French family direction', () => {
  it.each(pairs)('corrects one-sided elder titles and swaps both owners (%s stored, %s response)', (stored, response) => {
    for (const [title, type, raw] of [
      ['Grand-mère Irène', 'grandparent_of', 'Joël est le petit-fils de Grand-mère Irène'],
      ['Grand-père Rémi', 'grandparent_of', 'Joël est le petit-fils de Grand-père Rémi'],
      ['Tante Irène', 'aunt_or_uncle_of', 'Joël rend visite à Tante Irène, sa tante'],
      ['Oncle Rémi', 'aunt_or_uncle_of', 'Joël rend visite à Oncle Rémi, son oncle'],
    ]) {
      const quote = raw.normalize(stored);
      const elder = title.normalize(stored);
      const child = 'Joël'.normalize(stored);
      const fixture = book([`😀 ${quote}.`], [[person(child), person(elder)]]);
      const outcomes = [
        relationship(fixture, child.normalize(response), elder.normalize(response), quote, type),
        relationship(fixture, elder.normalize(response), child.normalize(response), quote, type),
      ];
      for (const result of outcomes) {
        expect(result.dropped).toEqual([]);
        expect(result.kept).toMatchObject([
          { a: elder, b: child, aEntity: 1, bEntity: 0, type, evidence: 'quote', quote: { passage: 'c1p1', text: quote, offset: 3 } },
        ]);
      }
    }
  });

  it.each([
    ['Rémi', 'Irène', 'Irène est la grand-mère de Rémi'],
    ['Grand-père Rémi', 'Grand-mère Irène', 'Grand-mère Irène est la grand-mère de Grand-père Rémi'],
  ])('leaves the proposed order when there is no unique elder title (%s, %s)', (first, second, quote) => {
    const fixture = book([quote], [[person(first.normalize('NFD')), person(second.normalize('NFD'))]]);
    expect(relationship(fixture, first, second, quote, 'grandparent_of').kept).toMatchObject([
      { a: first.normalize('NFD'), b: second.normalize('NFD'), aEntity: 0, bEntity: 1, quote: { text: quote, offset: 0 } },
    ]);
  });
});

describe('French filled narrator through a dated Review join', () => {
  const cue = 'Élodie est surnommée Épervier';
  const quote = 'Je suis la sœur de Zoé';
  const firstPerson = `Épervier attend. Je regarde et je reste. ${quote}.`;
  const chapters = ['Élodie arrive. Je suis ici. Je sais où je vais.', firstPerson, cue, firstPerson, 'Élodie reste.', 'Élodie revient.'];
  const replies = () => [
    [person('Élodie')],
    [person('Épervier'), person('Zoé')],
    [],
    [person('Épervier'), person('Zoé')],
    [person('Élodie')],
    [person('Élodie')],
  ];

  it('uses the placed narrator member before and after the reveal and suppresses self ties', () => {
    const fixture = book(chapters, replies(), ['Élodie']);
    const groups = [{ ids: [0, 1], from: 3 }];
    const review = fixture.review(groups);
    expect(review.cast.map(({ id, members }) => [id, members])).toEqual([
      [0, [0, 1]],
      [2, [2]],
    ]);
    expect(review.joins).toMatchObject([{ member: 1, into: 0, chapter: 3, at: { passage: 'c3p1', text: cue } }]);
    const filled = narratorFill(fixture.text.passages, fixture.names, fixture.merge, review, french);
    const results = [1, 3].map((index) => {
      const passage = fixture.text.passages[index];
      const fill = filled.get(passage.id);
      expect(fill).toMatchObject({ name: 'Élodie', entity: 0 });
      const cast = tiesCast(fixture.names.get(passage.id)!, passage.text, fill, french);
      const results = checkTies(
        [
          { a: 'Épervier', b: 'Zoé', type: 'sibling_of', quote },
          { a: 'Élodie', b: 'Épervier', type: 'friend_of', quote },
        ],
        passage,
        cast,
        fixture.merge.placement[passage.id],
      );
      expect(results.kept).toMatchObject([
        { a: 'Épervier', b: 'Zoé', aEntity: 1, bEntity: 2, evidence: 'quote', quote: { text: quote, offset: firstPerson.indexOf(quote) } },
      ]);
      expect(results.dropped).toMatchObject([{ reason: 'points at itself' }]);
      const canonical = checkTies([{ a: 'Élodie', b: 'Zoé', type: 'sibling_of', quote }], passage, cast, fixture.merge.placement[passage.id]);
      expect(canonical.kept).toEqual(results.kept);
      return results;
    });
    const payload = fixture.payload(groups, results);
    const narrator = payload.entities.find(({ name }) => name === 'Élodie')!;
    const alias = narrator.joins[0];
    const zoe = payload.entities.find(({ name }) => name === 'Zoé')!;
    expect(alias.at).toMatchObject({ s: 2, o: 0, q: cue });
    expect(payload.ties.map(({ a, b, at }) => [new Set([a, b]), at])).toEqual([
      [new Set([alias.key, zoe.key]), { s: 1, o: firstPerson.indexOf(quote), q: quote }],
      [new Set([narrator.key, zoe.key]), { s: 3, o: firstPerson.indexOf(quote), q: quote }],
    ]);
  });

  it('does not fill an unnamed passage with two distinct book-wide narrator candidates', () => {
    const fixture = book(
      [...chapters, 'Zoé entre. Je crois que je sais où je vais.'],
      [...replies(), [person('Zoé')]],
      ['Élodie', null, null, null, null, null, 'Zoé'],
    );
    const reviewed = fixture.review([{ ids: [0, 1], from: 3 }]);
    expect(fixture.names.get('c7p1')!.narrator).toBe('Zoé');
    const fill = narratorFill(fixture.text.passages, fixture.names, fixture.merge, reviewed, french);
    expect(fill.has('c2p1')).toBe(false);
    expect(fill.has('c4p1')).toBe(false);
  });
});

describe('French canonical quotations', () => {
  it.each(pairs)('grounds the earliest raw repeated quotation (%s source, %s response)', (source, response) => {
    const raw = 'ZOÉ est,\n la sœur d’Élodie'.normalize(source);
    const quote = "«Zoé est la sœur d'Élodie.»".normalize(response);
    const text = `😀 ${raw}. ${raw}.`;
    expect(findQuote(quote, text, french)).toEqual([3, 3 + raw.length]);
    const fixture = book([text], [[person('ZOÉ'), person('Élodie')]]);
    expect(relationship(fixture, 'ZOÉ', 'Élodie', quote).kept).toMatchObject([
      { aEntity: 0, bEntity: 1, evidence: 'quote', quote: { passage: 'c1p1', offset: 3, text: raw } },
    ]);
  });

  it('matches mixed forms and preserves punctuation and combining marks in the source', () => {
    const printed = "Zoe\u0301 salue,\t Élodie d'Ormé";
    expect(findQuote('Zoé salue E\u0301lodie d’Orme\u0301', `😀 ${printed} !`, french)).toEqual([3, 3 + printed.length]);
    const wordBoundary = 'Zoe\u0301x salue. Zoé salue\u0301. Zoé salue.';
    const start = wordBoundary.lastIndexOf('Zoé salue');
    expect(findQuote('Zoé salue', wordBoundary, french)).toEqual([start, start + 'Zoé salue'.length]);
  });

  it.each([
    ['Zoe est la sœur', 'Zoé est la sœur'],
    ['Zoé salue', 'Enzoé salue'],
    ['Zoé salue', 'Zoé salues'],
    ['Zoé salue', 'Zoé,\u0301 salue'],
    ['Zoé salue', '\u0301Zoé salue'],
    ['Zoé', 'Zoé attend.'],
    ['Zoé rit', 'Zoé salue.'],
  ])('does not accept %s as a quotation from %s', (quote, text) => {
    expect(findQuote(quote, text, french)).toBeNull();
  });
});

describe('French filled narrator with multiple placed Review members', () => {
  it.each(pairs)('keeps printed member IDs and dated assembly (%s source, %s response)', (source, response) => {
    const elodie = 'Élodie'.normalize(source);
    const alias = 'Épervier'.normalize(source);
    const zoe = 'Zoé'.normalize(source);
    const cue = `${elodie} est surnommée ${alias}`.normalize(source);
    const quote = `${alias} est la sœur de ${zoe}`.normalize(source);
    const second = `${elodie} salue ${zoe}`;
    const passageText = `😀 ${second}. Je sais que je reste et je regarde. ${quote}.`;
    const fixture = book(
      [`${elodie} arrive. Je sais où je vais et je reste.`, passageText, `${cue}. ${passageText}`, passageText, `${elodie} attend.`],
      [[person(elodie)], ...Array.from({ length: 3 }, () => [person(elodie), person(alias), person(zoe)]), [person(elodie)]],
      [elodie],
    );
    const groups = [{ ids: [0, 1], from: 3 }];
    const review = fixture.review(groups);
    expect(review.joins).toMatchObject([{ member: 1, into: 0, chapter: 3 }]);
    const filled = narratorFill(fixture.text.passages, fixture.names, fixture.merge, review, french);
    const results = fixture.text.passages.slice(1, 4).map((passage) => {
      const cast = tiesCast(fixture.names.get(passage.id)!, passage.text, filled.get(passage.id), french);
      const result = checkTies(
        [
          { a: alias.normalize(response), b: zoe.normalize(response), type: 'sibling_of', quote: quote.normalize(response) },
          { a: elodie.normalize(response), b: zoe.normalize(response), type: 'friend_of', quote: second.normalize(response) },
          { a: elodie.normalize(response), b: alias.normalize(response), type: 'friend_of', quote },
        ],
        passage,
        cast,
        fixture.merge.placement[passage.id],
      );
      expect(result.kept).toMatchObject([
        { a: alias, aEntity: 1, bEntity: 2, evidence: 'quote', quote: { text: quote, offset: passage.text.indexOf(quote) } },
        { a: elodie, aEntity: 0, bEntity: 2, evidence: 'quote', quote: { text: second, offset: passage.text.indexOf(second) } },
      ]);
      expect(result.dropped).toMatchObject([{ reason: 'points at itself' }]);
      return result;
    });
    const payload = fixture.payload(groups, results);
    const narrator = payload.entities.find(({ name }) => name === elodie)!;
    const zoeEntity = payload.entities.find(({ name }) => name === zoe)!;
    expect(narrator.joins[0].at).toMatchObject({ s: 2, o: 0, q: cue });
    expect(payload.ties.filter(({ type }) => type === 'sibling_of').flatMap(({ a, b, quotes }) => quotes.map((at) => [new Set([a, b]), at]))).toEqual(
      results.map(({ kept }, index) => [
        new Set([index === 0 ? narrator.joins[0].key : narrator.key, zoeEntity.key]),
        { s: index + 1, o: kept[0].quote.offset, q: quote },
      ]),
    );
  });

  it('keeps an unrelated third owner independent and rejects a conflicting fill claim', () => {
    const quote = 'Irène est la sœur de Zoé';
    const fixture = book([`Élodie attend. Je sais que je reste et je regarde. ${quote}.`], [[person('Élodie'), person('Irène'), person('Zoé')]]);
    const fill = { name: 'Élodie', names: ['Épervier'], entity: 0, members: [0, 3] };
    expect(relationship(fixture, 'Irène', 'Zoé', quote, 'sibling_of', fill).kept).toMatchObject([{ aEntity: 1, bEntity: 2 }]);
    const conflict = { ...fill, names: [...fill.names, 'Ire\u0300ne'] };
    expect(relationship(fixture, 'Irène', 'Zoé', quote, 'sibling_of', conflict).dropped).toMatchObject([{ reason: 'name not in the cast' }]);
  });
});

describe('French article elision in Ties evidence', () => {
  it.each(pairs)('grounds object, character and group ties (%s source, %s response)', (source, response) => {
    const cases = [
      { raw: 'Joël possède l’Éclair', name: 'Éclair', type: 'owns', kind: 'object' },
      { raw: "Joël rencontre l'Épervier, son ami", name: 'Épervier', type: 'friend_of', kind: 'character' },
      { raw: "Joël rejoint L'Alliance", name: 'Alliance', type: 'member_of', kind: 'group' },
    ] as const;
    for (const { raw, name, type, kind } of cases) {
      const quote = raw.normalize(source);
      const fixture = book([`😀 ${quote}.`], [[person('Joël'), { ...person(name), kind }]]);
      const result = relationship(fixture, 'Joël'.normalize(response), name.normalize(response), raw.normalize(response), type);
      expect(result.kept).toMatchObject([{ aEntity: 0, bEntity: 1, type, evidence: 'quote', quote: { text: quote, offset: 3 } }]);
      expect(fixture.payload([], [result]).ties).toMatchObject([{ type, at: { s: 0, o: 3, q: quote } }]);
    }
  });

  it.each([
    ["L'Étranger", 'Étranger'],
    ['L’Oracle', 'Oracle'],
    ['L’Éclair', 'Éclair'],
  ])('prefers the complete token %s and does not infer a second owner %s', (name, suffix) => {
    const quote = `Joël salue ${name}`;
    const fixture = book([`${name} attend.`, `${suffix} arrive.`, quote], [[person(name)], [person(suffix)], [person('Joël'), person(name)]]);
    const passage = fixture.text.passages.at(-1)!;
    const names = fixture.names.get(passage.id)!;
    names.entries.push({ ...names.entries[0], name: suffix });
    const placement = { ...fixture.merge.placement[passage.id], [nameKey(suffix)]: 1 };
    const cast = tiesCast(names, passage.text, undefined, french);
    const result = checkTies(
      [name, suffix].map((b) => ({ a: 'Joël', b, type: 'friend_of', quote })),
      passage,
      cast,
      placement,
    );
    expect(result.kept).toMatchObject([{ b: name, evidence: 'quote' }]);
    expect(result.dropped).toMatchObject([{ b: suffix, reason: 'a side is not named near the quote' }]);
  });

  it('does not infer an article suffix claimed by multiple cast members', () => {
    const quote = 'Joël parle de l’Évrard';
    const source = `Léon Évrard et Paul Évrard attendent.\n\n${'Une longue pause. '.repeat(130)}\n\n${quote}.`;
    const fixture = book([source], [[person('Joël'), person('Léon Évrard'), person('Paul Évrard')]]);
    for (const name of ['Léon Évrard', 'Paul Évrard']) {
      expect(relationship(fixture, 'Joël', name, quote, 'friend_of').dropped).toMatchObject([{ reason: 'a side is not named near the quote' }]);
    }
  });
});

describe('French identity and relationship validation', () => {
  it('preserves two canonically equivalent co-present namesakes from Names to Merge', () => {
    const fixture = book(
      ['Élodie, la factrice, parle à E\u0301lodie, la voisine.'],
      [[person('Élodie', 'La factrice'), person('E\u0301lodie', 'La voisine')]],
    );
    expect(fixture.names.get('c1p1')!.entries).toHaveLength(2);
    expect(fixture.merge.entities.map(({ what }) => what.map(({ text }) => text))).toEqual([['La factrice'], ['La voisine']]);
  });

  it('anchors both namesakes and carries a qualified appearance to its own entry', () => {
    const text = 'Élodie dite La Factrice parle à E\u0301lodie dite La Voisine.';
    const fixture = book(
      [text, 'Élodie attend.', 'Élodie, dite La Voisine, arrive.'],
      [
        [person('Élodie', 'Livre le courrier', ['La Factrice']), person('E\u0301lodie', 'Habite à côté', ['La Voisine'])],
        [person('Élodie', 'Attend')],
        [person('Élodie', 'Arrive', ['La Voisine'])],
      ],
    );
    expect(fixture.merge.entities.map(({ what }) => what.map(({ text: note }) => note))).toEqual([
      ['Livre le courrier'],
      ['Habite à côté', 'Arrive'],
    ]);
    expect(fixture.merge.placement.c1p1).toEqual({ 'la factrice': 0, 'la voisine': 1 });
    const payload = fixture.payload([{ ids: [0, 1] }]);
    expect(payload.entities.map(({ names }) => names[0].at)).toMatchObject([
      { s: 0, o: 0, q: 'Élodie' },
      { s: 0, o: text.indexOf('E\u0301lodie'), q: 'E\u0301lodie' },
    ]);
  });

  it.each(['Élodie a appelé Zoé.', '« Élodie », dit Zoé.', 'Élodie est appelée par Zoé.'])(
    'rejects %s as grounds for an identity join',
    (passage) => {
      const fixture = book(['Élodie arrive.', passage], [[person('Élodie')], [person('Zoé')]]);
      expect(fixture.payload([{ ids: [0, 1] }]).entities.map(({ name }) => name)).toEqual(['Élodie', 'Zoé']);
    },
  );

  it('dates a proposed alias join at the explicit wording instead of an earlier co-mention', () => {
    const cue = 'Élodie, appelée Zoé';
    const fixture = book(['Élodie arrive.', 'Élodie a appelé Zoé.', `${cue}, entre dans la pièce.`], [[person('Élodie')], [person('Zoé')], []]);
    expect(fixture.review([{ ids: [0, 1] }]).joins).toMatchObject([{ chapter: 3, at: { passage: 'c3p1', text: cue } }]);
    expect(fixture.review([{ ids: [0, 1], from: 3 }]).joins).toMatchObject([{ chapter: 3, at: { passage: 'c3p1', text: cue } }]);
    const onlyActive = book(['Élodie arrive.', 'Zoé part.', 'Élodie a appelé Zoé.'], [[person('Élodie')], [person('Zoé')], []]);
    expect(onlyActive.review([{ ids: [0, 1], from: 3 }]).joins).toEqual([]);
  });

  it('blocks the ambiguous surname regardless of the exact normalization form', () => {
    const doReview = (leon: string) => {
      const fixture = book(
        ['Évrard arrive.', `${leon} attend.`, 'Paul Évrard parle.'],
        [[person('Évrard')], [person(leon)], [person('Paul Évrard')]],
      );
      return fixture.review([{ ids: [0, 1] }]);
    };
    expect(doReview('Léon Évrard').blocked).toContainEqual({ id: 0, reason: 'shared-surname' });
    expect(doReview('Léon Évrard'.normalize('NFD')).blocked).toContainEqual({ id: 0, reason: 'shared-surname' });
  });

  it('grounds an ordinary shared surname in the character the quote actually names', () => {
    const quote = 'Joël est le frère de Paul Évrard';
    const source = `Léon Évrard attend.\n\n${'Une longue pause. '.repeat(130)}\n\n${quote}.`;
    const fixture = book([source], [[person('Joël'), person('Léon Évrard'), person('Paul Évrard')]]);
    expect(relationship(fixture, 'Joël', 'Paul Évrard', quote).kept).toMatchObject([{ bEntity: 2, evidence: 'quote' }]);
    expect(relationship(fixture, 'Joël', 'Léon Évrard', quote).dropped).toMatchObject([{ reason: 'a side is not named near the quote' }]);
  });

  it('keeps raw offsets for partially composed and Hangul-equivalent spellings', () => {
    for (const [literal, alternate] of [
      ['Lữ', 'Lư\u0303'],
      ['김', '김'.normalize('NFD')],
    ]) {
      for (const [written, source] of [
        [literal, alternate],
        [alternate, literal],
      ]) {
        expect.soft(locateName(`😀 ${source} arrive.`, written, null, true)).toEqual({ offset: 3, text: source });
        expect.soft(findQuote(`${written} arrive`, `😀 ${source} arrive.`, french)).toEqual([3, 3 + `${source} arrive`.length]);
      }
    }
  });

  it('blocks a later name spelled in a partially composed form', () => {
    const fixture = book(['Zoé arrive.', 'Lữ entre.'], [[person('Zoé')], [person('Lữ')]]);
    const names = laterNames(0, fixture.text, fixture.merge, french);
    expect(lineProblem('Amie de Lư\u0303.', names)).toMatchObject({ reason: 'names-later-entity' });
  });

  it('does not overwrite and publish a conflicting model line for equivalent reply keys', async () => {
    const through = { chapter: 1, part: null };
    const rows = [{ entity: 0, name: 'Élodie', current: 'La factrice du village.', notes: ['Elle distribue le courrier.'] }];
    const model = { lines: { Élodie: 'La factrice du village.', 'E\u0301lodie': 'La voisine de Zoé.' } };
    const actual = await writeLines(
      fakeStepContext({}, () => JSON.stringify(model)),
      through,
      rows,
      { later: [], visible: [], lexicon: french },
    );
    expect(actual.lines).toEqual([]);
  });

  it.each(['J’aime Zoé depuis des années', 'Zoé est ma sœur'])(
    'uses elided or ordinary first person to ground a filled narrator tie (%s)',
    (quote) => {
      const source = `Je reste ici. Je sais où je vais.\n\n${'Une longue pause. '.repeat(130)}\n\n${quote}.`;
      const fixture = book(['Élodie arrive. Je sais où je vais et je reste.', source], [[person('Élodie')], [person('Zoé')]], ['Élodie']);
      const fill = narratorFill(fixture.text.passages, fixture.names, fixture.merge, fixture.review(), french).get('c2p1');
      expect(fill).toMatchObject({ entity: 0, name: 'Élodie' });
      expect(relationship(fixture, 'Élodie', 'Zoé', quote, quote.startsWith('Zoé') ? 'sibling_of' : 'loves', fill).kept).toMatchObject([
        { aEntity: 0, bEntity: 1, evidence: 'quote' },
      ]);
    },
  );

  it('does not attribute first person in dialogue to a filled narrator', () => {
    const quote = 'J’aime Zoé depuis des années';
    const source = `Je reste ici. Je sais où je vais.\n\n${'Une longue pause. '.repeat(130)}\n\n« ${quote} », dit Irène.`;
    const fixture = book(
      ['Élodie arrive. Je sais où je vais et je reste.', source],
      [[person('Élodie')], [person('Zoé'), person('Irène')]],
      ['Élodie'],
    );
    const fill = narratorFill(fixture.text.passages, fixture.names, fixture.merge, fixture.review(), french).get('c2p1');
    expect(fill?.name).toBe('Élodie');
    expect(relationship(fixture, 'Élodie', 'Zoé', quote, 'loves', fill).dropped).toMatchObject([{ reason: 'a side is not named near the quote' }]);
  });

  it('uses first person for each placed member of the same reviewed narrator', () => {
    const quote = 'Zoé est ma sœur';
    const source = `Élodie et Épervier arrivent. Je reste ici. Je sais où je vais.\n\n${'Une longue pause. '.repeat(130)}\n\n${quote}.`;
    const fixture = book(
      ['Élodie arrive. Je sais où je vais et je reste.', 'Épervier attend.', 'Élodie est surnommée Épervier.', source, 'Élodie repart.'],
      [[person('Élodie')], [person('Épervier')], [], [person('Élodie'), person('Épervier'), person('Zoé')], [person('Élodie')]],
      ['Élodie'],
    );
    const groups = [{ ids: [0, 1], from: 3 }];
    const review = fixture.review(groups);
    const fill = narratorFill(fixture.text.passages, fixture.names, fixture.merge, review, french).get('c4p1');
    expect(fill).toMatchObject({ entity: 0, name: 'Élodie', members: [0, 1] });
    const passage = fixture.text.passages[3];
    const cast = tiesCast(fixture.names.get(passage.id)!, passage.text, fill, french);
    const ties = checkTies([{ a: 'Épervier', b: 'Zoé', type: 'sibling_of', quote }], passage, cast, fixture.merge.placement[passage.id]);
    expect(ties.kept).toMatchObject([{ aEntity: 1, bEntity: 2, evidence: 'quote' }]);
  });
  it('rejects a post-reveal tie from a filled canonical narrator to one of its local aliases', () => {
    const quote = 'Épervier est ma sœur';
    const passageText = `Épervier et Corbeau attendent. Je crois que je sais où je vais. ${quote}.`;
    const fixture = book(
      [
        'Élodie arrive. Je sais où je vais et je reste.',
        'Épervier attend. Corbeau parle.',
        'Élodie est surnommée Épervier, alias Corbeau.',
        passageText,
        'Élodie repart.',
        'Élodie attend.',
      ],
      [
        [person('Élodie')],
        [person('Épervier'), person('Corbeau')],
        [],
        [person('Épervier'), person('Corbeau')],
        [person('Élodie')],
        [person('Élodie')],
      ],
      ['Élodie'],
    );
    const review = fixture.review([{ ids: [0, 1, 2], from: 3 }]);
    const fill = narratorFill(fixture.text.passages, fixture.names, fixture.merge, review, french).get('c4p1');
    expect(fill).toMatchObject({ entity: 0, name: 'Élodie', members: [0, 1, 2] });
    const passage = fixture.text.passages[3];
    const cast = tiesCast(fixture.names.get(passage.id)!, passage.text, fill, french);
    const ties = checkTies([{ a: 'Élodie', b: 'Épervier', type: 'sibling_of', quote }], passage, cast, fixture.merge.placement[passage.id]);
    expect(ties.dropped).toMatchObject([{ reason: 'points at itself' }]);
  });
});
