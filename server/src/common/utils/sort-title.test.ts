import {
  BOOK_SORT_TITLE_MAX_LENGTH,
  SERIES_SORT_NAME_MAX_LENGTH,
  SORT_RULE_LANGUAGES,
  SORT_RULES_FALLBACK_LANGUAGE,
  SORT_TEXT_RULES_VERSION,
  generateSeriesSortName,
  generateSortTitle,
  seriesSortRulesLanguage,
  sortRulesLanguageOf,
  sortRulesLanguageWithRules,
} from '@bookorbit/types';

interface LanguageCases {
  filed: ReadonlyArray<readonly [title: string, sortTitle: string]>;
  untouched: readonly string[];
}

const NORWEGIAN_CASES: LanguageCases = {
  filed: [
    ['Den vandrende jøde', 'vandrende jøde, Den'],
    ['Det store spillet', 'store spillet, Det'],
    ['De fortapte', 'fortapte, De'],
    ['Dei gode åra', 'gode åra, Dei'],
    ['En sommer i Oslo', 'sommer i Oslo, En'],
    ['Et dukkehjem', 'dukkehjem, Et'],
    ['Ei bok om livet', 'bok om livet, Ei'],
    ['Ein mann', 'mann, Ein'],
    ['Eit hus', 'hus, Eit'],
  ],
  untouched: ['Enhver', 'Ettertid', 'Denne boken', 'Detaljer', 'Deilig'],
};

const LANGUAGE_CASES: Readonly<Record<string, LanguageCases>> = {
  af: {
    filed: [
      ['Die Swart Roos', 'Swart Roos, Die'],
      ["'n Man van Gemoed", "Man van Gemoed, 'n"],
      ['’n Goeie Dag', 'Goeie Dag, ’n'],
    ],
    untouched: ['Diens van God', 'Dié Wêreld'],
  },
  ca: {
    filed: [
      ['El Mètode', 'Mètode, El'],
      ["L'ombra del vent", "ombra del vent, L'"],
      ['Les Veus del Pamano', 'Veus del Pamano, Les'],
      ['Els Pirineus', 'Pirineus, Els'],
      ['La Plaça del Diamant', 'Plaça del Diamant, La'],
      ['Un Cor Humil', 'Cor Humil, Un'],
      ['Una Història', 'Història, Una'],
      ['Uns Dies', 'Dies, Uns'],
      ['Unes Cartes', 'Cartes, Unes'],
    ],
    untouched: ['Elements de Química', 'Lesson', 'En el moll', 'Laberint'],
  },
  cy: {
    filed: [
      ['Y Gododdin', 'Gododdin, Y'],
      ['Yr Hobyt', 'Hobyt, Yr'],
    ],
    untouched: ['Ysbryd y Nos', 'Yrfa'],
  },
  da: {
    filed: [
      ['Den Lille Havfrue', 'Lille Havfrue, Den'],
      ['Det Forsømte Forår', 'Forsømte Forår, Det'],
      ['De Fortabte', 'Fortabte, De'],
      ['En Mand ved Navn Ove', 'Mand ved Navn Ove, En'],
      ['Et Dukkehjem', 'Dukkehjem, Et'],
    ],
    untouched: ['Denne Bog', 'Enhver', 'Etage'],
  },
  de: {
    filed: [
      ['Die Verwandlung', 'Verwandlung, Die'],
      ['Das Boot', 'Boot, Das'],
      ['Der Prozess', 'Prozess, Der'],
      ['Den Gegnern zum Trotz', 'Gegnern zum Trotz, Den'],
      ['Dem Tod ins Auge', 'Tod ins Auge, Dem'],
      ['Des Teufels General', 'Teufels General, Des'],
      ['Ein Sommernachtstraum', 'Sommernachtstraum, Ein'],
      ['Eine kurze Geschichte der Zeit', 'kurze Geschichte der Zeit, Eine'],
      ['Einen Sommer lang', 'Sommer lang, Einen'],
      ['Einem Freund', 'Freund, Einem'],
      ['Eines Tages', 'Tages, Eines'],
    ],
    untouched: ['Dieser Tag', 'Dasein', 'Einer flog über das Kuckucksnest', 'Dereinst'],
  },
  el: {
    filed: [
      ['Ο Μικρός Πρίγκιπας', 'Μικρός Πρίγκιπας, Ο'],
      ['Η Μεταμόρφωση', 'Μεταμόρφωση, Η'],
      ['Το Άρωμα', 'Άρωμα, Το'],
      ['Οι Άθλιοι', 'Άθλιοι, Οι'],
      ['Τα Πάντα', 'Πάντα, Τα'],
      ['Των φρονίμων τα παιδιά', 'φρονίμων τα παιδιά, Των'],
      ['Ένας Άνθρωπος', 'Άνθρωπος, Ένας'],
      ['Μια Ιστορία', 'Ιστορία, Μια'],
      ['ΤΟΥΣ ΑΝΘΡΩΠΟΥΣ', 'ΑΝΘΡΩΠΟΥΣ, ΤΟΥΣ'],
    ],
    untouched: ['Οδύσσεια', 'Ηλιοτρόπια', 'Τόνος'],
  },
  en: {
    filed: [
      ['The Hobbit', 'Hobbit, The'],
      ['A Game of Thrones', 'Game of Thrones, A'],
      ['An American Tragedy', 'American Tragedy, An'],
    ],
    untouched: ['Theatre', 'Another', 'Anthem', 'Lethal', 'Thea', 'Anna Karenina', 'Die Hard', 'I, Robot', 'Les Misérables', 'A.I.', 'A/B Testing'],
  },
  eo: {
    filed: [
      ['La Eta Princo', 'Eta Princo, La'],
      ["L'Infana Kamparo", "Infana Kamparo, L'"],
    ],
    untouched: ['Laboro', 'Lando'],
  },
  es: {
    filed: [
      ['El ingenioso hidalgo', 'ingenioso hidalgo, El'],
      ['La Sombra del Viento', 'Sombra del Viento, La'],
      ['Lo que el viento se llevó', 'que el viento se llevó, Lo'],
      ['Los Pazos de Ulloa', 'Pazos de Ulloa, Los'],
      ['Las Uvas de la Ira', 'Uvas de la Ira, Las'],
      ['Un Mundo Feliz', 'Mundo Feliz, Un'],
      ['Una Historia', 'Historia, Una'],
      ['Unos Días', 'Días, Unos'],
      ['Unas Cartas', 'Cartas, Unas'],
    ],
    untouched: ['Elena', 'Lobo', 'Unidos', 'Lasaña'],
  },
  fr: {
    filed: [
      ['Le Petit Prince', 'Petit Prince, Le'],
      ['La Peste', 'Peste, La'],
      ['Les Misérables', 'Misérables, Les'],
      ["L'Étranger", "Étranger, L'"],
      ['Un Roi sans divertissement', 'Roi sans divertissement, Un'],
      ['Une Vie', 'Vie, Une'],
      ['Des souris et des hommes', 'souris et des hommes, Des'],
    ],
    untouched: ['Lesson', 'Leçons', 'Unité', 'De Profundis', "D'Artagnan", 'Du côté de chez Swann', 'De la Terre à la Lune', 'Lamour'],
  },
  ga: {
    filed: [
      ['An Triail', 'Triail, An'],
      ['Na Dánta', 'Dánta, Na'],
      ['An t-Oileánach', 'Oileánach, An t-'],
      ['Na h-Éireannaigh', 'Éireannaigh, Na h-'],
    ],
    untouched: ['Anam', 'Naomh'],
  },
  gl: {
    filed: [
      ['O Pequeno Príncipe', 'Pequeno Príncipe, O'],
      ['A Esmorga', 'Esmorga, A'],
      ['Os Fillos', 'Fillos, Os'],
      ['As Rúas', 'Rúas, As'],
      ['Un Home', 'Home, Un'],
      ['Unha Historia', 'Historia, Unha'],
      ['Uns Días', 'Días, Uns'],
      ['Unhas Cartas', 'Cartas, Unhas'],
    ],
    untouched: ['Ola', 'Asa', 'Unidade'],
  },
  hu: {
    filed: [
      ['A Pál utcai fiúk', 'Pál utcai fiúk, A'],
      ['Az Ember tragédiája', 'Ember tragédiája, Az'],
      ['Egy Pikoló Vörös', 'Pikoló Vörös, Egy'],
    ],
    untouched: ['Apa', 'Azonos', 'Egyetem'],
  },
  it: {
    filed: [
      ['Il nome della rosa', 'nome della rosa, Il'],
      ['Lo Hobbit', 'Hobbit, Lo'],
      ['La Divina Commedia', 'Divina Commedia, La'],
      ['Gli indifferenti', 'indifferenti, Gli'],
      ['Le città invisibili', 'città invisibili, Le'],
      ['I promessi sposi', 'promessi sposi, I'],
      ["L'amore molesto", "amore molesto, L'"],
      ["Gl'Italiani", "Italiani, Gl'"],
      ['Un uomo', 'uomo, Un'],
      ['Uno strano caso', 'strano caso, Uno'],
      ['Una storia semplice', 'storia semplice, Una'],
      ["Un'altra vita", "altra vita, Un'"],
    ],
    untouched: ['Ilaria', 'Lorenzo', 'Dei delitti e delle pene', 'Del cielo', 'Uno, nessuno e centomila'],
  },
  nb: NORWEGIAN_CASES,
  nl: {
    filed: [
      ['De Aanslag', 'Aanslag, De'],
      ['Het Achterhuis', 'Achterhuis, Het'],
      ['Een Zomer', 'Zomer, Een'],
      ["'t Zonnetje", "Zonnetje, 't"],
      ["'n Boek", "Boek, 'n"],
    ],
    untouched: ['Dedalus', 'Hetty Hooft', 'Eend', 'Den Haag', "'s-Gravenhage"],
  },
  nn: NORWEGIAN_CASES,
  no: NORWEGIAN_CASES,
  pt: {
    filed: [
      ['O Primo Basílio', 'Primo Basílio, O'],
      ['A Cidade e as Serras', 'Cidade e as Serras, A'],
      ['Os Lusíadas', 'Lusíadas, Os'],
      ['As Intermitências da Morte', 'Intermitências da Morte, As'],
      ['Um Homem', 'Homem, Um'],
      ['Uma Mulher', 'Mulher, Uma'],
      ['Uns Dias', 'Dias, Uns'],
      ['Umas Cartas', 'Cartas, Umas'],
    ],
    untouched: ['Ontem', 'Asas', 'Ode', 'Umbigo'],
  },
  ro: {
    filed: [
      ['Un Om', 'Om, Un'],
      ['O Scrisoare Pierdută', 'Scrisoare Pierdută, O'],
      ['Unei Fete', 'Fete, Unei'],
      ['Unui Prieten', 'Prieten, Unui'],
      ['Niște Oameni', 'Oameni, Niște'],
      ['Nişte Oameni', 'Oameni, Nişte'],
      ['Niste Oameni', 'Oameni, Niste'],
    ],
    untouched: ['Unire', 'Opera', 'Al doilea război mondial'],
  },
  sv: {
    filed: [
      ['En Man som heter Ove', 'Man som heter Ove, En'],
      ['Ett Öga rött', 'Öga rött, Ett'],
      ['Den Allvarsamma Leken', 'Allvarsamma Leken, Den'],
      ['Det Främmande', 'Främmande, Det'],
      ['De Sju Dödssynderna', 'Sju Dödssynderna, De'],
    ],
    untouched: ['Enligt', 'Dessa', 'Ettan', 'Deras'],
  },
};

describe('SORT_TEXT_RULES_VERSION', () => {
  it('is a positive integer', () => {
    expect(Number.isInteger(SORT_TEXT_RULES_VERSION)).toBe(true);
    expect(SORT_TEXT_RULES_VERSION).toBeGreaterThan(0);
  });
});

describe('SORT_RULE_LANGUAGES', () => {
  it('is sorted and free of duplicates', () => {
    expect([...SORT_RULE_LANGUAGES]).toEqual([...new Set(SORT_RULE_LANGUAGES)].sort());
  });

  it('contains the required languages', () => {
    for (const language of ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'sv', 'ro', 'eo']) {
      expect(SORT_RULE_LANGUAGES).toContain(language);
    }
  });

  it('shares the Norwegian rules between no, nb and nn', () => {
    for (const language of ['no', 'nb', 'nn']) expect(SORT_RULE_LANGUAGES).toContain(language);
  });

  it('does not list languages without article rules', () => {
    for (const language of ['zh', 'ja', 'ko', 'ru', 'ar', 'he', 'pl', 'tr', 'fi', 'is', 'la']) {
      expect(SORT_RULE_LANGUAGES).not.toContain(language);
    }
  });

  it('has a test case table for every language', () => {
    expect(Object.keys(LANGUAGE_CASES).sort()).toEqual([...SORT_RULE_LANGUAGES]);
  });
});

describe('sortRulesLanguageOf', () => {
  it('resolves names, tags and three-letter codes to the same subtag', () => {
    for (const value of ['English', 'en', 'en-US', 'eng', 'EN', ' en ']) {
      expect(sortRulesLanguageOf(value)).toBe('en');
    }
    expect(sortRulesLanguageOf('Deutsch')).toBe('de');
    expect(sortRulesLanguageOf('deu')).toBe('de');
    expect(sortRulesLanguageOf('de-AT')).toBe('de');
    expect(sortRulesLanguageOf('Spanish')).toBe('es');
    expect(sortRulesLanguageOf('nb')).toBe('nb');
  });

  it('reads an underscore locale tag', () => {
    expect(sortRulesLanguageOf('de_DE')).toBe('de');
    expect(sortRulesLanguageOf('pt_BR')).toBe('pt');
  });

  it('falls back to English for a missing or unrecognised language', () => {
    expect(SORT_RULES_FALLBACK_LANGUAGE).toBe('en');
    for (const value of [null, undefined, '', '   ', 'klingon', 'und', 'mul']) {
      expect(sortRulesLanguageOf(value)).toBe('en');
    }
  });

  it('returns a recognised language even when it has no rules', () => {
    expect(sortRulesLanguageOf('zh')).toBe('zh');
    expect(sortRulesLanguageOf('Japanese')).toBe('ja');
  });
});

describe('sortRulesLanguageWithRules', () => {
  it('returns the subtag for a language with rules', () => {
    expect(sortRulesLanguageWithRules('English')).toBe('en');
    expect(sortRulesLanguageWithRules('de_DE')).toBe('de');
    expect(sortRulesLanguageWithRules('nn')).toBe('nn');
  });

  it('returns English for a missing or unrecognised language, which is what generation uses', () => {
    expect(sortRulesLanguageWithRules(null)).toBe('en');
    expect(sortRulesLanguageWithRules('klingon')).toBe('en');
  });

  it('returns null for a recognised language without rules', () => {
    for (const value of ['zh', 'Chinese', 'ja', 'ko', 'ru', 'ar', 'he', 'pl', 'tr', 'fi']) {
      expect(sortRulesLanguageWithRules(value)).toBeNull();
    }
  });
});

describe('generateSortTitle', () => {
  it('moves one leading article to the end', () => {
    expect(generateSortTitle('The Hobbit', 'en')).toBe('Hobbit, The');
    expect(generateSortTitle('A Game of Thrones', 'en')).toBe('Game of Thrones, A');
    expect(generateSortTitle('An American Tragedy', 'en')).toBe('American Tragedy, An');
    expect(generateSortTitle('Le Petit Prince', 'fr')).toBe('Petit Prince, Le');
    expect(generateSortTitle('L’Étranger', 'fr')).toBe('Étranger, L’');
    expect(generateSortTitle("L'Étranger", 'fr')).toBe("Étranger, L'");
    expect(generateSortTitle('Die Verwandlung', 'de')).toBe('Verwandlung, Die');
    expect(generateSortTitle('I promessi sposi', 'it')).toBe('promessi sposi, I');
    expect(generateSortTitle('the hobbit', 'en')).toBe('hobbit, the');
  });

  it('returns null for a missing or blank title', () => {
    for (const value of [null, undefined, '', '   ', '\t\n', '\u00A0']) {
      expect(generateSortTitle(value, 'en')).toBeNull();
      expect(generateSortTitle(value, 'zh')).toBeNull();
      expect(generateSortTitle(value, null)).toBeNull();
    }
  });

  it('trims the title and keeps the inner whitespace of the rest', () => {
    expect(generateSortTitle('  The Hobbit  ', 'en')).toBe('Hobbit, The');
    expect(generateSortTitle('The  Hobbit   and   more', 'en')).toBe('Hobbit   and   more, The');
    expect(generateSortTitle('  Dune  ', 'en')).toBe('Dune');
    expect(generateSortTitle('  三体  ', 'zh')).toBe('三体');
  });

  it('preserves the spelling and case of the article and of the rest', () => {
    expect(generateSortTitle('THE HOBBIT', 'en')).toBe('HOBBIT, THE');
    expect(generateSortTitle('tHe HoBBit', 'en')).toBe('HoBBit, tHe');
    expect(generateSortTitle('The iPhone Story', 'en')).toBe('iPhone Story, The');
    expect(generateSortTitle('LES MISÉRABLES', 'fr')).toBe('MISÉRABLES, LES');
  });

  it('keeps the word boundary of an article', () => {
    for (const title of ['Theatre', 'Another', 'Anthem', 'Lethal', 'Thea', 'The-Hobbit', 'A.B.C.', 'An2']) {
      expect(generateSortTitle(title, 'en')).toBe(title);
    }
    expect(generateSortTitle('Les Misérables', 'fr')).toBe('Misérables, Les');
    expect(generateSortTitle('Lesson', 'fr')).toBe('Lesson');
  });

  it('accepts any Unicode whitespace after a word article', () => {
    expect(generateSortTitle('The\u00A0Hobbit', 'en')).toBe('Hobbit, The');
    expect(generateSortTitle('The\tHobbit', 'en')).toBe('Hobbit, The');
    expect(generateSortTitle('The\u2003Hobbit', 'en')).toBe('Hobbit, The');
    expect(generateSortTitle('Le\u202FPetit Prince', 'fr')).toBe('Petit Prince, Le');
    expect(generateSortTitle('The \u00A0 Hobbit', 'en')).toBe('Hobbit, The');
  });

  it('accepts every apostrophe form in an elision and keeps the one that was written', () => {
    for (const apostrophe of ["'", '’', 'ʼ', '´', '‘']) {
      expect(generateSortTitle(`L${apostrophe}Étranger`, 'fr')).toBe(`Étranger, L${apostrophe}`);
      expect(generateSortTitle(`l${apostrophe}été`, 'fr')).toBe(`été, l${apostrophe}`);
      expect(generateSortTitle(`Un${apostrophe}altra vita`, 'it')).toBe(`altra vita, Un${apostrophe}`);
      expect(generateSortTitle(`${apostrophe}t Zonnetje`, 'nl')).toBe(`Zonnetje, ${apostrophe}t`);
    }
  });

  it('needs the remainder of an elision to follow it directly', () => {
    expect(generateSortTitle("L' Étranger", 'fr')).toBe("L' Étranger");
    expect(generateSortTitle("L'-", 'fr')).toBe("L'-");
    expect(generateSortTitle('Lamour', 'fr')).toBe('Lamour');
  });

  it('returns an article-only title trimmed and unchanged', () => {
    for (const title of ['The', 'A', 'An', 'The   ', '  The', 'The\u00A0']) {
      expect(generateSortTitle(title, 'en')).toBe(title.trim());
    }
    expect(generateSortTitle("L'", 'fr')).toBe("L'");
    expect(generateSortTitle('L’', 'fr')).toBe('L’');
    expect(generateSortTitle('Le', 'fr')).toBe('Le');
    expect(generateSortTitle('Die', 'de')).toBe('Die');
    expect(generateSortTitle("Un'", 'it')).toBe("Un'");
  });

  it('leaves a title unchanged when nothing fileable would remain', () => {
    expect(generateSortTitle('The - ', 'en')).toBe('The -');
    expect(generateSortTitle('The ...', 'en')).toBe('The ...');
    expect(generateSortTitle('A -', 'en')).toBe('A -');
    expect(generateSortTitle('The - Hobbit', 'en')).toBe('The - Hobbit');
    expect(generateSortTitle('The $100 Startup', 'en')).toBe('The $100 Startup');
    expect(generateSortTitle('The ""', 'en')).toBe('The ""');
  });

  it('files under a digit or an opening bracket that follows the article', () => {
    expect(generateSortTitle('The 39 Steps', 'en')).toBe('39 Steps, The');
    expect(generateSortTitle('A (Very) Short Introduction', 'en')).toBe('(Very) Short Introduction, A');
    expect(generateSortTitle('Un ¿Por qué?', 'es')).toBe('¿Por qué?, Un');
  });

  it('does not move an article that is not at the start', () => {
    expect(generateSortTitle('Return of the King', 'en')).toBe('Return of the King');
    expect(generateSortTitle('Lord of the Rings, The', 'en')).toBe('Lord of the Rings, The');
  });

  it('leaves a title that is already filed', () => {
    expect(generateSortTitle('Hobbit, The', 'en')).toBe('Hobbit, The');
    expect(generateSortTitle('Misérables, Les', 'fr')).toBe('Misérables, Les');
  });

  it('does not take a comma or a full stop after an article as a separator', () => {
    expect(generateSortTitle('I, Robot', 'it')).toBe('I, Robot');
    expect(generateSortTitle('Un, deux, trois', 'fr')).toBe('Un, deux, trois');
    expect(generateSortTitle('The. Hobbit', 'en')).toBe('The. Hobbit');
  });

  it('moves only one article', () => {
    expect(generateSortTitle('The The', 'en')).toBe('The, The');
    expect(generateSortTitle('A The Book', 'en')).toBe('The Book, A');
    expect(generateSortTitle('The, The', 'en')).toBe('The, The');
  });

  describe('by language', () => {
    for (const [language, cases] of Object.entries(LANGUAGE_CASES)) {
      it(`${language}: files each article`, () => {
        expect(cases.filed.length).toBeGreaterThanOrEqual(2);
        for (const [title, expected] of cases.filed) {
          expect(generateSortTitle(title, language), `${language}: ${title}`).toBe(expected);
        }
      });

      it(`${language}: leaves titles that only look like an article`, () => {
        expect(cases.untouched.length).toBeGreaterThanOrEqual(1);
        for (const title of cases.untouched) {
          expect(generateSortTitle(title, language), `${language}: ${title}`).toBe(title);
        }
      });
    }
  });

  describe('language is authoritative', () => {
    it('treats the same word differently per language', () => {
      expect(generateSortTitle('Die Hard', 'en')).toBe('Die Hard');
      expect(generateSortTitle('Die Hard', 'de')).toBe('Hard, Die');
      expect(generateSortTitle('Die Hard', 'af')).toBe('Hard, Die');
      expect(generateSortTitle('I, Robot', 'en')).toBe('I, Robot');
      expect(generateSortTitle('I Robot', 'en')).toBe('I Robot');
      expect(generateSortTitle('I Robot', 'it')).toBe('Robot, I');
      expect(generateSortTitle('Un Chien', 'en')).toBe('Un Chien');
      expect(generateSortTitle('Un Chien', 'fr')).toBe('Chien, Un');
      expect(generateSortTitle('En Route', 'en')).toBe('En Route');
      expect(generateSortTitle('En Route', 'sv')).toBe('Route, En');
      expect(generateSortTitle('The Martian', 'de')).toBe('The Martian');
      expect(generateSortTitle('Le Monde', 'en')).toBe('Le Monde');
    });

    it('applies the rules of the language a name, tag or code resolves to', () => {
      for (const language of ['English', 'en', 'en-US', 'eng', 'en-GB', 'EN']) {
        expect(generateSortTitle('The Martian', language), language).toBe('Martian, The');
      }
      for (const language of ['German', 'Deutsch', 'de', 'deu', 'ger', 'de-AT', 'de_DE']) {
        expect(generateSortTitle('Die Verwandlung', language), language).toBe('Verwandlung, Die');
      }
      expect(generateSortTitle('Le Petit Prince', 'French')).toBe('Petit Prince, Le');
      expect(generateSortTitle('Le Petit Prince', 'fr-CA')).toBe('Petit Prince, Le');
      expect(generateSortTitle('El Quijote', 'Spanish')).toBe('Quijote, El');
      expect(generateSortTitle('Den Lille Havfrue', 'Norwegian')).toBe('Lille Havfrue, Den');
      expect(generateSortTitle('Den Lille Havfrue', 'nb')).toBe('Lille Havfrue, Den');
      expect(generateSortTitle('Den Lille Havfrue', 'nn')).toBe('Lille Havfrue, Den');
    });

    it('falls back to English for a missing or unrecognised language', () => {
      expect(generateSortTitle('The Martian', null)).toBe('Martian, The');
      expect(generateSortTitle('The Martian', undefined)).toBe('Martian, The');
      expect(generateSortTitle('The Martian', '')).toBe('Martian, The');
      expect(generateSortTitle('The Martian', 'klingon')).toBe('Martian, The');
      expect(generateSortTitle('The Martian', 'und')).toBe('Martian, The');
      expect(generateSortTitle('Die Hard', null)).toBe('Die Hard');
      expect(generateSortTitle('Le Petit Prince', 'klingon')).toBe('Le Petit Prince');
    });

    it('returns the trimmed title unchanged for a recognised language without rules', () => {
      for (const language of ['zh', 'ja', 'ko', 'ru', 'ar', 'he', 'pl', 'tr', 'fi', 'is', 'la', 'Chinese', 'Japanese', 'Turkish', 'zh-Hans']) {
        expect(generateSortTitle('The Martian', language), language).toBe('The Martian');
        expect(generateSortTitle('  Le Petit Prince ', language), language).toBe('Le Petit Prince');
      }
      expect(generateSortTitle('三体', 'zh')).toBe('三体');
      expect(generateSortTitle('Bir Adam', 'tr')).toBe('Bir Adam');
    });
  });

  describe('quotes', () => {
    it('unwraps a title wrapped in matching quotes', () => {
      expect(generateSortTitle('"The Hobbit"', 'en')).toBe('Hobbit, The');
      expect(generateSortTitle("'The Hobbit'", 'en')).toBe('Hobbit, The');
      expect(generateSortTitle('“The Hobbit”', 'en')).toBe('Hobbit, The');
      expect(generateSortTitle('‘The Hobbit’', 'en')).toBe('Hobbit, The');
      expect(generateSortTitle('„Die Verwandlung“', 'de')).toBe('Verwandlung, Die');
      expect(generateSortTitle('„Die Verwandlung”', 'de')).toBe('Verwandlung, Die');
      expect(generateSortTitle('»Der Prozess«', 'de')).toBe('Prozess, Der');
      expect(generateSortTitle('”Den allvarsamma leken”', 'sv')).toBe('allvarsamma leken, Den');
      expect(generateSortTitle('«Le Monde»', 'fr')).toBe('Monde, Le');
      expect(generateSortTitle('« Le\u00A0Monde »', 'fr')).toBe('Monde, Le');
      expect(generateSortTitle('‹Le Monde›', 'fr')).toBe('Monde, Le');
      expect(generateSortTitle('«L’Étranger»', 'fr')).toBe('Étranger, L’');
    });

    it('unwraps nested quotes', () => {
      expect(generateSortTitle('"\'The Hobbit\'"', 'en')).toBe('Hobbit, The');
      expect(generateSortTitle('“‘The Hobbit’”', 'en')).toBe('Hobbit, The');
    });

    it('drops a leading quote that has no matching close, as Calibre does', () => {
      expect(generateSortTitle('"The Hobbit and more', 'en')).toBe('Hobbit and more, The');
      expect(generateSortTitle('“The Hobbit and more', 'en')).toBe('Hobbit and more, The');
      expect(generateSortTitle("'The Hobbit and more", 'en')).toBe('Hobbit and more, The');
      expect(generateSortTitle('«Le Monde et plus', 'fr')).toBe('Monde et plus, Le');
      expect(generateSortTitle('" The Hobbit and more', 'en')).toBe('Hobbit and more, The');
    });

    it('drops the quote when it only opens part of the title', () => {
      expect(generateSortTitle('"The Hobbit" and more', 'en')).toBe('Hobbit" and more, The');
    });

    it('drops quotes that start the rest of the title after the article', () => {
      expect(generateSortTitle('The "Real" Thing', 'en')).toBe('Real" Thing, The');
      expect(generateSortTitle('The "Hobbit"', 'en')).toBe('Hobbit, The');
      expect(generateSortTitle('Le «Monde»', 'fr')).toBe('Monde, Le');
    });

    it('leaves a title unchanged when no article follows the quotes', () => {
      for (const title of ['"Hobbit"', '"Hello" she said', '“Dune”', "'Salem's Lot", '«Monde»', "'", '"', '""']) {
        expect(generateSortTitle(title, 'en'), title).toBe(title);
      }
      expect(generateSortTitle('"Dune', 'en')).toBe('"Dune');
    });

    it('leaves a quoted article-only title unchanged', () => {
      expect(generateSortTitle('"The"', 'en')).toBe('"The"');
      expect(generateSortTitle('"The "', 'en')).toBe('"The "');
      expect(generateSortTitle('“A”', 'en')).toBe('“A”');
      expect(generateSortTitle("«L'»", 'fr')).toBe("«L'»");
    });

    it('keeps an unsupported language unchanged inside quotes', () => {
      expect(generateSortTitle('"The Hobbit"', 'zh')).toBe('"The Hobbit"');
    });

    it('reads a Dutch or Afrikaans article that starts with an apostrophe before any quote handling', () => {
      expect(generateSortTitle("'t Zonnetje", 'nl')).toBe("Zonnetje, 't");
      expect(generateSortTitle('"\'t Zonnetje"', 'nl')).toBe("Zonnetje, 't");
      expect(generateSortTitle("'n Boek", 'af')).toBe("Boek, 'n");
    });
  });

  describe('script handling', () => {
    it('matches Greek articles with or without accents and in either normalisation form', () => {
      expect(generateSortTitle('Ένας Άνθρωπος', 'el')).toBe('Άνθρωπος, Ένας');
      expect(generateSortTitle('Ενας Ανθρωπος', 'el')).toBe('Ανθρωπος, Ενας');
      expect(generateSortTitle('ΕΝΑΣ ΑΝΘΡΩΠΟΣ', 'el')).toBe('ΑΝΘΡΩΠΟΣ, ΕΝΑΣ');
      expect(generateSortTitle('Μία Ιστορία', 'el')).toBe('Ιστορία, Μία');

      const decomposed = generateSortTitle('Ένας Άνθρωπος'.normalize('NFD'), 'el');
      expect(decomposed).toBe(`${'Άνθρωπος'.normalize('NFD')}, ${'Ένας'.normalize('NFD')}`);
    });

    it('matches Romanian niște with comma-below, cedilla, combining or no diacritic', () => {
      for (const article of ['niște', 'nişte', 'niste', 'nis\u0326te', 'nis\u0327te', 'NIȘTE']) {
        expect(generateSortTitle(`${article} oameni`, 'ro'), article).toBe(`oameni, ${article}`);
      }
    });
  });

  describe('length guard', () => {
    it('allows a generated title that fits the column exactly', () => {
      const title = `The ${'a'.repeat(BOOK_SORT_TITLE_MAX_LENGTH - 5)}`;
      const generated = generateSortTitle(title, 'en');
      expect(generated).toBe(`${'a'.repeat(BOOK_SORT_TITLE_MAX_LENGTH - 5)}, The`);
      expect(generated).toHaveLength(BOOK_SORT_TITLE_MAX_LENGTH);
    });

    it('returns the trimmed input when the generated title would exceed the column', () => {
      const title = `The ${'a'.repeat(BOOK_SORT_TITLE_MAX_LENGTH - 4)}`;
      expect(title).toHaveLength(BOOK_SORT_TITLE_MAX_LENGTH);
      expect(generateSortTitle(`  ${title}  `, 'en')).toBe(title);
    });

    it('keeps the longest display title within the column', () => {
      const title = `The ${'a'.repeat(996)}`;
      expect(generateSortTitle(title, 'en')!.length).toBeLessThanOrEqual(BOOK_SORT_TITLE_MAX_LENGTH);
    });
  });

  describe('stability', () => {
    it('returns the same value when run again on the output of a title without an article', () => {
      for (const [title, language] of [
        ['Dune', 'en'],
        ['Hobbit, The', 'en'],
        ['Misérables, Les', 'fr'],
        ['三体', 'zh'],
        ['Dune', null],
        ['Theatre', 'en'],
        ['"Dune"', 'en'],
        ['Die Hard', 'en'],
      ] as const) {
        const once = generateSortTitle(title, language);
        expect(generateSortTitle(once, language), `${title} (${language})`).toBe(once);
      }
    });

    it('is deterministic', () => {
      expect(generateSortTitle('The Hobbit', 'en')).toBe(generateSortTitle('The Hobbit', 'en'));
      expect(generateSortTitle("L'Étranger", 'fr')).toBe(generateSortTitle("L'Étranger", 'fr'));
    });

    it('never throws for a hostile input', () => {
      for (const title of ['\\', '(', '[', ')', '.*', '\u0000', '\uD800', 'The \uD800', '\\p{L}', 'a'.repeat(5000), `${'\u00A0'.repeat(2000)}x`]) {
        expect(() => generateSortTitle(title, 'en')).not.toThrow();
        expect(() => generateSortTitle(title, 'fr')).not.toThrow();
      }
    });
  });
});

describe('seriesSortRulesLanguage', () => {
  it('returns the most common known language', () => {
    expect(seriesSortRulesLanguage(['en', 'en', 'de'])).toBe('en');
    expect(seriesSortRulesLanguage(['de', 'en', 'de'])).toBe('de');
  });

  it('reads names, tags and three-letter codes as one language', () => {
    expect(seriesSortRulesLanguage(['English', 'en-US', 'eng', 'Deutsch'])).toBe('en');
  });

  it('ignores members whose language is missing or unrecognised', () => {
    expect(seriesSortRulesLanguage([null, undefined, '', 'klingon', 'de'])).toBe('de');
  });

  it('returns English when no member language is known', () => {
    expect(seriesSortRulesLanguage([])).toBe('en');
    expect(seriesSortRulesLanguage([null, undefined, '', '   ', 'klingon', 'und'])).toBe('en');
  });

  it('ignores non-positive member counts', () => {
    expect(seriesSortRulesLanguage([{ language: 'en', count: 0 }])).toBe('en');
    expect(
      seriesSortRulesLanguage([
        { language: 'en', count: 0 },
        { language: 'de', count: 1 },
      ]),
    ).toBe('de');
  });

  it('returns null when two or more languages share the top count', () => {
    expect(seriesSortRulesLanguage(['en', 'de'])).toBeNull();
    expect(seriesSortRulesLanguage(['en', 'en', 'de', 'de', 'fr'])).toBeNull();
    expect(seriesSortRulesLanguage(['fr', 'en', 'en', 'de', 'de'])).toBeNull();
    expect(seriesSortRulesLanguage(['en', 'de', 'fr'])).toBeNull();
  });

  it('returns the winner even when it has no rules', () => {
    expect(seriesSortRulesLanguage(['zh', 'zh', 'en'])).toBe('zh');
  });

  it('accepts a one-shot iterable', () => {
    function* members() {
      yield 'de';
      yield 'de';
      yield 'en';
    }
    expect(seriesSortRulesLanguage(members())).toBe('de');
    expect(seriesSortRulesLanguage(new Set(['fr']))).toBe('fr');
  });
});

describe('generateSeriesSortName', () => {
  function members(counts: Record<string, number>): string[] {
    return Object.entries(counts).flatMap(([language, count]) => Array.from({ length: count }, () => language));
  }

  it('files by the most common member language', () => {
    expect(generateSeriesSortName('The Witcher', members({ en: 7, de: 3, fr: 2 }))).toBe('Witcher, The');
    expect(generateSeriesSortName('Die Chroniken', members({ de: 3, en: 1 }))).toBe('Chroniken, Die');
    expect(generateSeriesSortName('Le Cycle', members({ fr: 2, en: 1 }))).toBe('Cycle, Le');
  });

  it('returns the trimmed name unchanged when the top languages tie', () => {
    expect(generateSeriesSortName('The Witcher', ['en', 'de'])).toBe('The Witcher');
    expect(generateSeriesSortName('  The Witcher  ', members({ en: 2, de: 2, fr: 1 }))).toBe('The Witcher');
  });

  it('uses English rules when no member language is known', () => {
    expect(generateSeriesSortName('The Witcher', [])).toBe('Witcher, The');
    expect(generateSeriesSortName('The Witcher', [null, undefined, '', 'klingon'])).toBe('Witcher, The');
    expect(generateSeriesSortName('Die Chroniken', [null])).toBe('Die Chroniken');
  });

  it('ignores unknown member languages when counting', () => {
    expect(generateSeriesSortName('Die Chroniken', [null, undefined, 'klingon', '', 'de'])).toBe('Chroniken, Die');
    expect(generateSeriesSortName('The Witcher', [null, null, null, 'en', 'de', 'de'])).toBe('The Witcher');
  });

  it('returns the trimmed name unchanged when the winning language has no rules', () => {
    expect(generateSeriesSortName('The Witcher', ['zh', 'zh', 'en'])).toBe('The Witcher');
    expect(generateSeriesSortName('  三体  ', ['zh'])).toBe('三体');
  });

  it('returns null for a missing or blank name', () => {
    for (const name of [null, undefined, '', '   ', '\u00A0']) {
      expect(generateSeriesSortName(name, ['en'])).toBeNull();
      expect(generateSeriesSortName(name, [])).toBeNull();
      expect(generateSeriesSortName(name, ['en', 'de'])).toBeNull();
    }
  });

  it('applies the same article, quote and boundary rules as a title', () => {
    expect(generateSeriesSortName('The Lord of the Rings', ['en'])).toBe('Lord of the Rings, The');
    expect(generateSeriesSortName('"The Lord of the Rings"', ['en'])).toBe('Lord of the Rings, The');
    expect(generateSeriesSortName('Theatre Royal', ['en'])).toBe('Theatre Royal');
    expect(generateSeriesSortName('The', ['en'])).toBe('The');
    expect(generateSeriesSortName("L'Arabe du futur", ['fr'])).toBe("Arabe du futur, L'");
  });

  it('accepts a one-shot iterable of members', () => {
    function* german() {
      yield 'German';
      yield 'de';
      yield 'en';
    }
    expect(generateSeriesSortName('Die Chroniken', german())).toBe('Chroniken, Die');
  });

  it('returns the trimmed name when the generated name would exceed the column', () => {
    const fits = `The ${'a'.repeat(SERIES_SORT_NAME_MAX_LENGTH - 5)}`;
    expect(generateSeriesSortName(fits, ['en'])).toBe(`${'a'.repeat(SERIES_SORT_NAME_MAX_LENGTH - 5)}, The`);
    const overflows = `The ${'a'.repeat(SERIES_SORT_NAME_MAX_LENGTH - 4)}`;
    expect(generateSeriesSortName(overflows, ['en'])).toBe(overflows);
  });

  it('keeps the longest series name within the column', () => {
    const name = `The ${'a'.repeat(496)}`;
    expect(generateSeriesSortName(name, ['en'])!.length).toBeLessThanOrEqual(SERIES_SORT_NAME_MAX_LENGTH);
  });
});
