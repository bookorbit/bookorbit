import {
  BOOK_REQUEST_FORMATS_BY_MEDIA_KIND,
  bookRequestIsbn10To13,
  explainReleaseProfileMismatch,
  ISO_639_2_TO_1,
  isValidBookRequestIsbn10,
  languagesAgree,
  matchReleaseTier,
} from '@bookorbit/types';
import type { BookRequestMediaKind, ReleaseCandidateItem, ReleaseScoreReason, ReleaseTier } from '@bookorbit/types';

import { normalizeIsbn, normalizeMetadataIsbn } from '../../../common/text-match/isbn-normalize';
import { spellOutUmlauts, toPlainLatin } from '../../../common/text-match/latin-spelling';
import {
  inferSeriesPositionFromTitle,
  parseSeriesPosition,
  sameSeriesName,
  sameSeriesPosition,
} from '../../../common/text-match/series-position-match';
import { normalizeTitleText, significantTokens, symmetricTitleSimilarity, tokenizeTitleText } from '../../../common/text-match/title-match';
import type { ReleaseCandidate } from './indexer-adapter';

/**
 * Weights, and the reason each one is what it is. They sum to 100 at their maximum, so a score is
 * readable as a percentage without a normalisation pass that would hide the breakdown. Each reason
 * is rounded on its own, so the weights have to be integers for that sum to land exactly.
 *
 * Freeleech is five of those hundred, so an ordinary release caps at 95: reaching 100 needs a
 * perfect match, the preferred format, a plausible size, a saturated swarm and freeleech together.
 */
const WEIGHTS = {
  /**
   * Does this release describe the requested work at all. Everything else is a tie-breaker.
   *
   * Carries the six points that belonged to per-source priority until that setting was removed.
   * They went here rather than being spread across the tie-breakers because only a good match
   * gains from it: a wrong-book release scores about 0.9 more, a right-book one a full 6, so the
   * gap between them widens rather than narrows.
   */
  match: 61,
  preferredFormat: 12,
  acceptableFormat: 6,
  unknownFormat: 2,
  expectedSize: 10,
  /** A 40 MB "audiobook" is a sample or the wrong medium, and no seeder count redeems it. */
  suspiciousSize: -25,
  seeders: 12,
  freeleech: 5,
  /**
   * A release with this many files is more likely a pack of several books than one book in several
   * formats, and a pack costs an approver a choice after the download - which is exactly the human
   * step unattended grabbing exists to avoid. Small, because being wrong is now a prompt rather
   * than a broken import: the dock holds multi-file units, so ordinary packaging imports whole.
   */
  likelySeveralBooks: -5,
  /**
   * An abridged recording is a different, shorter book, and nothing in a request asks for one. As
   * heavy as an implausible size, so a perfect abridged match lands below the default automatic
   * grab floor of 80 while staying in the list for an approver who wants it.
   */
  abridged: -25,
} as const;

const TITLE_WEIGHT = 0.7;
const AUTHOR_WEIGHT = 0.3;

/** Seeders past this add nothing: 200 against 400 is noise, 1 against 20 is not. */
const SEEDER_SATURATION = 60;

/**
 * Three formats plus a cover and an `.opf` is five files and an entirely ordinary single book, so
 * the threshold sits well above that. Past a dozen, a book release is usually a pack.
 */
const SEVERAL_BOOKS_SUSPICION_THRESHOLD = 12;

const MEGABYTE = 1024 * 1024;

/**
 * Plausible sizes per medium. Wide on purpose: an illustrated ebook and a bare text one differ by
 * two orders of magnitude, and the point is to catch a sample or a mislabelled medium, not to
 * express a preference.
 */
const SIZE_RANGES: Record<BookRequestMediaKind, { min: number; max: number }> = {
  ebook: { min: 20 * 1024, max: 400 * MEGABYTE },
  audiobook: { min: 20 * MEGABYTE, max: 8 * 1024 * MEGABYTE },
};

/**
 * Formats a scene name spells out, so a release with no format field still classifies. Derived
 * from the three shared lists rather than restated: written out by hand it had already lost `cbx`,
 * so a comic release naming that format read as having no format at all.
 */
const FORMAT_TOKENS: readonly string[] = Object.values(BOOK_REQUEST_FORMATS_BY_MEDIA_KIND).flat();

const SCENE_LANGUAGE_NAMES: ReadonlyMap<string, string> = new Map([
  ['chinese', 'zh'],
  ['danish', 'da'],
  ['dutch', 'nl'],
  ['english', 'en'],
  ['finnish', 'fi'],
  ['french', 'fr'],
  ['german', 'de'],
  ['italian', 'it'],
  ['japanese', 'ja'],
  ['korean', 'ko'],
  ['norwegian', 'no'],
  ['polish', 'pl'],
  ['portuguese', 'pt'],
  ['russian', 'ru'],
  ['spanish', 'es'],
  ['swedish', 'sv'],
]);

/** Release-scene labels that describe packaging rather than the work's title. */
const RELEASE_TITLE_NOISE = new Set([
  ...FORMAT_TOKENS,
  ...SCENE_LANGUAGE_NAMES.keys(),
  'abridged',
  'audiobook',
  'digital',
  'ebook',
  'proper',
  'repack',
  'retail',
  'retag',
  'unabridged',
  'xpost',
]);

/** The work a release is scored against: the request snapshot, never the library. */
export interface ScoringRequest {
  title: string;
  authors: string[];
  seriesName: string | null;
  seriesIndex: number | null;
  isbn13: string | null;
  isbn10: string | null;
  isbns: string[];
  mediaKind: BookRequestMediaKind;
  preferredFormats: string[];
  language: string | null;
  /**
   * The profile for this medium, best tier first. Empty means no profile is configured, and every
   * release comes back untiered, which is what keeps the score the only axis it ever was.
   */
  tiers: readonly ReleaseTier[];
}

/**
 * Hard filters, applied before scoring. A release that fails one of these is not a worse choice,
 * it is not a choice: no weighting should be able to float it back up the list.
 */
export function rejectRelease(candidate: ReleaseCandidate, request: ScoringRequest): string | null {
  // Only where the indexer actually stated a count. Some report no swarm data at all, and
  // reading that as zero would reject everything they return.
  if (candidate.seeders !== null && candidate.seeders <= 0) return 'no seeders';

  // A release may state several, as MyAnonaMouse does with "m4a mp3". One usable format is enough.
  const formats = resolveFormats(candidate);
  if (formats.length > 0 && !formats.some((format) => BOOK_REQUEST_FORMATS_BY_MEDIA_KIND[request.mediaKind].includes(format))) {
    return `${formats.join('/')} is not a ${request.mediaKind} format`;
  }

  const language = resolveLanguage(candidate);
  if (request.language && language && !languagesAgree(request.language, language)) {
    return `in ${language}, not ${request.language}`;
  }

  // No file-count filter. A release carrying several book files is ordinary - three formats of one
  // title, an audiobook in parts - and the dock imports it whole. Where it really is several
  // books, that is a choice an approver makes after the download, not a reason to hide the release.
  return null;
}

export interface ScoredRelease {
  candidate: ReleaseCandidate;
  score: number;
  reasons: ReleaseScoreReason[];
}

export function scoreRelease(candidate: ReleaseCandidate, request: ScoringRequest): ScoredRelease {
  const reasons: ReleaseScoreReason[] = [];

  reasons.push(matchReason(candidate, request));
  reasons.push(formatReason(resolveFormats(candidate), request));

  const sizeReason = sizeReasonFor(candidate, request);
  if (sizeReason) reasons.push(sizeReason);

  if (candidate.seeders !== null) {
    reasons.push({ code: 'seeders', points: round(seederScore(candidate.seeders)), detail: String(candidate.seeders) });
  }

  if (candidate.freeleech) reasons.push({ code: 'freeleech', points: WEIGHTS.freeleech });
  if (candidate.fileCount !== undefined && candidate.fileCount > SEVERAL_BOOKS_SUSPICION_THRESHOLD) {
    reasons.push({ code: 'likelySeveralBooks', points: WEIGHTS.likelySeveralBooks, detail: String(candidate.fileCount) });
  }
  if (releaseIsAbridged(candidate) === true) reasons.push({ code: 'abridged', points: WEIGHTS.abridged });

  const total = reasons.reduce((sum, reason) => sum + reason.points, 0);
  return { candidate, score: Math.max(0, Math.min(100, round(total))), reasons };
}

export function toReleaseItem(scored: ScoredRelease, indexerName: string, request: ScoringRequest): ReleaseCandidateItem {
  const { candidate } = scored;
  const formats = orderByPreference(resolveFormats(candidate), request.preferredFormats);
  const fileCount = candidate.primaryFileCount ?? candidate.fileCount ?? null;
  const base = {
    indexerId: candidate.indexerId,
    indexerName,
    guid: candidate.guid,
    title: candidate.title,
    infoUrl: candidate.infoUrl ?? null,
    sizeBytes: candidate.sizeBytes,
    seeders: candidate.seeders,
    leechers: candidate.leechers,
    format: formats[0] ?? null,
    formats,
    language: resolveLanguage(candidate),
    narrators: candidate.narrators ?? [],
    series: (candidate.series ?? []).map((entry) => ({ name: entry.name, position: entry.position ?? null })),
    abridged: releaseIsAbridged(candidate),
    dramatized: candidate.dramatized ?? false,
    grabs: candidate.grabs ?? null,
    hasCover: candidate.coverUrl !== undefined,
    fileCount,
    freeleech: candidate.freeleech ?? false,
    vipOnly: candidate.vipOnly ?? false,
    alreadyGrabbed: candidate.alreadyGrabbed ?? false,
    publishedAt: candidate.publishedAt ?? null,
    audio: candidate.audio ?? null,
  };

  // Matched on the shape the picker will show rather than on the raw candidate, so the tier an
  // approver reads on a row is the one the automation used to choose it.
  const tier = matchReleaseTier(base, request.tiers);
  return {
    ...base,
    score: scored.score,
    tier,
    tierName: tier === null ? null : (request.tiers[tier]?.name ?? null),
    profileMismatch: tier === null ? explainReleaseProfileMismatch(base, request.tiers) : null,
    reasons: scored.reasons,
  };
}

/**
 * A matching ISBN is decisive, but only for a release that also looks like the requested work at
 * all. It is decisive because nothing puts an ISBN in a release name by accident; the qualifier is
 * there because a catalogue puts one in an identifier column on purpose, and a catalogue can be
 * wrong. Library Genesis prints every ISBN it holds against a row, so one recorded against the
 * wrong book used to score a full match and lead the picker ahead of the right one, with no other
 * signal able to outweigh it.
 *
 * Title and author agreement is the qualifier. The decorated release name is cleaned before a
 * symmetric comparison so an exact work stays exact after its author, year and format are removed,
 * while a sequel or a picture book that merely contains the requested title loses points.
 */
function matchReason(candidate: ReleaseCandidate, request: ScoringRequest): ReleaseScoreReason {
  const authors = request.authors.filter(Boolean);
  const plainCandidate = inPlainSpelling(candidate);
  const plainRequest = { ...request, title: plainSpelling(request.title), authors: authors.map(plainSpelling) };
  const titleScore = Math.max(titleSimilarity(candidate, request), titleSimilarity(plainCandidate, plainRequest));
  const authorScore =
    authors.length > 0 ? Math.max(authorSimilarity(candidate, authors), authorSimilarity(plainCandidate, plainRequest.authors)) : null;
  const candidateSeriesIndex = [candidate.bookTitle, candidate.title]
    .filter((title): title is string => Boolean(title?.trim()))
    .map((title) => inferSeriesPositionFromTitle(title, request.seriesName))
    .find((position) => position !== null);
  // What the source states wins over what the title suggests: "Books 1-16" in a pack's name reads
  // as book one, while the stated range says the requested book is in there.
  const seriesMismatch =
    statedSeriesMismatch(candidate, request) ??
    (request.seriesIndex !== null && candidateSeriesIndex !== undefined && !sameSeriesPosition(request.seriesIndex, candidateSeriesIndex));

  const requestedIsbns = [...request.isbns, normalizeMetadataIsbn(request.isbn13), normalizeMetadataIsbn(request.isbn10)].filter(Boolean);
  if (requestedIsbns.length > 0 && (titleScore > 0 || (authorScore ?? 0) > 0)) {
    // The stated field first, then the release name. Both go through `extractIsbns`, which is what
    // makes the stated one safe to read: MyAnonaMouse puts `ASIN:B08G9PRS1K` in the same field, and
    // an ASIN carries no ten- or thirteen-digit run for the pattern to find.
    const releaseIsbns = [...extractIsbns(candidate.isbn ?? ''), ...extractIsbns(candidate.title)];
    if (releaseIsbns.some((isbn) => requestedIsbns.includes(isbn))) {
      return { code: 'isbnMatch', points: WEIGHTS.match };
    }
  }

  // A known different volume must stay below the minimum auto-grab floor even when every other
  // signal is perfect. It remains visible in the picker for a person who deliberately wants it.
  if (seriesMismatch) return { code: 'titleMatch', points: 0 };

  const combined = authorScore === null ? titleScore : titleScore * TITLE_WEIGHT + authorScore * AUTHOR_WEIGHT;
  return {
    code: authorScore !== null && authorScore > 0 && titleScore > 0 ? 'authorMatch' : 'titleMatch',
    points: round(combined * WEIGHTS.match),
  };
}

/**
 * A name as a release spells it. Title comparison drops the mark from an umlaut, which reads
 * "Schätzing" as "schatzing" and leaves it unequal to the "Schaetzing" of a release name, so both
 * sides are compared this way as well. "Schatzing" still agrees through the ordinary comparison.
 */
function plainSpelling(value: string): string {
  return toPlainLatin(spellOutUmlauts(value));
}

function inPlainSpelling(candidate: ReleaseCandidate): ReleaseCandidate {
  return {
    ...candidate,
    title: plainSpelling(candidate.title),
    bookTitle: candidate.bookTitle && plainSpelling(candidate.bookTitle),
    author: candidate.author && plainSpelling(candidate.author),
  };
}

/**
 * Whether the position the source states in the requested series leaves the requested book out:
 * "3" when book 5 was asked for, or a pack's "1-4" when it was book 9. Null where the source states
 * no position in that series, or one this cannot read, which leaves the title to decide.
 */
function statedSeriesMismatch(candidate: ReleaseCandidate, request: ScoringRequest): boolean | null {
  if (request.seriesIndex === null || !request.seriesName?.trim()) return null;
  const position = candidate.series?.find((series) => sameSeriesName(series.name, request.seriesName))?.position?.trim();
  if (!position) return null;

  const single = parseSeriesPosition(position);
  if (single !== null) return !holdsRequested(single, single, request.seriesIndex);

  const covered = positionCovers(position, request.seriesIndex);
  return covered === null ? null : !covered;
}

/** "1-16, 13.5" read as ranges and single books. Null where any part is not one of those. */
function positionCovers(position: string, index: number): boolean | null {
  let covers = false;
  for (const part of position.split(',').map((value) => value.trim())) {
    const range = /^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/.exec(part);
    if (range) {
      if (holdsRequested(Number(range[1]), Number(range[2]), index)) covers = true;
      continue;
    }
    const single = parseSeriesPosition(part);
    if (single === null) return null;
    if (holdsRequested(single, single, index)) covers = true;
  }
  return covers;
}

/**
 * Whether positions `from` to `to` can hold the requested book. A request keeps a whole number and
 * the request form drops the fraction, so a novella numbered 3.5 is asked for as 3: a whole-number
 * request stands for anything from that number up to the next, and the title tells 3 from 3.5.
 */
function holdsRequested(from: number, to: number, requested: number): boolean {
  if (!Number.isInteger(requested)) return requested >= from && requested <= to;
  return to >= requested && from < requested + 1;
}

/**
 * What the source says, and otherwise what the release name says: a torznab feed has no field for
 * it, but "(Abridged)" in a title is not there by accident. Null where neither says anything.
 */
export function releaseIsAbridged(candidate: ReleaseCandidate): boolean | null {
  if (candidate.abridged !== undefined) return candidate.abridged;
  if (/\babridged\b/i.test(candidate.title)) return true;
  return /\bunabridged\b/i.test(candidate.title) ? false : null;
}

/**
 * Compares the work, not the scene label. A requested number is retained because it may be the
 * whole identity of a title such as 1984; other bare numbers are years, series positions or
 * version flags. Requested author tokens are removed only where they are not also title tokens.
 */
function titleSimilarity(candidate: ReleaseCandidate, request: ScoringRequest): number {
  if (candidate.bookTitle?.trim()) return symmetricTitleSimilarity(request.title, candidate.bookTitle);

  const requestedTokens = new Set(significantTokens(tokenizeTitleText(normalizeTitleText(request.title))));
  const authorTokens = new Set(request.authors.flatMap((author) => significantTokens(tokenizeTitleText(normalizeTitleText(author)))));
  const candidateTokens = tokenizeTitleText(normalizeTitleText(candidate.title));
  const hasTerminalReleaseGroup = /-\s*[\p{L}\p{N}]{2,20}$/u.test(candidate.title.trim());
  const comparable = candidateTokens.filter((token, index) => {
    if (requestedTokens.has(token)) return true;
    if (authorTokens.has(token) || RELEASE_TITLE_NOISE.has(token)) return false;
    if (/^\d+(?:\.\d+)?$/.test(token) || /^(?:v|ver|version)\d+$/.test(token)) return false;
    if (hasTerminalReleaseGroup && index === candidateTokens.length - 1) return false;
    return true;
  });

  return symmetricTitleSimilarity(request.title, comparable.join(' '));
}

/** An author embedded in a decorated release name is still an exact author signal. */
function authorSimilarity(candidate: ReleaseCandidate, authors: string[]): number {
  if (candidate.author?.trim()) {
    return Math.max(...authors.map((author) => symmetricTitleSimilarity(author, candidate.author!)));
  }

  const candidateTokens = new Set(tokenizeTitleText(normalizeTitleText(candidate.title)));
  return Math.max(
    ...authors.map((author) => {
      const tokens = significantTokens(tokenizeTitleText(normalizeTitleText(author)));
      if (tokens.length === 0) return 0;
      return tokens.filter((token) => candidateTokens.has(token)).length / tokens.length;
    }),
  );
}

function formatReason(formats: string[], request: ScoringRequest): ReleaseScoreReason {
  if (formats.length === 0) return { code: 'unknownFormat', points: WEIGHTS.unknownFormat };

  const preferred = request.preferredFormats.map((value) => value.toLowerCase());
  // A release carrying both a preferred format and an acceptable one is a preferred release.
  const match = formats.find((format) => preferred.includes(format));
  if (match) return { code: 'preferredFormat', points: WEIGHTS.preferredFormat, detail: match };
  return { code: 'knownFormat', points: WEIGHTS.acceptableFormat, detail: formats[0] };
}

function sizeReasonFor(candidate: ReleaseCandidate, request: ScoringRequest): ReleaseScoreReason | null {
  if (candidate.sizeBytes === null || candidate.sizeBytes <= 0) return null;

  const range = SIZE_RANGES[request.mediaKind];
  const withinRange = candidate.sizeBytes >= range.min && candidate.sizeBytes <= range.max;
  return withinRange
    ? { code: 'expectedSize', points: WEIGHTS.expectedSize }
    : { code: 'suspiciousSize', points: WEIGHTS.suspiciousSize, detail: formatBytes(candidate.sizeBytes) };
}

/** Log-scaled: the gap between 1 and 20 seeders matters, the gap between 200 and 400 does not. */
function seederScore(seeders: number): number {
  if (seeders <= 0) return 0;
  return WEIGHTS.seeders * Math.min(1, Math.log10(seeders + 1) / Math.log10(SEEDER_SATURATION + 1));
}

/**
 * The first format the indexer stated, in its own order. What the grab records, and deliberately
 * not what the picker leads with: see `orderByPreference` for why those differ.
 */
export function resolveFormat(candidate: ReleaseCandidate): string | null {
  return resolveFormats(candidate)[0] ?? null;
}

/**
 * Preferred formats first, in the order the request prefers them, with everything else keeping
 * the indexer's order behind them.
 *
 * The indexer's own order is not a ranking. MyAnonaMouse publishes `filetypes` alphabetically, so
 * a release holding an epub, a mobi and an azw3 led with "azw3" and was labelled and faceted as
 * an AZW3 release, which then hid it from a filter on the very format the approver asked for.
 */
function orderByPreference(formats: string[], preferredFormats: string[]): string[] {
  const preferred = preferredFormats.map((value) => value.toLowerCase());
  const rank = (format: string): number => {
    const index = preferred.indexOf(format);
    return index === -1 ? preferred.length : index;
  };
  // Stable, so formats of equal rank keep the order the indexer stated them in.
  return [...formats].sort((a, b) => rank(a) - rank(b));
}

/**
 * Every format the release claims. The stated field wins where it names any known format, since a
 * tracker that lists file types is more reliable than a scene name; some list several at once.
 */
function resolveFormats(candidate: ReleaseCandidate): string[] {
  const stated = tokenize(candidate.format?.replace(/^\./, '') ?? '');
  if (stated.length > 0) return stated;
  return tokenize(candidate.title);
}

/** Source order, so the format a release names first is the one shown and recorded. */
function tokenize(text: string): string[] {
  const formats: string[] = [];
  for (const token of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (FORMAT_TOKENS.includes(token) && !formats.includes(token)) formats.push(token);
  }
  return formats;
}

/**
 * Codes recognised inside a release title's bracketed flags. Deliberately a strict allowlist of
 * three-letter codes rather than anything `normalizeLanguage` would accept: it truncates an
 * unknown token to two letters, which would read "[VIP]" as Vietnamese and "[HQ]" as nothing at
 * all. A token we do not recognise must leave the language unstated, because the filter then
 * skips rather than rejecting a release for a language it invented.
 *
 * `lit` is excluded despite being Lithuanian: it is also the Microsoft Reader format, and
 * "[EPUB / LIT]" is far more common on a book tracker than a Lithuanian release. It used to be
 * excluded by being in `FORMAT_TOKENS`; BookOrbit does not import Microsoft Reader files, so it is
 * no longer a format we recognise, and the exclusion has to be stated outright or the same title
 * starts reading as Lithuanian.
 */
const NON_LANGUAGE_TITLE_TOKENS: ReadonlySet<string> = new Set(['lit']);

const TITLE_LANGUAGE_TOKENS: ReadonlySet<string> = new Set(
  [
    ...Object.keys(ISO_639_2_TO_1),
    // Codes that truncate to the right two letters on their own, so they never needed a mapping.
    'eng',
    'fre',
    'fra',
    'afr',
    'bos',
    'epo',
    'gle',
    'glg',
    'lat',
    'ltz',
    'mlt',
    'nno',
    'nob',
    'swa',
    'tam',
    'tel',
    'urd',
  ].filter((code) => !FORMAT_TOKENS.includes(code) && !NON_LANGUAGE_TITLE_TOKENS.has(code)),
);

/**
 * What language the release claims. The stated field wins; otherwise the title's bracketed flags
 * are read, because a torznab proxy publishes the language there and not as an attribute at all.
 * Measured against Prowlarr, which titles a release "... by Andy Weir [DUT / M4B]": without this
 * fallback `candidate.language` is undefined for every release it returns, and the hard filter in
 * `rejectRelease` silently stops running rather than failing.
 *
 * Three-letter codes are considered only inside brackets. Full language names are also accepted
 * when immediately followed by a release label such as RETAIL or EPUB, which distinguishes a
 * scene flag such as `DANiSH.RETAiL` from a book whose title happens to contain "Danish".
 */
export function resolveLanguage(candidate: ReleaseCandidate): string | null {
  if (candidate.language) return candidate.language;

  for (const bracketed of candidate.title.matchAll(/\[([^\]]*)\]/g)) {
    for (const part of bracketed[1].split('/')) {
      const token = part.trim();
      if (TITLE_LANGUAGE_TOKENS.has(token.toLowerCase())) return token;
    }
  }

  const sceneTokens = tokenizeTitleText(normalizeTitleText(candidate.title));
  for (let index = 0; index < sceneTokens.length - 1; index++) {
    const language = SCENE_LANGUAGE_NAMES.get(sceneTokens[index]);
    if (language && RELEASE_TITLE_NOISE.has(sceneTokens[index + 1])) return language;
  }
  return null;
}

/**
 * Every ISBN a release names, in both spellings where a printed one has two.
 *
 * A request holds the canonical ISBN-13 - `canonicalizeBookRequestIsbn` converts a 10 on the way
 * in - while catalogues that predate the 13 print the 10 the book was published under. Without the
 * conversion the two never compare equal, so the decisive sixty-one-point `isbnMatch` was missed
 * on exactly the sources most likely to state an ISBN at all. Checksum-gated: an unvalidated
 * ten-digit run is as likely to be an ASIN or a catalogue number, and converting one would
 * manufacture a 13 that matches a different book.
 */
function extractIsbns(text: string): string[] {
  const matches = text.match(/\b(?:97[89][- ]?)?(?:\d[- ]?){9}[\dxX]\b/g) ?? [];
  const found = new Set<string>();

  for (const match of matches) {
    const isbn = normalizeIsbn(match);
    if (isbn.length !== 10 && isbn.length !== 13) continue;
    found.add(isbn);
    if (isbn.length === 10 && isValidBookRequestIsbn10(isbn)) found.add(bookRequestIsbn10To13(isbn));
  }

  return [...found];
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * MEGABYTE) return `${(bytes / (1024 * MEGABYTE)).toFixed(1)} GB`;
  if (bytes >= MEGABYTE) return `${Math.round(bytes / MEGABYTE)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function round(value: number): number {
  return Math.round(value);
}
