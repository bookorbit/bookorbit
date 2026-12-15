import { describe, expect, it } from 'vitest';

import { isRunYearQualifiedName, splitSeriesRunYear } from './series-run-year.utils';

describe('splitSeriesRunYear', () => {
  it('splits a trailing run year off the name', () => {
    expect(splitSeriesRunYear('Batman (2016)')).toEqual({ base: 'Batman', year: 2016 });
    expect(splitSeriesRunYear('Spider-Man 2099 (1992)')).toEqual({ base: 'Spider-Man 2099', year: 1992 });
    expect(splitSeriesRunYear('  Saga(2012) ')).toEqual({ base: 'Saga', year: 2012 });
  });

  it('ignores names without a trailing year in parentheses', () => {
    expect(splitSeriesRunYear('Batman')).toBeNull();
    expect(splitSeriesRunYear('Spider-Man 2099')).toBeNull();
    expect(splitSeriesRunYear("The Novel's Extra (Remake)")).toBeNull();
    expect(splitSeriesRunYear('Batman (2016) Annual')).toBeNull();
    expect(splitSeriesRunYear('(2016)')).toBeNull();
    expect(splitSeriesRunYear(null)).toBeNull();
  });

  it('only treats plausible publication years as run years', () => {
    expect(splitSeriesRunYear('Star Trek (1701)')).toBeNull();
    expect(splitSeriesRunYear('Odyssey (2101)')).toBeNull();
  });
});

describe('isRunYearQualifiedName', () => {
  it('matches the bare name case- and spacing-insensitively', () => {
    expect(isRunYearQualifiedName('Batman (2016)', 'Batman')).toBe(true);
    expect(isRunYearQualifiedName('The  Boys (2006)', 'the boys')).toBe(true);
  });

  it('rejects a different title or a name without a year', () => {
    expect(isRunYearQualifiedName('Batman (2016)', 'Batgirl')).toBe(false);
    expect(isRunYearQualifiedName('Batman', 'Batman')).toBe(false);
    expect(isRunYearQualifiedName('Batman (2016)', 'Batman (2011)')).toBe(false);
    expect(isRunYearQualifiedName('Batman (2016)', null)).toBe(false);
  });

  describe('punctuation a folder name cannot or usually does not carry', () => {
    it.each([
      ['Star Ranger Origins (2019)', 'Star Ranger: Origins'],
      ['Star Ranger - Origins (2019)', 'Star Ranger: Origins'],
      ['Star Ranger: Origins (2019)', 'Star Ranger Origins'],
      ['Doctor Who (2005)', 'Doctor Who?'],
      ['Spider-Man (1963)', 'Spider Man'],
      ['Spider-Man (1963)', 'SpiderMan'],
      ['Dr. Strange (2015)', 'Dr Strange'],
      ['Marvels Avengers (2019)', "Marvel's Avengers"],
      ['Marvels Avengers (2019)', 'Marvel’s Avengers'],
      ['Q A (2001)', 'Q&A'],
      ['Tom   Strong (1999)', 'tom-strong'],
    ])('matches %s against %s', (qualified, bare) => {
      expect(isRunYearQualifiedName(qualified, bare)).toBe(true);
    });

    it('matches composed and decomposed accents, and full-width punctuation', () => {
      expect(isRunYearQualifiedName('Pokémon Adventures (1999)', 'Pokémon Adventures')).toBe(true);
      expect(isRunYearQualifiedName('Pokémon Adventures (1999)', 'Pokémon Adventures')).toBe(true);
      expect(isRunYearQualifiedName('Pokémon: Adventures (1999)', 'Pokémon Adventures')).toBe(true);
      expect(isRunYearQualifiedName('Star Ranger Origins (2019)', 'Star Ranger： Origins')).toBe(true);
    });

    it('matches names in scripts without spaces or Latin letters', () => {
      expect(isRunYearQualifiedName('進撃の巨人 (2009)', '進撃の巨人')).toBe(true);
      expect(isRunYearQualifiedName('進撃の巨人 (2009)', '進撃の：巨人')).toBe(true);
      expect(isRunYearQualifiedName('Русалка (2010)', 'Русалка!')).toBe(true);
    });

    it('is not thrown off by a Greek sigma that lowercases differently once punctuation is gone', () => {
      expect(isRunYearQualifiedName('ΑΣ Β (2010)', 'ΑΣ:Β')).toBe(true);
      expect(isRunYearQualifiedName('ΑΣ:Β (2010)', 'ΑΣ Β')).toBe(true);
    });

    it('still rejects a different title, whatever the punctuation', () => {
      expect(isRunYearQualifiedName('Star Ranger Origins (2019)', 'Star Ranger: Legacy')).toBe(false);
      expect(isRunYearQualifiedName('Batman (2016)', 'Batman: Robin')).toBe(false);
      expect(isRunYearQualifiedName('Batman and Robin (2009)', 'Batman')).toBe(false);
      expect(isRunYearQualifiedName('Batman (2016)', 'Batman and Robin')).toBe(false);
      expect(isRunYearQualifiedName('Batman (2016)', 'Batman: (2011)')).toBe(false);
      expect(isRunYearQualifiedName('Batman (2016)', 'Batman 2011')).toBe(false);
      expect(isRunYearQualifiedName('Spider-Man 2099 (1992)', 'Spider-Man')).toBe(false);
      expect(isRunYearQualifiedName('Spider-Man 2099 (1992)', 'Spider-Man 2098')).toBe(false);
    });

    it('still needs the year on the qualified side, however alike the names are', () => {
      expect(isRunYearQualifiedName('Star Ranger Origins', 'Star Ranger: Origins')).toBe(false);
      expect(isRunYearQualifiedName('Star Ranger: Origins', 'Star Ranger Origins')).toBe(false);
      expect(isRunYearQualifiedName('Star Ranger Origins (2019)', 'Star Ranger Origins (2023)')).toBe(false);
      expect(isRunYearQualifiedName('Star Ranger Origins (2019)', 'Star Ranger: Origins (2019)')).toBe(false);
    });

    it('never matches names with no letters or digits unless they were already identical', () => {
      expect(isRunYearQualifiedName('!!! (2016)', '!!!')).toBe(true);
      expect(isRunYearQualifiedName('!!! (2016)', '???')).toBe(false);
      expect(isRunYearQualifiedName('!!! (2016)', '   ')).toBe(false);
      expect(isRunYearQualifiedName('!!! (2016)', '')).toBe(false);
      expect(isRunYearQualifiedName('Batman (2016)', '!!!')).toBe(false);
    });
  });
});
