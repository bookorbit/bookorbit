import { formatSeriesIndex, type MetadataSeriesMembership, type SeriesKind, type SeriesUnit, seriesRunOf } from '@bookorbit/types';

/** A series membership as naming reads it: the provider shape plus the volume and kind only a saved book has. */
export type PatternSeriesMembership = MetadataSeriesMembership & { volumeIndex?: string | null; kind?: SeriesKind };

/**
 * The metadata a naming pattern can draw on. Every consumer reads these same field names
 * off its own row shape, so callers pass the row through rather than mapping it field by
 * field. The ISBN token prefers ISBN-13 and falls back to ISBN-10.
 */
export interface PatternTokenMetadata {
  title?: string | null;
  subtitle?: string | null;
  publisher?: string | null;
  language?: string | null;
  isbn13?: string | null;
  isbn10?: string | null;
  publishedYear?: number | null;
  originalPublishedYear?: number | null;
  seriesMemberships?: readonly PatternSeriesMembership[] | null;
  seriesName?: string | null;
  seriesIndex?: string | null;
  /** The primary series' unit and volume, for files not saved yet; a saved book carries them on its first membership. */
  seriesUnit?: SeriesUnit | null;
  seriesVolumeIndex?: string | null;
}

export interface PatternTokenInput {
  metadata: PatternTokenMetadata;
  authors?: string[];
  narrators?: string[];
  originalStem: string;
  format: string;
  libraryName?: string | null;
  mediaOverlayAvailable?: boolean | null;
}

export function patternReferencesToken(pattern: string, token: string): boolean {
  for (const match of pattern.matchAll(/\{([^}:]+)(?::[^}]+)?}/g)) {
    if (match[1] === token) return true;
  }
  return false;
}

/** Whether the pattern names the primary series' volume, which an incoming file has to be read for. */
export function patternReferencesPrimaryVolume(pattern: string): boolean {
  return patternReferencesToken(pattern, 'volume') || patternReferencesToken(pattern, 'volume[0]');
}

/**
 * Builds the token map every naming pattern resolves against. This is the single place a
 * new token is added: upload, rename, bulk rename, move, Book Dock, download and the
 * KOReader catalogue all resolve patterns through it, and a token wired into only some of
 * them fails silently, producing a wrong path rather than an error.
 *
 * Absent values are left out rather than set to an empty string. `replacePlaceholders`
 * treats the two identically, and omitting them keeps the map readable in logs.
 */
export function buildPatternTokens(input: PatternTokenInput): Record<string, string> {
  const { metadata, authors = [], narrators = [], originalStem, format, libraryName, mediaOverlayAvailable } = input;
  const tokens: Record<string, string> = { originalFilename: originalStem, extension: format };

  if (libraryName) tokens['library'] = libraryName;
  if (metadata.title) tokens['title'] = metadata.title;
  if (metadata.subtitle) tokens['subtitle'] = metadata.subtitle;
  if (metadata.publisher) tokens['publisher'] = metadata.publisher;
  if (metadata.language) tokens['language'] = metadata.language;
  const isbn = metadata.isbn13?.trim() || metadata.isbn10?.trim();
  if (isbn) tokens['isbn'] = isbn;
  if (metadata.publishedYear) tokens['year'] = String(metadata.publishedYear);
  if (metadata.originalPublishedYear != null) tokens['firstPublishedYear'] = String(metadata.originalPublishedYear);
  const memberships = metadata.seriesMemberships ?? [];
  const primary = metadata.seriesName || metadata.seriesIndex != null ? metadata : memberships[0];
  if (primary?.seriesName) tokens['series'] = primary.seriesName;
  const seriesIndex = formatSeriesIndex(primary?.seriesIndex ?? null);
  if (seriesIndex) tokens['seriesIndex'] = seriesIndex;
  const volume = formatSeriesIndex(
    metadata.seriesVolumeIndex != null
      ? seriesRunOf(metadata.seriesUnit, metadata.seriesVolumeIndex)
      : seriesRunOf(memberships[0]?.unit, memberships[0]?.volumeIndex),
  );
  if (volume) tokens['volume'] = volume;
  for (let position = 1; position < memberships.length; position++) {
    const membership = memberships[position];
    tokens[`series[${position}]`] = membership.seriesName;
    const index = formatSeriesIndex(membership.seriesIndex ?? null);
    if (index) tokens[`seriesIndex[${position}]`] = index;
    const membershipVolume = formatSeriesIndex(seriesRunOf(membership.unit, membership.volumeIndex));
    if (membershipVolume) tokens[`volume[${position}]`] = membershipVolume;
  }
  if (authors.length > 0) tokens['authors'] = authors.join(', ');
  if (narrators.length > 0) tokens['narrators'] = narrators.join(', ');
  if (format.toLowerCase() === 'epub' && mediaOverlayAvailable === true) tokens['readaloud'] = 'readaloud';

  return tokens;
}
