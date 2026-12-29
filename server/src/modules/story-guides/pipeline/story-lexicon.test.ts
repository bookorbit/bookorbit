import { LINES_SYSTEM, isPlaceholder, laterNames, lineProblem, linesRequest, namedLater, type LineNames } from './lines-step';
import { mergeNames } from './merge-step';
import { isNumberOnly, namePattern, namesConflict, ownWords } from './name-text';
import {
  NAMES_SYSTEM,
  bookFilter,
  checkNames,
  dropRoleNames,
  nameCandidates,
  namesRequest,
  toldInFirstPerson,
  validateEntries,
  type RawNameEntry,
} from './names-step';
import { PROFILES_SYSTEM, profilesRequest, profilesRewriteRequest } from './profiles-step';
import { applyReview, reviewGroups } from './review-step';
import { syntheticNames, syntheticText } from './step-context.testing';
import { SUMMARIES_SYSTEM, summariesRequest, summariesRewriteRequest } from './summaries-step';
import { ENGLISH_STORY_LEXICON, HUNGARIAN_STORY_LEXICON, SPANISH_STORY_LEXICON, storyLexicon, writingIn, type StoryLexicon } from './story-lexicon';
import { checkTies, findQuote, nameTokens, narratorFill, tiesCast } from './ties-step';

const es = SPANISH_STORY_LEXICON;
const hu = HUNGARIAN_STORY_LEXICON;

function entry(name: string, aliases: string[] = [], kind = 'character'): RawNameEntry {
  return { name, aliases, kind, what: '' };
}

describe('story lexicon', () => {
  it('picks the lexicon by language, English for any other', () => {
    expect(storyLexicon('es')).toBe(SPANISH_STORY_LEXICON);
    expect(storyLexicon('hu')).toBe(HUNGARIAN_STORY_LEXICON);
    expect(storyLexicon('fr')).toMatchObject({ language: 'fr', writeIn: 'French' });
    expect(storyLexicon('en')).toBe(ENGLISH_STORY_LEXICON);
    expect(storyLexicon('pt')).toBe(ENGLISH_STORY_LEXICON);
    expect(storyLexicon(null)).toBe(ENGLISH_STORY_LEXICON);
  });

  it('asks for Spanish before the answer shape and leaves English prompts alone', () => {
    expect(writingIn(LINES_SYSTEM, ENGLISH_STORY_LEXICON, 'every identity line')).toBe(LINES_SYSTEM);
    expect(linesRequest([]).system).toBe(LINES_SYSTEM);
    const spanish = linesRequest([], es).system;
    expect(spanish).toContain('Use the names exactly as given.\nWrite every identity line in Spanish.\nAnswer with JSON only');
  });

  describe('Spanish names checklist', () => {
    it('lists accented names, names after a title, and nothing a question or dialogue opens', () => {
      const text =
        '\u2014¿Dónde está Óscar? \u2014preguntó el Sr. Golfín.\n\n' +
        'Ángela miró a Óscar y a Teodoro Golfín. ¡Vamos! dijo ella.\n\n' +
        'Ud. no conoce a Nela, contestó Ángela.';
      const listed = nameCandidates(text, es);
      expect(listed).toEqual(expect.arrayContaining(['Óscar', 'Sr. Golfín', 'Teodoro Golfín', 'Nela', 'Ángela']));
      expect(listed).not.toContain('Dónde');
      expect(listed).not.toContain('Vamos');
      expect(listed).not.toContain('Ud');
    });

    it('reads English accents out of the checklist as before', () => {
      expect(nameCandidates('They met Óscar in town. Óscar smiled.')).not.toContain('Óscar');
    });
  });

  describe('Spanish narration', () => {
    const firstPerson =
      'Yo no sabía qué hacer. Mi padre me miró desde la puerta y yo bajé los ojos.\n' +
      '\u2014No te vayas \u2014me dijo él\u2014. Mañana será otro día.\n' +
      'Aquella noche no dormí. Pensé en mi madre y en mis hermanos, que me esperaban lejos.';
    const thirdPerson =
      'Ella no sabía qué hacer. Su padre la miró desde la puerta y ella bajó los ojos.\n' +
      '\u2014Yo no me voy, mi padre \u2014le dijo ella\u2014. Mañana será otro día, y mi vida es mía.\n' +
      'Aquella noche no durmió. Pensó en su madre y en sus hermanos, que le esperaban lejos.';

    it('tells first-person narration from dialogue in the first person', () => {
      expect(toldInFirstPerson(firstPerson, es)).toBe(true);
      expect(toldInFirstPerson(thirdPerson, es)).toBe(false);
    });
  });

  describe('Spanish names', () => {
    it('drops titles, articles and particles from a name own words', () => {
      expect(ownWords('Doña Perfecta', es)).toEqual(['perfecta']);
      expect(ownWords('Pablo de Penáguilas', es)).toEqual(['pablo', 'penaguilas']);
      expect(ownWords('el señor Golfín', es)).toEqual(['golfin']);
      expect(ownWords('Doña Perfecta')).toEqual(['doña', 'perfecta']);
    });

    it('drops role words, days and articles as entries', () => {
      const book = { title: 'Marianela', authors: ['Benito Pérez Galdós'] };
      expect(dropRoleNames([entry('Mamá'), entry('Abuela', ['Doña Ana'])], es).map((item) => item.name)).toEqual(['Doña Ana']);
      expect(
        bookFilter([entry('Lunes', [], 'event'), entry('La', [], 'place'), entry('Socartes', [], 'place')], book, es).map((item) => item.name),
      ).toEqual(['Socartes']);
      expect(isNumberOnly('Veintidós', es.numberOnly)).toBe(true);
      expect(isNumberOnly('Teodoro', es.numberOnly)).toBe(false);
    });

    it('compares names without their accents, keeping the ñ', () => {
      expect(ownWords('D. Cárlos Golfin', es)).toEqual(['carlos', 'golfin']);
      expect(ownWords('Lúcas', es)).toEqual(ownWords('Lucas', es));
      expect(ownWords('Peña', es)).toEqual(['peña']);
      expect(ownWords('Zoë Hart')).toEqual(['zoë', 'hart']);
    });

    it('lets the review join one person spelled with and without accents', () => {
      const text = syntheticText([['Cárlos Golfin dirigía las minas.'], ['Carlos Golfín volvió a casa.']]);
      const names = syntheticNames(text, { c1p1: [['Cárlos Golfin']], c2p1: [['Carlos Golfín']] });
      const merge = mergeNames(text.passages, names, es);
      const groups = reviewGroups([{ ids: merge.entities.map((entity) => entity.id) }], merge, text);
      const spanish = applyReview(groups, merge, text, es);
      expect(spanish.blocked).toEqual([]);
      expect(spanish.cast).toHaveLength(1);
      expect(applyReview(groups, merge, text).blocked.map((item) => item.reason)).toEqual(['another-person']);
    });

    it('keeps a title and surname alias only for the person with that surname', () => {
      const text = 'Teodoro Golfín llegó. El Sr. Golfín y el Sr. Centeno hablaron.';
      const [kept] = validateEntries([entry('Teodoro Golfín', ['Sr. Golfín', 'Sr. Centeno'])], text, es);
      expect(kept.aliases).toEqual(['Sr. Golfín']);
    });
  });

  describe('Spanish lines', () => {
    const names: LineNames = { later: [], visible: [], lexicon: es };

    it('refuses a hedge and "the narrator" in Spanish', () => {
      expect(lineProblem('Hermana o prima de Pablo', names)?.reason).toBe('hedged');
      expect(lineProblem('Amiga de la narradora', names)?.reason).toBe('narrator');
      expect(lineProblem('Hermana de Pablo, vive en Socartes', names)).toBeNull();
    });

    it('treats Spanish placeholders as no line', () => {
      expect(isPlaceholder('Ninguna', es)).toBe(true);
      expect(isPlaceholder('Desconocido.', es)).toBe(true);
      expect(isPlaceholder('Ninguna')).toBe(false);
    });
  });

  describe('Spanish ties', () => {
    it('reads accented names and leaves out titles and family words', () => {
      expect([...nameTokens(['Ángela', 'Doña Perfecta', 'tía Remedios'], es)]).toEqual(['ángela', 'perfecta', 'remedios']);
      expect([...nameTokens(['Ángela'])]).toEqual(['ngela']);
    });

    it('finds a quote whatever Spanish punctuation edges it', () => {
      const text = '\u2014¿Dónde está mi hermana? \u2014preguntó Pablo.';
      expect(findQuote('¿Dónde está mi hermana?', text, es)).not.toBeNull();
      expect(findQuote('«Dónde está mi hermana»', text, es)).not.toBeNull();
    });

    it('treats a possessive before a Spanish kin word as kinship', () => {
      expect(es.kinTitle.test('la tía Remedios llegó')).toBe(true);
      expect(es.possessiveKin.test('su tía Remedios')).toBe(true);
      expect(es.possessiveKin.test('la tía de Pablo')).toBe(true);
      expect(es.familyWords.test('es hermana de Pablo')).toBe(true);
      expect(es.elderTitle.aunt_or_uncle_of!.test('Tía Remedios')).toBe(true);
      expect(es.elderTitle.grandparent_of!.test('Abuela Ana')).toBe(true);
    });
  });

  it('asks for profiles and summaries in the book language, and leaves English prompts alone', () => {
    expect(profilesRequest('', []).system).toBe(PROFILES_SYSTEM);
    expect(summariesRequest('', null).system).toBe(SUMMARIES_SYSTEM);
    for (const [lexicon, language] of [
      [es, 'Spanish'],
      [hu, 'Hungarian'],
    ] as const) {
      expect(profilesRequest('', [], lexicon).system).toContain(`Write every profile in ${language}.\nAnswer with JSON only`);
      expect(profilesRewriteRequest([], lexicon).system).toContain(`Write every profile in ${language}.\nAnswer with JSON only`);
      expect(summariesRequest('', null, lexicon).system).toContain(`Write the summary in ${language}.\nAnswer with JSON only`);
      expect(summariesRewriteRequest('', '', lexicon).system).toContain(`Write the summary in ${language}.\nAnswer with JSON only`);
    }
  });

  describe('Hungarian prompts', () => {
    const book = { title: 'A Pál utcai fiúk', authors: ['Molnár Ferenc'] };

    it('asks for Hungarian lines and for names without their case endings', () => {
      expect(linesRequest([], hu).system).toContain('Write every identity line in Hungarian.\nAnswer with JSON only');
      expect(namesRequest(book, 'Boka a grundon állt.', hu).system).toContain('Write every name without its case ending');
      expect(namesRequest(book, 'Boka a grundon állt.').system).toBe(NAMES_SYSTEM);
    });
  });

  describe('Hungarian names checklist', () => {
    it('lists names after a dash or a low quote only mid-sentence, and never the polite Ön', () => {
      const text =
        '\u2013 Hol van Nemecsek? \u2013 kérdezte Boka János.\n\n' +
        'Geréb ránézett Nemecsekre. „Gyertek!” \u2013 kiáltotta Csónakos.\n\n' +
        'Ön nem ismeri Áts Ferit, felelte Geréb.';
      const listed = nameCandidates(text, hu);
      expect(listed).toEqual(expect.arrayContaining(['Nemecsek', 'Boka János', 'Csónakos', 'Áts Ferit', 'Geréb']));
      expect(listed).not.toContain('Hol');
      expect(listed).not.toContain('Gyertek');
      expect(listed).not.toContain('Ön');
    });
  });

  describe('Hungarian narration', () => {
    const firstPerson =
      'Nem tudtam, mit tegyek. Apám az ajtóból nézett rám, én pedig lesütöttem a szemem.\n' +
      '\u2013 Ne menj el \u2013 mondta nekem ő.\n' +
      'Aznap éjjel nem aludtam. Anyámra gondoltam, és a testvéreimre, akik messze vártak rám. Velem senki sem beszélt.';
    const thirdPerson =
      'Ő nem tudta, mit tegyen. Az apja az ajtóból nézett rá, ő pedig lesütötte a szemét.\n' +
      '\u2013 Én nem megyek el, nekem itt a helyem, velem maradsz \u2013 mondta neki.\n' +
      'Aznap éjjel nem aludt. Az anyjára gondolt, és a testvéreire, akik messze várták őt.';

    it('tells first-person narration from dialogue in the first person', () => {
      expect(toldInFirstPerson(firstPerson, hu)).toBe(true);
      expect(toldInFirstPerson(thirdPerson, hu)).toBe(false);
    });
  });

  describe('Hungarian names', () => {
    it('drops titles that follow the name, and reads "ö" for an old "ő"', () => {
      expect(ownWords('Rácz tanár úr', hu)).toEqual(['rácz']);
      expect(ownWords('Nemes főfelügyelő', hu)).toEqual(['nemes']);
      expect(ownWords('Mari néni', hu)).toEqual(['mari']);
      expect(ownWords('dr. Kovács', hu)).toEqual(['kovács']);
      expect(ownWords('Ernő', hu)).toEqual(ownWords('Ernö', hu));
      expect(ownWords('Ernõ', hu)).toEqual(ownWords('Ernő', hu));
      expect(ownWords('Mari néni')).toEqual(['mari', 'néni']);
    });

    it('drops role words, days, articles and numbers as entries', () => {
      const book = { title: 'A Pál utcai fiúk', authors: ['Molnár Ferenc'] };
      expect(dropRoleNames([entry('Nagyapa'), entry('Anyu', ['Kovácsné'])], hu).map((item) => item.name)).toEqual(['Kovácsné']);
      expect(
        bookFilter([entry('Hétfő', [], 'event'), entry('Az', [], 'place'), entry('Pest', [], 'place')], book, hu).map((item) => item.name),
      ).toEqual(['Pest']);
      expect(isNumberOnly('Huszonhárom', hu.numberOnly)).toBe(true);
      expect(isNumberOnly('Nemecsek', hu.numberOnly)).toBe(false);
    });

    it('keeps a name the passage prints only with an ending that lengthens it, and shows it as written', () => {
      const text = syntheticText([['Bokát mindenki szerette. Bokának volt a legtöbb barátja a grundon.']]);
      const answer = { narrator: null, entries: [entry('Boka')] };
      const book = { title: 'A Pál utcai fiúk', authors: ['Molnár Ferenc'] };
      expect(checkNames(answer, text.passages[0], book).entries).toEqual([]);
      const result = checkNames(answer, text.passages[0], book, hu);
      expect(result.entries.map((item) => item.at.Boka)).toEqual([{ passage: 'c1p1', offset: 0, text: 'Boká' }]);
      const merge = mergeNames(text.passages, new Map([['c1p1', result]]), hu);
      expect(merge.entities[0].names.map((name) => name.text)).toEqual(['Boka']);
    });
  });

  describe('Hungarian name order', () => {
    const words = (name: string) => ownWords(name, hu);
    const review = (chapters: string[], names: Record<string, [string][]>, lexicon: StoryLexicon, grouped?: string[] | string[][]) => {
      const text = syntheticText(chapters.map((chapter) => [chapter]));
      const merge = mergeNames(text.passages, syntheticNames(text, names), lexicon);
      const lists = !grouped
        ? [merge.entities.map((entity) => entity.name)]
        : typeof grouped[0] === 'string'
          ? [grouped as string[]]
          : (grouped as string[][]);
      const ids = (list: string[]) => merge.entities.filter((entity) => list.includes(entity.name)).map((entity) => entity.id);
      const groups = reviewGroups(
        lists.map((list) => ({ ids: ids(list) })),
        merge,
        text,
      );
      return applyReview(groups, merge, text, lexicon).blocked.map((item) => [merge.entities[item.id].name, item.reason]);
    };

    it('tells people apart by the words they do not share, whichever order the book writes them in', () => {
      expect(namesConflict(words('Boka János'), words('Boka Ferenc'), true)).toBe(true);
      expect(namesConflict(words('Sherlock Holmes'), words('Mycroft Holmes'), true)).toBe(true);
      expect(namesConflict(words('Nemecsek Ernő'), words('Ernő Nemecsek'), true)).toBe(false);
      expect(namesConflict(words('Boka János'), words('Boka'), true)).toBe(false);
      expect(namesConflict(words('Pat Smith'), words('Patrick Smith'), true)).toBe(false);
      expect(namesConflict(words('Boka János'), words('Boka Ferenc'))).toBe(false);
    });

    it('leaves names that share a word to the review: a nickname, a married surname or two relatives', () => {
      const chapters = ['Kőrössy Béla úszott.', 'Kőrössy Tyutyu nevetett.', 'Harmat Márta főzött.', 'Erőss Márta telefonált.'];
      const names = { c1p1: [['Kőrössy Béla']], c2p1: [['Kőrössy Tyutyu']], c3p1: [['Harmat Márta']], c4p1: [['Erőss Márta']] } as Record<
        string,
        [string][]
      >;
      const groups = [
        ['Kőrössy Béla', 'Kőrössy Tyutyu'],
        ['Harmat Márta', 'Erőss Márta'],
      ];
      expect(review(chapters, names, hu, groups)).toEqual([]);
      const bokas = { c1p1: [['Boka János']], c2p1: [['Boka Ferenc']] } as Record<string, [string][]>;
      expect(review(['Boka János a grundon állt.', 'Boka Ferenc hazament.'], bokas, hu)).toEqual([]);
    });

    it('keeps a surname two people share out of joins, at either end of their names', () => {
      const chapters = ['Boka János a grundon állt.', 'Boka Ferenc hazament.', 'Boka nevetett.'];
      const names = { c1p1: [['Boka János']], c2p1: [['Boka Ferenc']], c3p1: [['Boka']] } as Record<string, [string][]>;
      expect(review(chapters, names, hu, ['Boka János', 'Boka'])).toEqual([['Boka', 'shared-surname']]);
      expect(review(chapters, names, ENGLISH_STORY_LEXICON, ['Boka János', 'Boka'])).toEqual([]);
      const holmes = { c1p1: [['Sherlock Holmes']], c2p1: [['Mycroft Holmes']], c3p1: [['Holmes']] } as Record<string, [string][]>;
      expect(review(['Sherlock Holmes ült.', 'Mycroft Holmes jött.', 'Holmes nevetett.'], holmes, hu, ['Sherlock Holmes', 'Holmes'])).toEqual([
        ['Holmes', 'shared-surname'],
      ]);
    });

    it('counts a surname printed with "ő" and with "ö" as one when keeping it out of joins', () => {
      const chapters = ['Dőry János állt.', 'Döry Péter jött.', 'Dőry nevetett.'];
      const names = { c1p1: [['Dőry János']], c2p1: [['Döry Péter']], c3p1: [['Dőry']] } as Record<string, [string][]>;
      expect(review(chapters, names, hu, ['Dőry János', 'Dőry'])).toEqual([['Dőry', 'shared-surname']]);
    });

    it('reads each name in its own order in a book that mixes them', () => {
      const chapters = ['Nemes Albert belépett.', 'Thomas Beresford várt.', 'Albert leült. Nemes fáradt volt.', 'Beresford nevetett.'];
      const names = {
        c1p1: [['Nemes Albert']],
        c2p1: [['Thomas Beresford']],
        c3p1: [['Albert'], ['Nemes']],
        c4p1: [['Beresford']],
      } as Record<string, [string][]>;
      expect(namesConflict(words('Nemes Albert'), words('Thomas Beresford'), true)).toBe(true);
      expect(
        review(chapters, names, hu, [
          ['Nemes Albert', 'Albert', 'Nemes'],
          ['Thomas Beresford', 'Beresford'],
        ]),
      ).toEqual([]);
      expect(review(chapters, names, hu, ['Nemes Albert', 'Thomas Beresford', 'Albert', 'Beresford'])).toContainEqual([
        'Thomas Beresford',
        'another-person',
      ]);
    });

    it('keeps a title after the surname only for the person with that surname', () => {
      const text = 'Kovács Péter belépett. Kovács úr és Szabó úr beszélgettek.';
      const [kept] = validateEntries([entry('Kovács Péter', ['Kovács úr', 'Szabó úr'])], text, hu);
      expect(kept.aliases).toEqual(['Kovács úr']);
    });
  });

  describe('Hungarian lines', () => {
    const names: LineNames = { later: [], visible: [], lexicon: hu };

    it('refuses a hedge and "the narrator" in Hungarian', () => {
      expect(lineProblem('Boka barátja vagy testvére', names)?.reason).toBe('hedged');
      expect(lineProblem('Az elbeszélő barátja', names)?.reason).toBe('narrator');
      expect(lineProblem('Boka barátja, a grundon játszik', names)).toBeNull();
    });

    it('treats Hungarian placeholders as no line', () => {
      expect(isPlaceholder('Nincs adat', hu)).toBe(true);
      expect(isPlaceholder('Ismeretlen.', hu)).toBe(true);
      expect(isPlaceholder('Ismeretlen')).toBe(false);
    });

    it('catches a later name with a case ending', () => {
      const text = syntheticText([['Nemecsek a grundra ment.'], ['Boka várta a grundon.']]);
      const merge = mergeNames(text.passages, syntheticNames(text, { c1p1: [['Nemecsek']], c2p1: [['Boka']] }), hu);
      expect(namedLater('Nemecsek Bokának segít', laterNames(0, text, merge, hu))).toEqual(['Boka']);
      expect(namedLater('Nemecsek Bokának segít', laterNames(0, text, merge))).toEqual([]);
    });

    it('blocks an exact later name even when it looks like a case ending on a visible name', () => {
      const text = syntheticText([['Moldova megérkezett.'], ['Moldován követte.']]);
      const merge = mergeNames(text.passages, syntheticNames(text, { c1p1: [['Moldova']], c2p1: [['Moldován']] }), hu);
      const names = laterNames(0, text, merge, hu);
      expect(namedLater('Moldován megérkezett.', names)).toEqual(['Moldován']);
      expect(namedLater('Moldova megérkezett.', names)).toEqual([]);
      expect(namedLater('Moldovának segít.', names)).toEqual([]);
      expect(namedLater('Moldovának Moldován segít.', names)).toEqual(['Moldován']);
      expect(namedLater('Moldovánnak segít.', names)).toEqual(['Moldován']);
      expect(namedLater('Moldovánt látta.', names)).toEqual(['Moldován']);
      expect(namedLater('Moldovánhoz ment.', names)).toEqual(['Moldován']);
      expect(namedLater('Moldovával ment, Moldovánál maradt.', names)).toEqual([]);
    });

    it('reads only the endings a name takes', () => {
      const reads = (name: string, word: string) => namePattern(name, hu.nameInflection, 'u').test(word);
      for (const word of ['Kunt', 'Kunnak', 'Kunnal', 'Kunná', 'Kunon', 'Kunhoz', 'Kuné', 'Kunék', 'Kunéknál', 'Kunékkal']) {
        expect(reads('Kun', word), word).toBe(true);
      }
      for (const word of ['Bokát', 'Bokának', 'Bokán', 'Bokával', 'Bokáé', 'Bokáékkal', 'Bokaként', 'Boka-t']) {
        expect(reads('Boka', word), word).toBe(true);
      }
      expect(reads('Kovács', 'Kováccsal')).toBe(true);
      expect(reads('Bernadett', 'Bernadettel')).toBe(true);
      expect(reads('Görgey', 'Görgeyvel')).toBe(true);
      for (const [name, word] of [
        ['Rácz', 'Ráczcal'],
        ['Madách', 'Madáchcsal'],
        ['Kossuth', 'Kossuthtal'],
        ['Félix', 'Félixszel'],
      ]) {
        expect(reads(name, word), word).toBe(true);
      }
      expect(reads('Ági', 'Ágival')).toBe(true);
      expect(reads('Ernő', 'Ernőtõl')).toBe(true);
      for (const [name, word] of [
        ['Kun', 'Kunság'],
        ['Kun', 'Kunn'],
        ['Boka', 'Bokanak'],
        ['Boka', 'Bokáknak'],
        ['Moldova', 'Moldovánnak'],
        ['Moldován', 'Moldovának'],
        ['Kelet', 'Keleti'],
      ]) {
        expect(reads(name, word), word).toBe(false);
      }
    });

    it('keeps the name the model wrote with its case ending for the passage’s ties and narrator', () => {
      const me = 'Én mentem tovább. Nekem fájt a lábam, és én leültem.';
      const text = syntheticText([['Kun Boka mellett állt.'], [`${me} Kunt senki sem látta.`, `${me} Boka várt.`]]);
      const names = syntheticNames(text, { c1p1: [['Kun'], ['Boka']], c2p1: [['Kunt']], c2p2: [['Boka']] }, { c2p1: 'Kunt' });
      const merge = mergeNames(text.passages, names, hu);
      const kun = merge.placement.c1p1.kun;
      expect(merge.placement.c2p1.kunt).toBe(kun);
      expect(merge.entities[kun]).toMatchObject({ name: 'Kun', narrated: 1 });
      expect(merge.entities[kun].names.map((name) => name.key)).toEqual(['kun']);
      expect(narratorFill(text.passages, names, merge, applyReview([], merge, text), hu).get('c2p2')).toMatchObject({ name: 'Kun' });
    });

    it('folds a name the model gave with its case ending into the bare name, wherever the bare name comes first', () => {
      const text = syntheticText([
        ['Azt a rohadék Kunt elő kell keríteni. Vettem egy Sport/Embert.'],
        ['Kun megszökött. A Sport/Ember címlapján volt. Moldován és Moldova.'],
      ]);
      const names = syntheticNames(text, {
        c1p1: [['Kunt'], ['Sport/Embert', [], 'object']],
        c2p1: [['Kun'], ['Sport/Ember', [], 'group'], ['Moldován'], ['Moldova', [], 'place']],
      });
      const merged = (lexicon: StoryLexicon) => mergeNames(text.passages, names, lexicon).entities.map((entity) => entity.name);
      expect(merged(hu)).toEqual(['Kun', 'Sport/Ember', 'Moldován', 'Moldova']);
      expect(merged(ENGLISH_STORY_LEXICON)).toEqual(['Kunt', 'Sport/Embert', 'Kun', 'Sport/Ember', 'Moldován', 'Moldova']);
      expect(mergeNames(text.passages, names, hu).entities[0].names.map((name) => name.text)).toEqual(['Kun']);
    });

    it('keeps two names a passage lists side by side as two people, whatever else folds into them', () => {
      const text = syntheticText([['Bernadet és Bernadett ment.'], ['Bernadett jött.']]);
      const names = syntheticNames(text, { c1p1: [['Bernadet'], ['Bernadett']], c2p1: [['Bernadett']] });
      const merge = mergeNames(text.passages, names, hu);
      expect(merge.entities.map((entity) => entity.name)).toEqual(['Bernadet', 'Bernadett']);
      expect(merge.placement.c2p1.bernadett).toBe(1);
    });

    it('folds a name with a doubled consonant and its ending into the bare name the book knows', () => {
      const text = syntheticText([['Bernadett ment.'], ['Bernadettel ment.']]);
      const names = syntheticNames(text, { c1p1: [['Bernadett']], c2p1: [['Bernadettel']] });
      const merge = mergeNames(text.passages, names, hu);
      expect(merge.entities.map((entity) => entity.name)).toEqual(['Bernadett']);
      expect(merge.placement.c2p1.bernadettel).toBe(0);
    });

    it('applies the stricter merge rules only where names come in either order', () => {
      const alias = (lexicon: StoryLexicon, chapters: string[][], answer: Record<string, [string, string[]?][]>) => {
        const text = syntheticText(chapters);
        const merge = mergeNames(text.passages, syntheticNames(text, answer), lexicon);
        return merge.entities.find((entity) => entity.name === 'Sir Francis Drake')!.names.map((name) => name.text);
      };
      const inside = [['Simon Drake greeted. Drake smiled.'], ['Sir Francis Drake was a pirate. Mr. Drake listened.']];
      const insideNames = { c1p1: [['Simon Drake', ['Drake']]], c2p1: [['Sir Francis Drake', ['Drake']], ['Mr. Drake']] } as Record<
        string,
        [string, string[]?][]
      >;
      const alone = [['Drake greeted.'], ['Sir Francis Drake silver was discussed.', 'Sir Francis Drake maps were discussed. Drake turned away.']];
      const aloneNames = { c1p1: [['Drake']], c2p1: [['Sir Francis Drake']], c2p2: [['Sir Francis Drake', ['Drake']]] } as Record<
        string,
        [string, string[]?][]
      >;
      for (const lexicon of [ENGLISH_STORY_LEXICON, es]) {
        expect(alias(lexicon, inside, insideNames)).toEqual(['Sir Francis Drake', 'Drake']);
        expect(alias(lexicon, alone, aloneNames)).toEqual(['Sir Francis Drake', 'Drake']);
      }
      expect(alias(hu, inside, insideNames)).toEqual(['Sir Francis Drake']);
      expect(alias(hu, alone, aloneNames)).toEqual(['Sir Francis Drake']);
    });

    it('reads a line that opens with an em dash as dialogue', () => {
      expect('\u2014 Hol van a húgom?'.match(hu.dialogue)).not.toBeNull();
      expect(hu.sentenceStart.test('Boka megállt. \u2014')).toBe(true);
    });

    it('reads the bare forms an inflected name could stand for, without plurals or a bare -n', () => {
      expect(hu.caseStems('Bokát')).toEqual(['Boká', 'Boka']);
      expect(hu.caseStems('Keletről')).toEqual(['Kelet']);
      expect(hu.caseStems('Kunnal')).toEqual(['Kun', 'Kunn']);
      expect(hu.caseStems('Bernadettel')).toEqual(['Bernadet', 'Bernadett']);
      expect(hu.caseStems('Radomirék')).toEqual([]);
      expect(hu.caseStems('Moldován')).toEqual([]);
      expect(ENGLISH_STORY_LEXICON.caseStems('Bokát')).toEqual([]);
      expect(hu.caseStems('Drake-kel')).toEqual(['Drake']);
      expect(hu.caseStems('Drake-et')).toContain('Drake');
    });

    it('reads a hyphenated case ending as the name, and a hyphenated compound as another word', () => {
      const found = (text: string) => namePattern('Drake', hu.nameInflection, 'u').exec(text)?.[0] ?? null;
      for (const text of ['Drake-et', 'Drake-kel', 'Drake-re', 'Drake-nek', 'Drake-é', 'Drake-éknél']) expect(found(text)).toBe(text);
      for (const text of ['Drake-birtok', 'Drake-kincs', 'Drake-birtokra']) expect(found(text)).toBeNull();
      expect(found('Drake.')).toBe('Drake');
    });

    it('keeps a titled surname with the person called that, not the namesake seen last', () => {
      const text = syntheticText([
        ['Simon Drake a szomszéd. Mr. Drake köszönt.'],
        ['Gwendolyn Sir Francis Drake ezüstjéről beszélt.', 'Mr. Drake azonosította a holttestet.'],
      ]);
      const owner = (c1p1: [string, string[]?][]) => {
        const merge = mergeNames(text.passages, syntheticNames(text, { c1p1, c2p1: [['Sir Francis Drake']], c2p2: [['Mr. Drake']] }), hu);
        return merge.entities[merge.placement.c2p2['mr drake']].name;
      };
      expect(owner([['Simon Drake', ['Mr. Drake']]])).toBe('Simon Drake');
      expect(owner([['Simon Drake'], ['Mr. Drake']])).toBe('Mr. Drake');
    });

    it("keeps another person's name off an entry that holds it only inside a longer name", () => {
      const merged = (second: string) => {
        const text = syntheticText([['Simon Drake köszönt. Drake mosolygott.'], [second]]);
        const names = syntheticNames(text, { c1p1: [['Simon Drake', ['Drake']]], c2p1: [['Sir Francis Drake', ['Drake']], ['Mr. Drake']] });
        const merge = mergeNames(text.passages, names, hu);
        return merge.entities.find((entity) => entity.name === 'Sir Francis Drake')!.names.map((name) => name.text);
      };
      expect(merged('Sir Francis Drake kalóz volt. Mr. Drake hallgatta.')).toEqual(['Sir Francis Drake']);
      expect(merged('Sir Francis Drake kalóz volt. Drake hajója elsüllyedt. Mr. Drake hallgatta.')).toEqual(['Sir Francis Drake', 'Drake']);
    });

    it('keeps a one-word name with the person who already goes by it', () => {
      const text = syntheticText([
        ['Drake köszönt.'],
        ['Sir Francis Drake ezüstjéről beszéltek.', 'Sir Francis Drake térképéről beszéltek. Drake elfordult.'],
      ]);
      const names = syntheticNames(text, {
        c1p1: [['Drake']],
        c2p1: [['Sir Francis Drake']],
        c2p2: [['Sir Francis Drake', ['Drake']]],
      });
      const merge = mergeNames(text.passages, names, hu);
      expect(merge.entities.map((entity) => [entity.name, entity.names.map((name) => name.text)])).toEqual([
        ['Drake', ['Drake']],
        ['Sir Francis Drake', ['Sir Francis Drake']],
      ]);
    });
  });

  describe('Hungarian ties', () => {
    it('finds both sides of a tie when the quote names them only with case endings', () => {
      const text = 'Bokát és Nemecseket mindenki ismerte a grundon.';
      const book = syntheticText([[text]]);
      const found = checkNames(
        { narrator: null, entries: [entry('Nemecsek'), entry('Boka')] },
        book.passages[0],
        { title: 'A Pál utcai fiúk', authors: [] },
        hu,
      );
      const names = new Map([['c1p1', found]]);
      const merge = mergeNames(book.passages, names, hu);
      const relation = { a: 'Nemecsek', type: 'friend_of', b: 'Boka', quote: 'Bokát és Nemecseket mindenki ismerte' };
      const check = (lexicon: StoryLexicon) =>
        checkTies([relation], book.passages[0], tiesCast(names.get('c1p1')!, text, undefined, lexicon), merge.placement.c1p1);
      expect(check(hu).kept.map((item) => item.evidence)).toEqual(['quote']);
      expect(check(ENGLISH_STORY_LEXICON).dropped.map((item) => item.reason)).toEqual(['a side is not named near the quote']);
    });

    it('finds a quote edged by Hungarian quote marks', () => {
      const text = '»Hol van a húgom?« \u2013 kérdezte Boka.';
      expect(findQuote('„Hol van a húgom?”', text, hu)).not.toBeNull();
    });

    it('reads a kin word after the name as a title and one with a possessive ending as kinship', () => {
      expect(hu.kinTitle.test('Mari néni megérkezett')).toBe(true);
      for (const quote of ['Mari nénivel sétált', 'Mari nénit látta', 'Pali bácsinak adta', 'Pali bácsival ment', 'Mari nagynénihez ment']) {
        expect(hu.kinTitle.test(quote), quote).toBe(true);
      }
      expect(hu.kinTitle.test('Mari nagynénje megérkezett')).toBe(false);
      expect(hu.possessiveKin.test('Pali nagynénje')).toBe(true);
      expect(hu.possessiveKin.test('a nagyapám')).toBe(true);
      expect(hu.possessiveKin.test('nagyapa')).toBe(false);
      expect(hu.familyWords.test('Boka apja volt')).toBe(true);
      for (const word of [
        'apját',
        'apjának',
        'apjával',
        'apjától',
        'anyját',
        'anyjával',
        'anyjához',
        'apámmal',
        'anyámnak',
        'apáék',
        'anyának',
        'apukám',
      ]) {
        expect(hu.familyWords.test(`Boka ${word} volt`), word).toBe(true);
      }
      for (const word of ['apály', 'apáca', 'anyag', 'apró']) expect(hu.familyWords.test(`Boka ${word} volt`), word).toBe(false);
      expect(hu.familyWords.test('a grundon játszottak')).toBe(false);
      expect(hu.elderTitle.aunt_or_uncle_of!.test('Mari néni')).toBe(true);
      expect(hu.elderTitle.aunt_or_uncle_of!.test('Nemecsek')).toBe(false);
      expect(hu.elderTitle.grandparent_of!.test('Nagyapa')).toBe(true);
    });

    it('drops a family tie that rests only on a respect title with a case ending', () => {
      const text = 'Mari nénivel és Palival a kertben sétáltam.';
      const book = syntheticText([[text]]);
      const found = checkNames(
        { narrator: null, entries: [entry('Mari néni'), entry('Pali')] },
        book.passages[0],
        { title: 'A Pál utcai fiúk', authors: [] },
        hu,
      );
      const names = new Map([['c1p1', found]]);
      const merge = mergeNames(book.passages, names, hu);
      const relation = { a: 'Mari néni', type: 'aunt_or_uncle_of', b: 'Pali', quote: text };
      const result = checkTies([relation], book.passages[0], tiesCast(found, text, undefined, hu), merge.placement.c1p1);
      expect(result.dropped.map((item) => item.reason)).toEqual(['family only by a title']);
    });

    it('keeps a family tie whose quote adds an inflected kin word to a respect title', () => {
      const text = 'Pali Mari nénivel, az anyjával sétált.';
      const book = syntheticText([[text]]);
      const found = checkNames(
        { narrator: null, entries: [entry('Mari néni'), entry('Pali')] },
        book.passages[0],
        { title: 'A Pál utcai fiúk', authors: [] },
        hu,
      );
      const names = new Map([['c1p1', found]]);
      const merge = mergeNames(book.passages, names, hu);
      const relation = { a: 'Mari néni', type: 'parent_of', b: 'Pali', quote: text };
      const result = checkTies([relation], book.passages[0], tiesCast(found, text, undefined, hu), merge.placement.c1p1);
      expect(result.dropped).toEqual([]);
      expect(result.kept).toHaveLength(1);
    });
  });
});

describe('French Story Guides', () => {
  const fr = storyLexicon('fr');

  it('keeps printed titles, particles and compounds in its checklist and filters standalone titles and pronouns', () => {
    const source = 'M. Caron voit Mme Léger et Mlle Dupré. La Dre Marie-José de La Roche répond au Dr Noël.';
    expect(nameCandidates(source, fr)).toEqual(
      expect.arrayContaining(['M. Caron', 'Mme Léger', 'Mlle Dupré', 'La Dre Marie-José de La Roche', 'Dr Noël']),
    );
    expect(ownWords('Mme Anne d’Orme', fr)).toEqual(['anne', "d'orme"]);
    expect(ownWords('Dre Anna Le Fer', fr)).toEqual(['anna', 'le', 'fer']);
    expect(dropRoleNames([entry('M.'), entry('Dre'), entry('Elle'), entry('La greffière')], fr)).toEqual([]);
  });

  it('excludes quoted speech from narration and retains French first-person narration', () => {
    const dialogue = '« Je vois la mer, moi », dit Hélène.\n\u2014 J’ai peur, ajouta Joël.\n\u2013 Je ferme la porte, dit Hélène.';
    expect(toldInFirstPerson(dialogue, fr)).toBe(false);
    expect(toldInFirstPerson('J’ai gardé le mot. Je le rapporte chez moi et ma sœur attend.', fr)).toBe(true);
  });

  it('requests French identity, profile and summary prose even for a chapter with English dialogue', () => {
    expect(linesRequest([], fr).system).toContain('Write every identity line in French.');
    expect(profilesRequest('« Wait for me », dit Zoé.', [], fr).system).toContain(' in French.');
    expect(profilesRewriteRequest([], fr).system).toContain(' in French.');
    const summary = summariesRequest('« Wait for me », dit Zoé.', null, fr);
    expect(summary.system).toContain(' in French.');
    expect(summary.user).toContain('« Wait for me », dit Zoé.');
    expect(summariesRewriteRequest('Zoé attend au quai.', 'Too early', fr).system).toContain(' in French.');
    expect(lineProblem('Amie ou cousine de Zoé', { visible: [], later: [], lexicon: fr })?.reason).toBe('hedged');
    expect(lineProblem('Amie de la narratrice', { visible: [], later: [], lexicon: fr })?.reason).toBe('narrator');
    expect(isPlaceholder('Non précisée.', fr)).toBe(true);
  });
});
