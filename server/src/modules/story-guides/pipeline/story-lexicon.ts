import type { StoryGuideTieType } from '@bookorbit/types';

import { FAMILY_AND_ROLE_WORDS, HONORIFICS, HONORIFIC_ONLY, NAME_PREFIX_WORDS, NUMBER_ONLY, TITLES, WORD_CHAR, WORD_EDGE } from './name-text';

/**
 * The words and patterns the story guide's code checks read, by the book's language. English is
 * what every check was tuned on and stays exactly as it was. Another language keeps the English
 * words, since translations keep "Mr. Holmes" and the like, adds its own, and swaps the patterns
 * that only fit English text.
 */
export interface StoryLexicon {
  language: string;
  /** The language's English name for a prompt ("Spanish"); null for English, whose prompts say nothing. */
  writeIn: string | null;
  titles: ReadonlySet<string>;
  namePrefixWords: ReadonlySet<string>;
  surnameParticles?: ReadonlySet<string>;
  honorificOnly: ReadonlySet<string>;
  honorifics: ReadonlySet<string>;
  familyAndRoleWords: ReadonlySet<string>;
  /** Pronouns: never a name, so never an alias ("He", "Them"). */
  pronouns: ReadonlySet<string>;
  /** A name made only of these is never a person ("Mom", "the Doctor"), unless it has another name. */
  roleOnly: ReadonlySet<string>;
  calendar: ReadonlySet<string>;
  /** A non-character entry named only by these is dropped ("The", "And"). */
  connectives: ReadonlySet<string>;
  numberOnly: RegExp;
  /** "House X": the words that make a group a house. */
  houseWords: readonly string[];
  /** The names checklist: capitalised runs, sentence starts, everyday words, and runs that are never names. */
  run: RegExp;
  strongNameRun?: RegExp;
  sentenceStart: RegExp;
  lowerWord: RegExp;
  pronounRuns: ReadonlySet<string>;
  /** First-person narration: dialogue to leave out, then first- and third-person pronouns. */
  dialogue: RegExp;
  firstPerson: RegExp;
  thirdPerson: RegExp;
  /** Words that say in the text that one name is another ("known as", "née"), for the review's joins. */
  aliasCue: RegExp;
  /** Lines, profiles and summaries. */
  narrator: RegExp;
  hedge: RegExp;
  placeholder: RegExp;
  /** Ties. */
  kinTitle: RegExp;
  familyWords: RegExp;
  possessiveKin: RegExp;
  elderTitle: Partial<Record<StoryGuideTieType, RegExp>>;
  tieStop: ReadonlySet<string>;
  firstPersonWords: readonly string[];
  nameToken: RegExp;
  quoteEdgeChars: string;
  /**
   * A name word as names are compared: Spanish spells one name with and without its accents ("Cárlos", "Carlos"),
   * older Hungarian typesetting prints "Ernő" as "Ernö".
   */
  nameFold: (word: string) => string;
  canonicalNameMatches?: boolean;
  /**
   * For a language whose names take case endings in the text: a regex source for an already escaped
   * name with the endings it can carry ("Boka", "Bokát"). Null where names stand as they are.
   */
  nameInflection: ((escapedName: string) => string) | null;
  /**
   * The bare forms an inflected name could stand for, for a language whose names take case endings
   * ("Bokát" could be "Boka", "Kunt" could be "Kun"). Empty where names stand as they are.
   */
  caseStems: (name: string) => string[];
  /** A rule the names prompt adds for the language; null for none. */
  namesRule: string | null;
  /**
   * Whether a book's names come in either order: Hungarian writes its own family name first ("Boka
   * János") and keeps the original order for translated ones ("Sherlock Holmes").
   */
  eitherNameOrder: boolean;
}

function anyCase(word: string): string {
  return [...word].map((char) => `[${char}${char.toUpperCase()}]`).join('');
}

function words(list: string): string[] {
  return list.split(/\s+/u).filter(Boolean);
}

const EN_KIN_WORDS = words('aunt aunty auntie uncle cousin gran granny grandma grandpa nan nana');
const EN_FAMILY =
  `father|mother|fathers|mothers|parents?|son|sons|daughters?|child|children|kids?|brothers?|sisters?|siblings?|` +
  `twins?|aunt|aunts|aunty|auntie|uncles?|nieces?|nephews?|cousins?|wife|wives|husbands?|married|marry|marriage|wed|` +
  `wedded|wedding|widow|widower|betrothed|betrothal|engaged|engagement|fianc[eé]e?|bride|groom|promised|` +
  `grand${WORD_CHAR}*|great-${WORD_CHAR}+|step${WORD_CHAR}+|half-${WORD_CHAR}+|${WORD_CHAR}+-in-law|mum|mom|mommy|mummy|dad|daddy|da|ma|pa|papa|mama|family|` +
  `kin|kinsman|kinswoman|related|relatives?|relation|heir|firstborn|eldest|youngest`;
const EN_POSSESSIVE_KIN =
  `${WORD_EDGE}(?:his|her|my|your|their|our|${WORD_CHAR}+'s)\\s+(?:great[- ]|grand[- ]?)*(?:aunt|aunty|auntie|` +
  `uncle|cousin|gran|granny|grandma|grandpa|grandmother|grandfather|nan|nana)${WORD_EDGE}`;
const EN_AUNT_OR_UNCLE = '(?:great[- ])*(?:aunt|aunty|auntie|uncle)';
const EN_GRANDPARENT = '(?:great[- ])*(?:gran|granny|grandma|grandpa|grandmother|grandfather|nan|nana)';
const EN_FIRST_PERSON_WORDS = ['i', 'my', 'me', 'mine', 'myself', "i'm", "i've", "i'd", "i'll"];
const EN_HONORIFIC_PREFIX = 'Mr|Mrs|Ms|Dr|St';
// Dashes as escapes: the source holds no em dash characters.
const EN_QUOTE_EDGE_CHARS = '"\'.,;:!?…\u2014\u2013-()';

const EN_PRONOUNS = new Set(
  words(
    'i me my mine myself we us our ours ourselves you your yours yourself yourselves he him his himself she her hers herself ' +
      'it its itself they them their theirs themselves who whom whose this that these those',
  ),
);

const EN_ALIAS_CUE =
  'known as|also called|so called|whom \\w+ called|who (?:was|is) called|nicknamed|n[ée]e|alias|aka|a\\.k\\.a|formerly|better known|now called|now known|otherwise known';
const ES_ALIAS_CUE =
  'conocid[oa]s? (?:como|por)|tambi[ée]n conocid[oa]|llamad[oa]s?|apodad[oa]s?|alias|nacid[oa]|antes (?:llamad|conocid)[oa]|a quien(?:es)? llamab[a-z]*';

const EN_ROLE_ONLY = new Set([...FAMILY_AND_ROLE_WORDS, ...words('mommy daddy mummy granny gran nana grandmother grandfather auntie the my old')]);
const EN_CALENDAR = new Set(
  words(
    'monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december',
  ),
);

function capitalRun(prefixes: string, capital: string): RegExp {
  const prefix = `(?:(?:${prefixes})\\. )?`;
  const word = `${capital}[\\p{L}\\p{N}_’'-]*`;
  return new RegExp(`${prefix}${word}(?: ${prefix}${word})*`, 'gu');
}

export const ENGLISH_STORY_LEXICON: StoryLexicon = {
  language: 'en',
  writeIn: null,
  titles: TITLES,
  namePrefixWords: NAME_PREFIX_WORDS,
  honorificOnly: HONORIFIC_ONLY,
  honorifics: HONORIFICS,
  familyAndRoleWords: FAMILY_AND_ROLE_WORDS,
  pronouns: EN_PRONOUNS,
  roleOnly: EN_ROLE_ONLY,
  calendar: EN_CALENDAR,
  connectives: new Set(['the', 'and']),
  numberOnly: NUMBER_ONLY,
  houseWords: ['house'],
  run: capitalRun(EN_HONORIFIC_PREFIX, '[A-Z]'),
  sentenceStart: /(?:^|[.!?…]["”’]?\s+|["“]\s*)\n?$/u,
  lowerWord: new RegExp(`(?<!${WORD_CHAR})[a-z][\\p{L}\\p{N}_’'-]*`, 'gu'),
  pronounRuns: new Set(['I', 'I’m', 'I’ve', 'I’ll', 'I’d', 'Mr', 'Mrs']),
  dialogue: /“[^”]*”|"[^"\n]*"/gu,
  firstPerson: new RegExp(
    `${WORD_EDGE}I${WORD_EDGE}|${WORD_EDGE}I[’'](?:m|d|ll|ve)${WORD_EDGE}|${WORD_EDGE}(?:[Mm]e|[Mm]y|[Mm]ine|[Mm]yself)${WORD_EDGE}`,
    'gu',
  ),
  thirdPerson: new RegExp(`${WORD_EDGE}(?:he|she|him|her|his|hers|himself|herself)${WORD_EDGE}`, 'giu'),
  aliasCue: new RegExp(`${WORD_EDGE}(?:${EN_ALIAS_CUE})${WORD_EDGE}`, 'iu'),
  narrator: new RegExp(`${WORD_EDGE}the narrator${WORD_EDGE}`, 'iu'),
  hedge: new RegExp(`${WORD_EDGE}or${WORD_EDGE}`, 'iu'),
  placeholder: /^(?:none|unknown|n\/?a|no (?:identity )?line|not (?:stated|known))$/iu,
  kinTitle: new RegExp(`${WORD_EDGE}(?:${EN_KIN_WORDS.map(anyCase).join('|')})\\s+[A-Z]`, 'u'),
  familyWords: new RegExp(`${WORD_EDGE}(?:${EN_FAMILY})${WORD_EDGE}`, 'iu'),
  possessiveKin: new RegExp(EN_POSSESSIVE_KIN, 'iu'),
  elderTitle: {
    aunt_or_uncle_of: new RegExp(`^${EN_AUNT_OR_UNCLE}${WORD_EDGE}`, 'iu'),
    grandparent_of: new RegExp(`^${EN_GRANDPARENT}${WORD_EDGE}`, 'iu'),
  },
  tieStop: new Set([...HONORIFICS, ...FAMILY_AND_ROLE_WORDS, 'the', 'of', 'and', 'mr', 'mrs', 'ms', 'miss']),
  firstPersonWords: EN_FIRST_PERSON_WORDS,
  nameToken: /[A-Za-z][\p{L}\p{N}_']*/gu,
  quoteEdgeChars: EN_QUOTE_EDGE_CHARS,
  nameFold: (word) => word,
  nameInflection: null,
  caseStems: () => [],
  namesRule: null,
  eitherNameOrder: false,
};

// Spanish. Words are given with and without accents, since older texts and OCR drop them.
const ES_TITLES = words(
  'señor señora señorita senor senora senorita sr sra srta don doña dona dña dª d fray sor san santo santa rey reina ' +
    'príncipe principe princesa infante infanta duque duquesa marqués marques marquesa conde condesa barón baron baronesa ' +
    'vizconde vizcondesa capitán capitan coronel general comandante teniente padre madre hermano hermana tío tio tía tia ' +
    'primo prima abuelo abuela maestro maestra amo ama doctor doctora dr dra casa el la los las de del y joven viejo vieja gran',
);
const ES_NAME_PREFIX_WORDS = words(
  'detective inspector inspectora comisario comisaria agente oficial sargento cabo juez jueza alcalde alcaldesa presidente ' +
    'presidenta senador senadora ministro ministra profesor profesora doctor doctora enfermero enfermera reverendo cura ' +
    'párroco parroco obispo arzobispo cardenal emperador emperatriz jefe jefa licenciado abogado notario médico medico ' +
    'nuestro nuestra mi pequeño pequeña pequeno pequena',
);
const ES_HONORIFIC_ONLY = words(
  'majestad alteza excelencia señoría señoria usía usia vuecencia merced vuesa vuestra vuestro su sus usted ustedes ' +
    'ilustrísima ilustrisima eminencia santidad reverencia guardia guardias',
);
const ES_HONORIFICS = words(
  'señor señora señorita senor senora senorita sr sra srta don doña dona dña d dr dra doctor doctora profesor profesora tío tía tio tia',
);
const ES_FAMILY_AND_ROLE_WORDS = words(
  'padre madre papá mamá papaíto mamaíta abuelo abuela abuelito abuelita tío tía tio tia hijo hija hermano hermana ' +
    'señor señora señorita senor senora rey reina príncipe principe princesa general coronel doctor doctora capitán capitan ' +
    'maestro maestra amo ama profesor profesora',
);
const ES_ROLE_ONLY = words('mami papi nana yaya yayo el la mi viejo vieja');
const ES_CALENDAR = words(
  'lunes martes miércoles miercoles jueves viernes sábado sabado domingo enero febrero marzo abril mayo junio julio ' +
    'agosto septiembre setiembre octubre noviembre diciembre',
);
const ES_NUMBER_WORDS =
  'cero|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieciséis|dieciseis|' +
  'diecisiete|dieciocho|diecinueve|veinte|veintiuno|veintidós|veintidos|veintitrés|veintitres|treinta|cuarenta|cincuenta|' +
  'sesenta|setenta|ochenta|noventa|cien|ciento|doscientos|trescientos|cuatrocientos|quinientos|mil';
const ES_KIN_WORDS = words('tío tía tio tia primo prima abuelo abuela abuelito abuelita yayo yaya');
const ES_FAMILY =
  `padres?|madres?|hij[oa]s?|herman[oa]s?|hermanastr[oa]s?|t[ií][oa]s?|sobrin[oa]s?|prim[oa]s?|espos[oa]s?|maridos?|mujer|` +
  `casad[oa]s?|casar${WORD_CHAR}*|cas[oó]|bodas?|matrimonios?|viud[oa]s?|prometid[oa]s?|novi[oa]s?|compromiso|` +
  `abuel${WORD_CHAR}*|bisabuel${WORD_CHAR}*|niet[oa]s?|biznie${WORD_CHAR}*|suegr[oa]s?|cuñad[oa]s?|cunad[oa]s?|yernos?|nueras?|` +
  `padrastros?|madrastras?|hijastr[oa]s?|pap[aá]|mam[aá]|familias?|familiar(?:es)?|parientes?|parentesco|emparentad[oa]s?|` +
  `herederos?|herederas?|primog[eé]nit[oa]s?|mayor|menor|gemel[oa]s?|melliz[oa]s?|hu[eé]rfan[oa]s?|linaje|sangre`;
const ES_KIN = '(?:t[ií][oa]s?|prim[oa]s?|abuel[oa]s?|abuelit[oa]s?|yay[oa]s?)';
const ES_POSSESSIVE_KIN = `${WORD_EDGE}(?:su|sus|mi|mis|tu|tus|nuestr[oa]s?|vuestr[oa]s?)\\s+${ES_KIN}${WORD_EDGE}|${WORD_EDGE}${ES_KIN}\\s+del?${WORD_EDGE}`;
const ES_FIRST_PERSON_WORDS = ['yo', 'me', 'mi', 'mí', 'mis', 'conmigo', 'mío', 'mía', 'míos', 'mías'];

function union(english: ReadonlySet<string>, more: readonly string[]): ReadonlySet<string> {
  return new Set([...english, ...more]);
}

const ES_TITLE_SET = union(TITLES, ES_TITLES);
const ES_HONORIFIC_SET = union(HONORIFICS, ES_HONORIFICS);
const ES_FAMILY_SET = union(FAMILY_AND_ROLE_WORDS, ES_FAMILY_AND_ROLE_WORDS);

export const SPANISH_STORY_LEXICON: StoryLexicon = {
  language: 'es',
  writeIn: 'Spanish',
  titles: ES_TITLE_SET,
  namePrefixWords: union(NAME_PREFIX_WORDS, ES_NAME_PREFIX_WORDS),
  honorificOnly: union(HONORIFIC_ONLY, ES_HONORIFIC_ONLY),
  honorifics: ES_HONORIFIC_SET,
  familyAndRoleWords: ES_FAMILY_SET,
  pronouns: union(EN_PRONOUNS, words('él el ella ellos ellas nosotros nosotras vosotros vosotras usted ustedes yo tú')),
  roleOnly: union(EN_ROLE_ONLY, [...ES_FAMILY_AND_ROLE_WORDS, ...ES_ROLE_ONLY]),
  calendar: union(EN_CALENDAR, ES_CALENDAR),
  connectives: new Set(['the', 'and', 'el', 'la', 'los', 'las', 'y', 'e']),
  numberOnly: new RegExp(`^(?:\\d+|(?:${ES_NUMBER_WORDS})(?:(?:[- ]| y )(?:${ES_NUMBER_WORDS}))*)$`, 'iu'),
  houseWords: ['house', 'casa'],
  run: capitalRun(`${EN_HONORIFIC_PREFIX}|Sr|Sra|Srta|Dra|Dña|D|Sto|Sta`, '\\p{Lu}'),
  // Spanish opens questions and exclamations with ¿ and ¡, and dialogue with a dash.
  sentenceStart: /(?:^|[.!?…]["”’»]?\s+|["“«\u2014\u2013\u2015]\s*)[¿¡]?\n?$/u,
  lowerWord: new RegExp(`(?<!${WORD_CHAR})\\p{Ll}[\\p{L}\\p{N}_’'-]*`, 'gu'),
  // "Ud." and "Sr." are capitalised mid-sentence without naming anyone.
  pronounRuns: new Set(['Ud', 'Uds', 'Vd', 'Vds', 'Usted', 'Ustedes', 'Sr', 'Sra', 'Srta', 'Dr', 'Dra', 'D', 'Dña']),
  // A line that opens with a dash is dialogue, the speaker's tag included.
  dialogue: /“[^”]*”|"[^"\n]*"|«[^»]*»|^[ \t]*[\u2014\u2013\u2015].*$/gmu,
  firstPerson: new RegExp(`${WORD_EDGE}(?:yo|me|mi|mí|mis|conmigo|mío|mía|míos|mías)${WORD_EDGE}`, 'giu'),
  thirdPerson: new RegExp(`${WORD_EDGE}(?:él|ella|su|sus|suyo|suya|suyos|suyas|consigo|le|les)${WORD_EDGE}`, 'giu'),
  aliasCue: new RegExp(`${WORD_EDGE}(?:${EN_ALIAS_CUE}|${ES_ALIAS_CUE})${WORD_EDGE}`, 'iu'),
  narrator: new RegExp(`${WORD_EDGE}(?:the narrator|el narrador|la narradora)${WORD_EDGE}`, 'iu'),
  hedge: new RegExp(`${WORD_EDGE}(?:or|o|u)${WORD_EDGE}`, 'iu'),
  placeholder:
    /^(?:none|unknown|n\/?a|no (?:identity )?line|not (?:stated|known)|ningun[oa]?|ningún|desconocid[oa]|sin (?:datos|l[ií]nea)|no (?:consta|se sabe))$/iu,
  kinTitle: new RegExp(`${WORD_EDGE}(?:${[...EN_KIN_WORDS, ...ES_KIN_WORDS].map(anyCase).join('|')})\\s+\\p{Lu}`, 'u'),
  familyWords: new RegExp(`${WORD_EDGE}(?:${EN_FAMILY}|${ES_FAMILY})${WORD_EDGE}`, 'iu'),
  possessiveKin: new RegExp(`${EN_POSSESSIVE_KIN}|${ES_POSSESSIVE_KIN}`, 'iu'),
  elderTitle: {
    aunt_or_uncle_of: new RegExp(`^(?:${EN_AUNT_OR_UNCLE}|t[ií][oa])${WORD_EDGE}`, 'iu'),
    grandparent_of: new RegExp(`^(?:${EN_GRANDPARENT}|abuel[oa]|abuelit[oa]|yay[oa])${WORD_EDGE}`, 'iu'),
  },
  tieStop: new Set([
    ...ES_HONORIFIC_SET,
    ...ES_FAMILY_SET,
    'the',
    'of',
    'and',
    'mr',
    'mrs',
    'ms',
    'miss',
    'el',
    'la',
    'los',
    'las',
    'de',
    'del',
    'y',
  ]),
  firstPersonWords: ES_FIRST_PERSON_WORDS,
  nameToken: /\p{L}[\p{L}\p{N}_']*/gu,
  quoteEdgeChars: `${EN_QUOTE_EDGE_CHARS}¿¡«»`,
  // Grave, acute, circumflex and diaeresis go; the tilde stays, since "ñ" is its own letter.
  nameFold: (word) =>
    word
      .normalize('NFD')
      .replace(/[\u0300-\u0302\u0308]/gu, '')
      .normalize('NFC'),
  nameInflection: null,
  caseStems: () => [],
  namesRule: null,
  eitherNameOrder: false,
};

// Hungarian. Titles and kin words follow the name ("Kovács úr", "Mari néni"), names take case
// endings ("Nemecseknek", "Bokát"), and pronouns do not tell he from she.
const HU_TITLES = words(
  'úr ur asszony kisasszony néni bácsi özvegy özv dr id ifj idősebb ifjabb gróf grófnő báró bárónő herceg hercegnő ' +
    'király királyné királynő királyfi királylány kapitány tábornok ezredes őrnagy hadnagy főhadnagy százados ' +
    'nagynéni nagybácsi nagyapa nagyanya nagymama nagypapa tanár tanító doktor mester a az',
);
const HU_NAME_PREFIX_WORDS = words(
  'felügyelő főfelügyelő nyomozó rendőr főkapitány őrmester törzsőrmester főtörzsőrmester tizedes alezredes vezérőrnagy bíró polgármester elnök miniszter szenátor professzor tanárnő tanítónő ' +
    'orvos ápoló ápolónő tiszteletes plébános pap atya páter püspök érsek bíboros szent szt császár császárné főnök ' +
    'ügyvéd jegyző',
);
const HU_HONORIFIC_ONLY = words(
  'felség felséges őfelsége fenség fenséges őfensége méltóság méltóságos kegyelmes nagyságos tekintetes excellenciás ' +
    'eminenciás uram asszonyom ön önök maga őrség őr őrök',
);
const HU_HONORIFICS = words('dr özv id ifj úr asszony kisasszony néni bácsi doktor tanár');
const HU_FAMILY_AND_ROLE_WORDS = words(
  'apa anya apu anyu apuka anyuka papa mama édesapa édesanya nagyapa nagyanya nagymama nagypapa nagyi nagynéni nagybácsi ' +
    'néni bácsi úr asszony kisasszony király királyné királynő herceg hercegnő tábornok ezredes doktor kapitány tanár mester',
);
const HU_ROLE_ONLY = words('apám anyám apukám anyukám édesapám édesanyám uram asszonyom fiam lányom öreg öregem a az');
const HU_CALENDAR = words(
  'hétfő kedd szerda csütörtök péntek szombat vasárnap január február március április május június július augusztus ' +
    'szeptember október november december',
);
// Written as one word: "huszonhárom", "kétszáz".
const HU_NUMBER_PARTS =
  'nulla|egy|kettő|két|három|négy|öt|hat|hét|nyolc|kilenc|tíz|tizen|húsz|huszon|harminc|negyven|ötven|hatvan|hetven|' +
  'nyolcvan|kilencven|száz|ezer';
const HU_KIN_TITLES = '(?:néni|bácsi|nagynéni|nagybácsi)';
// "apa" and "anya" with what follows them: "apját", "anyjával", "apámmal", "anyának", "apáék", "apukám".
const hungarianParent = (stem: string) =>
  `${stem}(?:a|á(?:t|nak|val|tól|ról|hoz|ból|ra|nál|ért|ig|ék|é)?|j${WORD_CHAR}*|ám${WORD_CHAR}*|ád${WORD_CHAR}*|ánk${WORD_CHAR}*|átok${WORD_CHAR}*|u|uka|uká${WORD_CHAR}*)`;
const HU_FAMILY =
  `${hungarianParent('ap')}|${hungarianParent('any')}|` +
  `édesap${WORD_CHAR}*|édesany${WORD_CHAR}*|szül(?:ő|ei|eim|eid|einek|eit|ők|őket|őknek)${WORD_CHAR}*|` +
  `fi(?:a|am|ad|ai|aim|ait|át|ának|ával|uk|unk)|lány(?:a|om|od|ai|aim|át|ának|ával|uk|unk)|gyerek${WORD_CHAR}*|gyermek${WORD_CHAR}*|` +
  `testvér${WORD_CHAR}*|báty${WORD_CHAR}*|öcs${WORD_CHAR}*|öccs${WORD_CHAR}*|húg${WORD_CHAR}*|nővér${WORD_CHAR}*|iker|ikr${WORD_CHAR}*|` +
  `férj${WORD_CHAR}*|feleség${WORD_CHAR}*|házas${WORD_CHAR}*|esküv${WORD_CHAR}*|özvegy${WORD_CHAR}*|jegyes${WORD_CHAR}*|` +
  `menyasszony${WORD_CHAR}*|vőlegény${WORD_CHAR}*|eljegyz${WORD_CHAR}*|nagyap${WORD_CHAR}*|nagyany${WORD_CHAR}*|nagymam${WORD_CHAR}*|` +
  `nagypap${WORD_CHAR}*|nagynén${WORD_CHAR}*|nagybác${WORD_CHAR}*|nagybáty${WORD_CHAR}*|unok${WORD_CHAR}*|déd${WORD_CHAR}*|` +
  `mostoh${WORD_CHAR}*|após${WORD_CHAR}*|anyós${WORD_CHAR}*|sógor${WORD_CHAR}*|sógornő${WORD_CHAR}*|menye|vej${WORD_CHAR}*|` +
  `család${WORD_CHAR}*|rokon${WORD_CHAR}*|örökös${WORD_CHAR}*|elsőszülött${WORD_CHAR}*|árva${WORD_CHAR}*`;
// The kin words with a possessive ending: "nagynénje" (her aunt), "nagyapám" (my grandfather).
const HU_POSSESSIVE_KIN = `${WORD_EDGE}(?:nagyné(?:né|nj)|nagybáty[jáo]|nagyany[jáo]|nagyap[jáo]|nagymamá|nagypapá|unokatestvér[eéü]|nénj|bátyj)${WORD_CHAR}*`;
const HU_FIRST_PERSON =
  'én|engem|nekem|velem|tőlem|rólam|rám|hozzám|nálam|bennem|belém|belőlem|rajtam|mellettem|előttem|mögöttem|' +
  'utánam|körülöttem|enyém|magam|magamat|magamnak|magamban|magammal';
const HU_THIRD_PERSON =
  'ő|őt|ők|őket|neki|nekik|vele|velük|tőle|tőlük|róla|róluk|rá|rájuk|hozzá|hozzájuk|nála|náluk|benne|bennük|' +
  'belőle|rajta|rajtuk|mellette|előtte|mögötte|övé|övék';
// Case endings only, not plurals ("Radomirék" is the family) or derived words ("Keleti"), and not a
// bare "-n", which surnames end with ("Moldován" is not "Moldova").
const HU_CASE_SUFFIXES =
  'nak nek ban ben ba be ból ből ra re ról ről on en ön hoz hez höz tól től nál nél val vel ig ért ként vá vé at et ot öt t'.split(' ');
// A name whose spelling ends unlike it sounds takes its ending after a hyphen ("Drake-et", "Drake-kel",
// "Drake-é"), with -val, -vel, -vá and -vé taking the sound before them. Any other word after the
// hyphen is a compound ("Drake-birtok" is the estate, not Drake).
const HU_HYPHEN_ENDING = `-(?:ék?(?:${HU_CASE_SUFFIXES.join('|')})?|${HU_CASE_SUFFIXES.join('|')}|[bcdfghjklmnprstvzx](?:al|el|á|é))`;
// The endings a name takes are listed, never any run of letters, so that one name cannot pass for another
// with an ending: "Moldovánnak" is Moldován with -nak, not Moldova with "-nnak". Older typesetting prints "ő" as "õ", "ô" or "ö".
const HU_ENDINGS = 'nak|nek|ban|ben|ba|be|ból|ből|ra|re|ról|ről|hoz|hez|höz|tól|től|nál|nél|ig|ért|ként'.replace(/ő/g, '[őõôö]');
// The family and what is theirs, alone or with an ending: "Kunék", "Bokáé", "Kunéknál", "Bokáékkal".
const HU_POSSESSIVE = `é(?:k(?:${HU_ENDINGS}|at|kal|ké|é)?|${HU_ENDINGS}|t|val|vel|vá|vé|i)?`;
// After a vowel the accusative, the "on" case, -val and -vá attach as they are: "Bokát", "Bokán", "Bokával", "Ágivá".
const HU_AFTER_VOWEL = `${HU_ENDINGS}|${HU_POSSESSIVE}|n|t|val|vel|vá|vé`;
// A respect title takes the endings as a name ending in a vowel does: "nénivel", "bácsinak", "nagynénit".
const HU_KIN_TITLE_ENDING = `(?:${HU_AFTER_VOWEL})`;
const HU_VOWEL = /[aáeéiíoóöőõôuúüűûũ]$/u;
// After a consonant they take a linking vowel or the consonant's sound: "Kunt", "Kunon", "Kunnal", "Kovács" and "Kováccsal".
const HU_DIGRAPH = /(?:cs|dz|gy|ly|ny|sz|ty|zs)$/u;
// An old or foreign final spelling takes the sound it stands for: "Ráczcal", "Madáchcsal", "Kossuthtal", "Félixszel".
const HU_SPELLED_SOUND: Readonly<Record<string, string>> = { cz: 'c', ch: 'cs', th: 't', ts: 'cs', x: 'sz', w: 'v' };

function hungarianNameEndings(escaped: string): string {
  const hyphenOrNone = `${HU_HYPHEN_ENDING}|(?!-\\p{L})`;
  const last = escaped.at(-1) ?? '';
  // A final a or e lengthens before an ending ("Boka", "Bokát"), except before -ként ("Bokaként").
  if (/[ae]$/u.test(escaped)) {
    return `(?:${escaped}(?:ként|${hyphenOrNone})|${escaped.slice(0, -1)}${last === 'a' ? 'á' : 'é'}(?:${HU_AFTER_VOWEL}))`;
  }
  if (HU_VOWEL.test(escaped)) return `(?:${escaped}(?:${HU_AFTER_VOWEL}|${hyphenOrNone}))`;
  if (!/\p{L}$/u.test(last)) return `(?:${escaped}(?:${hyphenOrNone}))`;
  const endings = [HU_ENDINGS, HU_POSSESSIVE, 'on|en|ön|at|et|ot|öt|t', `${last}(?:al|el|á|é)`];
  // A doubled final consonant is not written three times: "Bernadettel".
  if (escaped.at(-2) === last) endings.push('al|el|á|é');
  // An old family name's final y sounds as i and takes the endings that follow a vowel too: "Görgeyvel".
  if (last === 'y') endings.push(HU_AFTER_VOWEL);
  const spelled = HU_SPELLED_SOUND[escaped.slice(-2)] ?? HU_SPELLED_SOUND[last];
  if (spelled) endings.push(`${spelled}(?:al|el|á|é)`);
  endings.push(hyphenOrNone);
  const digraph = HU_DIGRAPH.exec(escaped)?.[0];
  const doubled = digraph ? `|${escaped.slice(0, -2)}${digraph[0]}${digraph}(?:al|el|á|é)` : '';
  return `(?:${escaped}(?:${endings.join('|')})${doubled})`;
}

function hungarianCaseStems(name: string): string[] {
  const stems = new Set<string>();
  for (const suffix of HU_CASE_SUFFIXES) {
    if (!name.endsWith(suffix)) continue;
    const stem = name.slice(0, -suffix.length).replace(/-$/u, '');
    if (stem.length < 3) continue;
    stems.add(stem);
    // A final a or e lengthens before an ending: "Bokát" is "Boka".
    if (/[áé]$/u.test(stem)) stems.add(`${stem.slice(0, -1)}${stem.endsWith('á') ? 'a' : 'e'}`);
  }
  // "-val" and "-vel" take the sound of a final consonant: "Kunnal" is "Kun". A stem that already ends in a double
  // consonant takes them as they are: "Bernadettel" is "Bernadett" as well as "Bernadet".
  if (/(\p{L})\1[ae]l$/u.test(name)) {
    stems.add(name.slice(0, -3));
    stems.add(name.slice(0, -2));
  }
  // After a hyphen they take the sound of the name's last letter: "Drake-kel" is "Drake".
  const hyphened = /^(.{3,})-[bcdfghjklmnprstvzx](?:al|el|á|é)$/u.exec(name);
  if (hyphened) stems.add(hyphened[1]);
  return [...stems];
}

const HU_ALIAS_CUE = 'más néven|másnéven|becenevén|becézve|akit úgy hívtak|valódi nevén|eredeti nevén|azaz';

const HU_TITLE_SET = union(TITLES, HU_TITLES);
const HU_HONORIFIC_SET = union(HONORIFICS, HU_HONORIFICS);
const HU_FAMILY_SET = union(FAMILY_AND_ROLE_WORDS, HU_FAMILY_AND_ROLE_WORDS);

export const HUNGARIAN_STORY_LEXICON: StoryLexicon = {
  language: 'hu',
  writeIn: 'Hungarian',
  titles: HU_TITLE_SET,
  namePrefixWords: union(NAME_PREFIX_WORDS, HU_NAME_PREFIX_WORDS),
  honorificOnly: union(HONORIFIC_ONLY, HU_HONORIFIC_ONLY),
  honorifics: HU_HONORIFIC_SET,
  familyAndRoleWords: HU_FAMILY_SET,
  roleOnly: union(EN_ROLE_ONLY, [...HU_FAMILY_AND_ROLE_WORDS, ...HU_ROLE_ONLY]),
  pronouns: union(EN_PRONOUNS, words('én te ő mi ti ők ön önök maga maguk')),
  calendar: union(EN_CALENDAR, HU_CALENDAR),
  connectives: new Set(['the', 'and', 'a', 'az', 'egy', 'és', 's']),
  numberOnly: new RegExp(`^(?:\\d+|(?:${HU_NUMBER_PARTS})+(?:[- ](?:${HU_NUMBER_PARTS})+)*)$`, 'iu'),
  houseWords: ['house'],
  run: capitalRun(`${EN_HONORIFIC_PREFIX}|Id|Ifj|Özv|Szt`, '\\p{Lu}'),
  // Hungarian quotes open low („) and set inner quotes in guillemets either way round; dialogue opens with a dash.
  sentenceStart: /(?:^|[.!?…]["”’»«]?\s+|["“„«»\u2014\u2013\u2015]\s*)\n?$/u,
  lowerWord: new RegExp(`(?<!${WORD_CHAR})\\p{Ll}[\\p{L}\\p{N}_’'-]*`, 'gu'),
  // The polite "Ön" is capitalised mid-sentence without naming anyone.
  pronounRuns: new Set(['Ön', 'Önök', 'Önt', 'Önnek', 'Önnel', 'Öntől', 'Önről', 'Dr', 'Id', 'Ifj', 'Özv']),
  // A line that opens with a dash is dialogue, the speaker's tag included.
  dialogue: /„[^”"\n]*[”"]|“[^”]*”|"[^"\n]*"|»[^«]*«|«[^»]*»|^[ \t]*[\u2014\u2013\u2015].*$/gmu,
  firstPerson: new RegExp(`${WORD_EDGE}(?:${HU_FIRST_PERSON})${WORD_EDGE}`, 'giu'),
  thirdPerson: new RegExp(`${WORD_EDGE}(?:${HU_THIRD_PERSON})${WORD_EDGE}`, 'giu'),
  narrator: new RegExp(`${WORD_EDGE}(?:the narrator|narrátor${WORD_CHAR}*|elbeszélő${WORD_CHAR}*)${WORD_EDGE}`, 'iu'),
  hedge: new RegExp(`${WORD_EDGE}(?:or|vagy|avagy)${WORD_EDGE}`, 'iu'),
  aliasCue: new RegExp(`${WORD_EDGE}(?:${EN_ALIAS_CUE}|${HU_ALIAS_CUE})${WORD_EDGE}`, 'iu'),
  placeholder:
    /^(?:none|unknown|n\/?a|no (?:identity )?line|not (?:stated|known)|nincs(?: adat| információ| sor)?|ismeretlen|nem ismert|nem tudni|semmi)$/iu,
  kinTitle: new RegExp(
    `${WORD_EDGE}(?:${EN_KIN_WORDS.map(anyCase).join('|')})\\s+\\p{Lu}|\\p{Lu}${WORD_CHAR}*\\s+${HU_KIN_TITLES}${HU_KIN_TITLE_ENDING}?${WORD_EDGE}`,
    'u',
  ),
  familyWords: new RegExp(`${WORD_EDGE}(?:${EN_FAMILY}|${HU_FAMILY})${WORD_EDGE}`, 'iu'),
  possessiveKin: new RegExp(`${EN_POSSESSIVE_KIN}|${HU_POSSESSIVE_KIN}`, 'iu'),
  // The kin word may stand alone or after the name: "Nagyapa", "Mari néni".
  elderTitle: {
    aunt_or_uncle_of: new RegExp(`^${EN_AUNT_OR_UNCLE}${WORD_EDGE}|(?:^|\\s)${HU_KIN_TITLES}$`, 'iu'),
    grandparent_of: new RegExp(`^${EN_GRANDPARENT}${WORD_EDGE}|(?:^|\\s)(?:nagyapa|nagyanya|nagymama|nagypapa|nagyi|öregapó|öreganyó)$`, 'iu'),
  },
  tieStop: new Set([...HU_HONORIFIC_SET, ...HU_FAMILY_SET, 'the', 'of', 'and', 'mr', 'mrs', 'ms', 'miss', 'a', 'az', 'egy', 'és']),
  firstPersonWords: words(HU_FIRST_PERSON.replace(/\|/g, ' ')),
  nameToken: /\p{L}[\p{L}\p{N}_']*/gu,
  quoteEdgeChars: `${EN_QUOTE_EDGE_CHARS}„”»«`,
  // Older typesetting and Latin-1 text print "ő" and "ű" as "ö", "õ" or "ô" and "ü", "û" or "ũ": "Ernő" is "Ernö".
  nameFold: (word) => word.normalize('NFC').replace(/[őõô]/gu, 'ö').replace(/[űûũ]/gu, 'ü'),
  nameInflection: hungarianNameEndings,
  caseStems: hungarianCaseStems,
  namesRule:
    'Names in Hungarian take case endings ("Nemecseknek", "Bokát", "Pestre"). Write every name without its case ending, as it stands ' +
    'as the subject of a sentence ("Nemecsek", "Boka", "Pest"), and give each name once, never once per ending. Keep a title that ' +
    'follows the name with it ("Rácz tanár úr", "Mari néni").',
  eitherNameOrder: true,
};

const FR_HONORIFICS = words('m mme mlle mm mmes mlles monsieur madame mademoiselle docteur docteure dr dre professeur professeure maître maîtresse');
const FR_ROLES = words(
  'roi reine prince princesse duc duchesse comte comtesse baron baronne capitaine commandant commandante juge maire inspecteur inspectrice ' +
    'greffier greffière restaurateur restauratrice facteur factrice horloger horlogère gardien gardienne abbé prêtre sœur soeur frère ' +
    'père mère papa maman fils fille oncle tante cousin cousine grand-père grand-mère papi mamie belle-sœur beau-frère',
);
const FR_PRONOUNS = words(
  'je j tu il elle on nous vous ils elles eux lui leur leurs me te se moi toi soi en y ce ceci cela ça celui celle ceux celles qui dont',
);
const FR_AUNT_OR_UNCLE = '(?:grand[e]?[- ])?(?:oncles?|tantes?)';
const FR_GRANDPARENT = '(?:arrière[- ])?grand[- ](?:pères?|mères?)|papi|mamie';
const FR_KIN = `(?:${FR_AUNT_OR_UNCLE}|${FR_GRANDPARENT}|pères?|mères?|parents?|papa|maman|frères?|s(?:œur|oeur)s?|fils|filles?|enfants?|cousins?|cousines?|neveux?|nièces?|belles?[- ]s(?:œur|oeur)s?|beaux?[- ]frères?|demi[- ]frères?|demi[- ]s(?:œur|oeur)s?)`;
const FR_FAMILY = `${FR_KIN}|époux|épouses?|maris?|conjoints?|conjointes?|mariages?|marié(?:e)?s?|fiancé(?:e)?s?|veuf|veuves?|familles?|parenté`;
const FR_POSSESSIVE_KIN = `${WORD_EDGE}(?:mon|ma|mes|ton|ta|tes|son|sa|ses|nos|vos|leurs?|notre|votre)\\s+${FR_KIN}${WORD_EDGE}|${WORD_EDGE}${FR_KIN}\\s+(?:(?:de|du|des)${WORD_EDGE}|d['’])`;
const FR_ALIAS_CUE =
  '(?:(?:est|était|fut|sera|a été|avait été)\\s+)?(?:(?:aussi|plus)\\s+)?(?:surnommé|appelé)(?:e|s|es)?|' +
  "né(?:e|s|es)?|dit(?:e|s|es)|dit aussi|sous le nom de|connu(?:e|s|es)? sous le nom de|on m['’]appelle|s['’]appell(?:e|ait)|" +
  "c['’]est moi|(?:est|était) (?:en fait|en réalité)|n['’]est autre que|de son vrai nom|(?:est le surnom,\\s*)?alias";
const FR_FIRST_PERSON_WORDS = ['je', 'me', 'moi', 'mon', 'ma', 'mes', "j'ai", "j'avais", "j'étais"];

const FR_NAME_WORD = "\\p{Lu}[\\p{L}\\p{M}\\p{N}'’_-]*";
const FR_NAME_PARTICLE = "(?:de |du |des |la |le |d['’])";
const FR_TITLED_NAME = `(?:(?:(?:${EN_HONORIFIC_PREFIX}|M|Mme|Mlle|Dr|Dre)\\.?)[ \\t\\u00a0\\u202f]+)?${FR_NAME_WORD}`;

export const FRENCH_STORY_LEXICON: StoryLexicon = {
  ...ENGLISH_STORY_LEXICON,
  language: 'fr',
  writeIn: 'French',
  titles: union(TITLES, FR_HONORIFICS),
  namePrefixWords: union(NAME_PREFIX_WORDS, FR_ROLES),
  surnameParticles: new Set(['de', 'du', 'des', 'la', 'le']),
  honorificOnly: union(HONORIFIC_ONLY, words('majesté altesse excellence éminence seigneurie')),
  honorifics: union(HONORIFICS, FR_HONORIFICS),
  familyAndRoleWords: union(FAMILY_AND_ROLE_WORDS, [...FR_HONORIFICS, ...FR_ROLES]),
  roleOnly: union(EN_ROLE_ONLY, [...FR_HONORIFICS, ...FR_ROLES, ...FR_PRONOUNS, ...words('le la les un une des du cet cette')]),
  pronouns: union(EN_PRONOUNS, FR_PRONOUNS),
  calendar: union(
    EN_CALENDAR,
    words('lundi mardi mercredi jeudi vendredi samedi dimanche janvier février mars avril mai juin juillet août septembre octobre novembre décembre'),
  ),
  connectives: union(ENGLISH_STORY_LEXICON.connectives, words('le la les un une des de du et ou')),
  houseWords: ['house', 'maison'],
  run: new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${FR_TITLED_NAME}(?: +(?:${FR_NAME_PARTICLE})*${FR_TITLED_NAME})*`, 'gu'),
  strongNameRun: /(?:^|\s)(?:M\.|Mme\.?|Mlle\.?|Dr\.?|Dre\.?)\s+\p{Lu}|^\p{Lu}[\p{L}\p{M}]*-\p{Lu}[\p{L}\p{M}]*\s+\p{Lu}/u,
  sentenceStart: /(?:^|[.!?…]["”’»]?\s+|["“«\u2014\u2013\u2015]\s*)\n?$/u,
  lowerWord: /(?<![\p{L}\p{M}\p{N}_])\p{Ll}[\p{L}\p{M}\p{N}_’'-]*/gu,
  pronounRuns: union(ENGLISH_STORY_LEXICON.pronounRuns, ['M', 'Mme', 'Mlle', 'Dr', 'Dre', 'Je', 'Il', 'Elle', 'On', 'Nous', 'Vous', 'Ils', 'Elles']),
  dialogue: /“[^”]*”|"[^"\n]*"|«[^»]*»|^[ \t]*[\u2014\u2013\u2015].*$/gmu,
  firstPerson: new RegExp(`${WORD_EDGE}(?:je|j(?=['’])|me|m(?=['’])|moi|mon|ma|mes)${WORD_EDGE}`, 'giu'),
  thirdPerson: new RegExp(`${WORD_EDGE}(?:il|elle|ils|elles|lui|eux|leur|leurs|son|sa|ses)${WORD_EDGE}`, 'giu'),
  aliasCue: new RegExp(`^[\\s,:«»“”"]*(?:${FR_ALIAS_CUE}|(?:also )?known as|(?:is|was) (?:also )?(?:called|nicknamed)|aka)[\\s,:«»“”"]*$`, 'iu'),
  narrator: new RegExp(`${WORD_EDGE}(?:the narrator|(?:le |la )?narrat(?:eur|rice))${WORD_EDGE}`, 'iu'),
  hedge: new RegExp(`${WORD_EDGE}(?:ou|peut-être|il se peut|semble|semblait)${WORD_EDGE}`, 'iu'),
  placeholder:
    /^(?:none|unknown|n\/?a|no (?:identity )?line|not (?:stated|known)|aucun(?:e)?|inconnu(?:e)?|non (?:précisé|indiqué|mentionné)(?:e)?|sans objet)$/iu,
  kinTitle: new RegExp(
    `${WORD_EDGE}(?:${[...EN_KIN_WORDS, ...words('tante oncle cousin cousine papi mamie père mère frère sœur soeur')].map(anyCase).join('|')})\\s+\\p{Lu}`,
    'u',
  ),
  familyWords: new RegExp(`${WORD_EDGE}(?:${EN_FAMILY}|${FR_FAMILY})${WORD_EDGE}`, 'iu'),
  possessiveKin: new RegExp(`${EN_POSSESSIVE_KIN}|${FR_POSSESSIVE_KIN}`, 'iu'),
  elderTitle: {
    aunt_or_uncle_of: new RegExp(`^(?:${EN_AUNT_OR_UNCLE}|${FR_AUNT_OR_UNCLE})${WORD_EDGE}`, 'iu'),
    grandparent_of: new RegExp(`^(?:${EN_GRANDPARENT}|${FR_GRANDPARENT})${WORD_EDGE}`, 'iu'),
  },
  tieStop: union(ENGLISH_STORY_LEXICON.tieStop, [...FR_HONORIFICS, ...FR_ROLES, ...FR_PRONOUNS, ...words('des du les une')]),
  firstPersonWords: [...EN_FIRST_PERSON_WORDS, ...FR_FIRST_PERSON_WORDS],
  nameToken: /\p{L}[\p{L}\p{M}\p{N}_']*/gu,
  quoteEdgeChars: `${EN_QUOTE_EDGE_CHARS}«»“”`,
  nameFold: (word) => word.normalize('NFC'),
  canonicalNameMatches: true,
  namesRule:
    'Keep French names exactly as printed, including accents, particles, apostrophes and hyphens. M., Mme, Mlle, Dr and Dre are titles. ' +
    'Keep namesakes separate. If the text disambiguates two people by a role next to their shared name, keep that exact wording with each name. ' +
    'A guess, question or pronoun in dialogue does not identify a person or establish an alias. Count "je" and "j’" as narration only outside dialogue.',
};

const LEXICONS: Readonly<Record<string, StoryLexicon>> = {
  en: ENGLISH_STORY_LEXICON,
  es: SPANISH_STORY_LEXICON,
  hu: HUNGARIAN_STORY_LEXICON,
  fr: FRENCH_STORY_LEXICON,
};

/** The lexicon for a book's language; English for one without its own. */
export function storyLexicon(language: string | null | undefined): StoryLexicon {
  return (language && LEXICONS[language]) || ENGLISH_STORY_LEXICON;
}

/** A system prompt with the language to write in, before its answer shape; unchanged for English. */
export function writingIn(system: string, lexicon: StoryLexicon, what: string): string {
  if (!lexicon.writeIn) return system;
  const at = system.lastIndexOf('Answer with JSON only');
  const rule = `Write ${what} in ${lexicon.writeIn}.\n`;
  return at < 0 ? `${system}\n${rule}` : system.slice(0, at) + rule + system.slice(at);
}
