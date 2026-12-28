import { cleanRuleNames, NameRuleSet, type StoredNameRule } from './name-rule-set';

function rule(kind: StoredNameRule['kind'], fromKey: string, ...toNames: string[]): StoredNameRule {
  return { kind, fromKey, toNames };
}

function makeSet(rules: StoredNameRule[] = [], blocked: string[] = []) {
  return new NameRuleSet(rules, new Set(blocked));
}

describe('NameRuleSet', () => {
  it('hands back what arrived untouched when nothing is remembered or blocked', () => {
    const names = { authors: ['Ann', 'ann'], genres: ['Poetry'] };

    expect(makeSet().isEmpty).toBe(true);
    expect(makeSet().apply(names)).toBe(names);
  });

  it('rewrites a remembered name whatever its capitals and spaces, for its own kind only', () => {
    const set = makeSet([rule('author', 'steve king', 'Stephen King')]);

    expect(set.apply({ authors: ['  STEVE   King ', 'Peter Straub'], narrators: ['Steve King'] })).toEqual({
      authors: ['Stephen King', 'Peter Straub'],
      narrators: ['Steve King'],
    });
  });

  it('turns a split name into its names', () => {
    const set = makeSet([rule('tag', 'magic; dragons', 'Magic', 'Dragons')]);

    expect(set.apply({ tags: ['Magic; Dragons', 'Quest'] })).toEqual({ tags: ['Magic', 'Dragons', 'Quest'] });
  });

  it('drops repeats only once something was rewritten', () => {
    const set = makeSet([rule('author', 'a. leckie', 'Ann Leckie')]);

    expect(set.people('author', ['Iain Banks', 'IAIN BANKS'])).toEqual(['Iain Banks', 'IAIN BANKS']);
    expect(set.people('author', ['Ann Leckie', 'A. Leckie'])).toEqual(['Ann Leckie']);
  });

  it('drops the sort name of a rewritten person and keeps the others', () => {
    const set = makeSet([rule('author', 'steve king', 'Stephen King')]);

    expect(
      set.people('author', [
        { name: 'Steve King', sortName: 'King, Steve' },
        { name: 'Peter Straub', sortName: 'Straub, Peter' },
      ]),
    ).toEqual([
      { name: 'Stephen King', sortName: null },
      { name: 'Peter Straub', sortName: 'Straub, Peter' },
    ]);
  });

  it('rewrites the fields that hold one name, and leaves a split alone there', () => {
    const set = makeSet([
      rule('series', 'dt', 'The Dark Tower'),
      rule('publisher', 'orbit uk', 'Orbit'),
      rule('language', 'eng', 'English'),
      rule('publisher', 'tor / orbit', 'Tor', 'Orbit'),
    ]);

    expect(set.apply({ seriesName: 'DT', publisher: 'Orbit UK', language: 'eng' })).toEqual({
      seriesName: 'The Dark Tower',
      publisher: 'Orbit',
      language: 'English',
    });
    expect(set.apply({ publisher: 'Tor / Orbit' })).toEqual({ publisher: 'Tor / Orbit' });
  });

  it('rewrites series memberships, keeping the first of two that became one series', () => {
    const set = makeSet([rule('series', 'dt', 'The Dark Tower')]);

    expect(
      set.apply({
        seriesMemberships: [
          { seriesName: 'The Dark Tower', seriesIndex: '1' },
          { seriesName: 'DT', seriesIndex: '2' },
          { seriesName: 'Midworld', seriesIndex: '3' },
        ],
      }),
    ).toEqual({
      seriesMemberships: [
        { seriesName: 'The Dark Tower', seriesIndex: '1' },
        { seriesName: 'Midworld', seriesIndex: '3' },
      ],
    });
  });

  it('leaves out what did not arrive', () => {
    const set = makeSet([rule('author', 'x', 'Y')]);

    expect(Object.keys(set.apply({ authors: ['X'], seriesName: null }))).toEqual(['authors', 'seriesName']);
  });

  describe('blocked genres', () => {
    it('leaves them out whatever their capitals', () => {
      const set = makeSet([], ['ebooks']);

      expect(set.apply({ genres: [' EBooks ', 'Poetry'], tags: ['ebooks'] })).toEqual({ genres: ['Poetry'], tags: ['ebooks'] });
    });

    it('leaves them out however they are spaced', () => {
      expect(makeSet([], ['science fiction']).genres(['Science  Fiction', 'Science\u00a0Fiction', ' science\nfiction ', 'Poetry'])).toEqual([
        'Poetry',
      ]);
    });

    it('leaves out a genre that only a rule turns into a blocked one', () => {
      const set = makeSet([rule('genre', 'e-book', 'Ebooks')], ['ebooks']);

      expect(set.genres(['E-Book', 'Poetry'])).toEqual(['Poetry']);
    });
  });
});

describe('cleanRuleNames', () => {
  it('evens out spaces, drops blanks and keeps the first spelling of a repeat', () => {
    expect(cleanRuleNames(['  Stephen   King ', ' ', 'stephen king', 'Peter Straub'])).toEqual(['Stephen King', 'Peter Straub']);
  });
});
