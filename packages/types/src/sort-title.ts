import { languageSubtagOf } from "./language";
import { BOOK_SORT_TITLE_MAX_LENGTH, SERIES_SORT_NAME_MAX_LENGTH } from "./title-order";

/**
 * Generation of the Sort Title of a book and the Sort Name of a series ("Hobbit, The").
 *
 * Lives in the shared types package so the server and the web client file text identically. One
 * leading article is moved to the end, chosen by the text's language and never guessed from the
 * text: "Die Hard" is filed under H in German and under D in English.
 */

/** Bump whenever any rule or the generation algorithm changes, so stored automatic values can be rebuilt. */
export const SORT_TEXT_RULES_VERSION = 1;

/** The language whose rules apply when a language is missing or unrecognised. */
export const SORT_RULES_FALLBACK_LANGUAGE = "en";

interface ArticleSet {
  /** Articles written as a separate word, so they must be followed by whitespace. */
  words: readonly string[];
  /** Articles written joined to the next word: elisions such as L' and prefixes such as an t-. */
  attached?: readonly string[];
}

const NORWEGIAN: ArticleSet = {
  words: ["den", "det", "de", "dei", "en", "et", "ei", "ein", "eit"],
};

/*
 * Each language cites what its list was checked against: LC = Library of Congress MARC 21 Appendix F
 * (initial articles disregarded in filing), Calibre = default_tweaks.py per_language_title_sort_articles.
 * An apostrophe written here also matches the typographic and modifier forms.
 *
 * Left out on purpose, because the same word is also a preposition, a pronoun or part of a name:
 * French de, du, de la, d' ("De Gaulle", "D'Artagnan", "Du côté de chez Swann"); Italian del, della, dei
 * and the other articulated prepositions; German einer ("Einer flog über das Kuckucksnest"); Catalan en;
 * Dutch den, der, des; Romanian a, al; Turkish bir (Turkish has no rules here).
 */
const ARTICLES: Readonly<Record<string, ArticleSet>> = Object.freeze({
  // LC; Calibre.
  en: { words: ["the", "a", "an"] },
  // LC (le, la, les, l', un, une); AFNOR Z 44-080 also ignores indefinite des; Calibre.
  fr: { words: ["le", "la", "les", "un", "une", "des"], attached: ["l'"] },
  // LC; Calibre (every case form except einer).
  de: { words: ["der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "eines"] },
  // LC (lo, la, las, los, el, un, una); Calibre adds unos and unas.
  es: { words: ["el", "la", "lo", "los", "las", "un", "una", "unos", "unas"] },
  // LC (il, lo, la, i, gli, le, un, uno, una, l', gl', un'); Calibre.
  it: { words: ["il", "lo", "la", "i", "gli", "le", "un", "uno", "una"], attached: ["l'", "gl'", "un'"] },
  // LC (o, a, os, as, um, uma); Calibre adds uns and umas.
  pt: { words: ["o", "a", "os", "as", "um", "uma", "uns", "umas"] },
  // LC (de, het, een, 't, 'n); Calibre.
  nl: { words: ["de", "het", "een", "'t", "'n"] },
  // LC (de, den, det, en, ett); Calibre.
  sv: { words: ["en", "ett", "den", "det", "de"] },
  // LC (un, o, unei, unui); Calibre (niște, written with comma-below or cedilla, or without diacritics).
  ro: { words: ["un", "o", "unei", "unui", "niște"] },
  // LC (la); Calibre (la, l').
  eo: { words: ["la"], attached: ["l'"] },
  // LC (de, den, det, en, et).
  da: { words: ["en", "et", "den", "det", "de"] },
  // LC (de, dei, den, det, ei, ein, eit, en, et); Bokmål and Nynorsk share one list.
  no: NORWEGIAN,
  nb: NORWEGIAN,
  nn: NORWEGIAN,
  // LC (el, els, la, les, l', un, una); uns and unes are the plural indefinite forms.
  ca: { words: ["el", "els", "la", "les", "un", "una", "uns", "unes"], attached: ["l'"] },
  // LC (die, 'n); Calibre.
  af: { words: ["die", "'n"] },
  // LC (y, yr).
  cy: { words: ["y", "yr"] },
  // LC (an, na, an t-, na h-); only the hyphenated t- and h- prefixes are recognised.
  ga: { words: ["an", "na"], attached: ["an t-", "na h-"] },
  // LC (a, az, egy); Calibre.
  hu: { words: ["a", "az", "egy"] },
  // LC lists the romanised forms; these are the Greek-script definite and indefinite articles. Accents are optional.
  el: { words: ["ο", "η", "το", "οι", "τα", "τον", "την", "του", "της", "των", "τους", "τις", "ένας", "έναν", "ένα", "μία"] },
  // LC (a, as, o, unha); os, un, uns and unhas are the remaining forms.
  gl: { words: ["o", "a", "os", "as", "un", "unha", "uns", "unhas"] },
});

const APOSTROPHES = "'’ʼ‘´";

/** Characters whose written forms vary: Romanian s with comma or cedilla, Greek accented vowels (precomposed or combining). */
const LETTER_VARIANTS: Readonly<Record<string, string>> = {
  ș: "(?:ș|ş|s\\p{M}*)",
  έ: "(?:έ|ε\\p{M}*)",
  ί: "(?:ί|ι\\p{M}*)",
};

function articlePattern(article: string): string {
  let pattern = "";
  for (const char of article) {
    if (APOSTROPHES.includes(char)) pattern += `[${APOSTROPHES}]`;
    else if (char === " ") pattern += "\\s+";
    else pattern += LETTER_VARIANTS[char] ?? char;
  }
  return pattern;
}

/** Tried in order; the first pattern that matches decides, and capture group 1 is the article as written. */
function compileRules(set: ArticleSet): readonly RegExp[] {
  const patterns: RegExp[] = [];
  if (set.attached?.length) patterns.push(new RegExp(`^(${set.attached.map(articlePattern).join("|")})(?=\\S)`, "iu"));
  patterns.push(new RegExp(`^(${set.words.map(articlePattern).join("|")})(?=\\s)`, "iu"));
  return patterns;
}

const RULES: ReadonlyMap<string, readonly RegExp[]> = new Map(Object.entries(ARTICLES).map(([language, set]) => [language, compileRules(set)]));

/** Language codes that currently have article rules, sorted. */
export const SORT_RULE_LANGUAGES: readonly string[] = Object.freeze([...RULES.keys()].sort());

/** Quote characters that may open a title, each with the characters that may close it. */
const QUOTE_CLOSERS: ReadonlyMap<string, string> = new Map([
  ['"', '"”'],
  ["'", "'’"],
  ["“", '”"'],
  ["”", '”"'],
  ["„", '“”"'],
  ["‟", '”"'],
  ["‘", "’'"],
  ["’", "’'"],
  ["‚", "‘’'"],
  ["‛", "’'"],
  ["«", "»"],
  ["»", "«"],
  ["‹", "›"],
  ["›", "‹"],
]);

/** What a moved article may leave behind: optional opening brackets, then a letter or a digit. */
const FILEABLE_START = /^[\p{Ps}¿¡]*[\p{L}\p{N}]/u;

/**
 * One layer of quotes removed from the start of a text, or null when it does not start with a quote.
 * A matching pair that wraps the whole text is unwrapped; a leading quote with no matching close is
 * dropped, as Calibre does.
 */
function stripQuoteLayer(text: string): string | null {
  const closers = QUOTE_CLOSERS.get(text[0]);
  if (closers === undefined) return null;
  const wrapped = text.length > 1 && closers.includes(text[text.length - 1]);
  return (wrapped ? text.slice(1, -1) : text.slice(1)).trim();
}

function stripQuotes(text: string): string {
  let body = text;
  for (let next = stripQuoteLayer(body); next !== null; next = stripQuoteLayer(body)) body = next;
  return body;
}

function moveLeadingArticle(text: string, rules: readonly RegExp[]): string | null {
  for (const pattern of rules) {
    const article = pattern.exec(text)?.[1];
    if (article === undefined) continue;
    const remainder = stripQuotes(text.slice(article.length).trim());
    return FILEABLE_START.test(remainder) ? `${remainder}, ${article}` : null;
  }
  return null;
}

/** Looks for the article after each layer of quotes in turn, because Dutch and Afrikaans articles ('t, 'n) begin with an apostrophe. */
function fileTitle(text: string, rules: readonly RegExp[]): string | null {
  for (let candidate: string | null = text; candidate !== null; candidate = stripQuoteLayer(candidate)) {
    const filed = moveLeadingArticle(candidate, rules);
    if (filed !== null) return filed;
  }
  return null;
}

function generate(text: string | null | undefined, language: string | null, maxLength: number): string | null {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) return null;
  const rules = language === null ? undefined : RULES.get(language);
  if (!rules) return trimmed;
  const filed = fileTitle(trimmed, rules);
  return filed !== null && filed.length <= maxLength ? filed : trimmed;
}

/** Stored languages are free text; an underscore tag such as "de_DE" is read as "de-DE". */
function knownLanguageSubtag(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  return languageSubtagOf(value) ?? (value.includes("_") ? languageSubtagOf(value.replace(/_/g, "-")) : null);
}

/** The lowercase language subtag whose rules apply: the stated language, or English when it is missing or unrecognised. */
export function sortRulesLanguageOf(language: string | null | undefined): string {
  return knownLanguageSubtag(language) ?? SORT_RULES_FALLBACK_LANGUAGE;
}

/** The subtag only when that language has article rules, else null. */
export function sortRulesLanguageWithRules(language: string | null | undefined): string | null {
  const subtag = sortRulesLanguageOf(language);
  return RULES.has(subtag) ? subtag : null;
}

/**
 * The generated Sort Title for a display title; null for a missing or blank title. A language that
 * has no article rules, and a title with no leading article, give the trimmed title unchanged.
 */
export function generateSortTitle(title: string | null | undefined, language: string | null | undefined): string | null {
  return generate(title, sortRulesLanguageOf(language), BOOK_SORT_TITLE_MAX_LENGTH);
}

export type SeriesMemberLanguage = string | null | undefined | { language: string | null; count: number };

/**
 * The language a series is filed by: the most common known member language. Members with a missing
 * or unrecognised language are not counted. Null when two or more languages share the top count, and
 * English when no member has a known language. The winner is returned even when it has no rules.
 */
export function seriesSortRulesLanguage(memberLanguages: Iterable<SeriesMemberLanguage>): string | null {
  const counts = new Map<string, number>();
  for (const value of memberLanguages) {
    const language = typeof value === "string" ? value : value?.language;
    const count = typeof value === "object" ? (value?.count ?? 1) : 1;
    const subtag = knownLanguageSubtag(language);
    if (subtag !== null && count > 0) counts.set(subtag, (counts.get(subtag) ?? 0) + count);
  }
  if (counts.size === 0) return SORT_RULES_FALLBACK_LANGUAGE;
  let winner: string | null = null;
  let best = 0;
  let tied = false;
  for (const [subtag, count] of counts) {
    if (count > best) {
      winner = subtag;
      best = count;
      tied = false;
    } else if (count === best) {
      tied = true;
    }
  }
  return tied ? null : winner;
}

/**
 * The generated Sort Name for a series, filed by the language `seriesSortRulesLanguage` picks. A tie
 * between languages, or a winner without article rules, gives the trimmed name unchanged.
 */
export function generateSeriesSortName(name: string | null | undefined, memberLanguages: Iterable<SeriesMemberLanguage>): string | null {
  if (typeof name !== "string" || !name.trim()) return null;
  return generate(name, seriesSortRulesLanguage(memberLanguages), SERIES_SORT_NAME_MAX_LENGTH);
}
