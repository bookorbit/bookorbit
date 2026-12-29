import { parseSeriesIndex } from '@bookorbit/types';

import { boundProviderId, type ProviderIdField } from './provider-id.utils';

/**
 * How BookOrbit reads an OPF package. Both the reader and the EPUB writer go by these rules: the
 * writer may only replace what the reader took from the file, so the two must agree on what that is.
 */

type OpfProviderIdField = Extract<
  ProviderIdField,
  | 'googleBooksId'
  | 'goodreadsId'
  | 'amazonId'
  | 'hardcoverId'
  | 'hardcoverEditionId'
  | 'openLibraryId'
  | 'ranobedbId'
  | 'koboId'
  | 'lubimyczytacId'
  | 'aladinId'
  | 'itunesId'
>;

export type OpfIdentifierField = 'isbn10' | 'isbn13' | OpfProviderIdField;

/** One value a dc:identifier holds for a BookOrbit field. The lowest rank wins, then document order. */
export interface OpfIdentifierClaim {
  field: OpfIdentifierField;
  value: string;
  rank: number;
}

const SCHEME_RANK = 0;
const URN_RANK = 1;
const PREFIX_RANK = 2;

interface ProviderNames {
  /** Values of the opf:scheme attribute, the form BookOrbit writes. */
  schemes: readonly string[];
  /** `urn:<name>:` in the text, the form earlier BookOrbit versions wrote. */
  urns: readonly string[];
  /** `<name>:` in the text of an identifier without a scheme, the form Calibre 9.x (opf3) writes. */
  prefixes: readonly string[];
}

const named = (...names: string[]): ProviderNames => ({ schemes: names, urns: names, prefixes: names });

const PROVIDERS: Record<OpfProviderIdField, ProviderNames> = {
  googleBooksId: named('google'),
  goodreadsId: named('goodreads'),
  amazonId: { ...named('amazon'), prefixes: ['amazon', 'asin', 'mobi-asin'] },
  hardcoverId: named('hardcover'),
  hardcoverEditionId: named('hardcover_edition', 'hardcover-edition', 'hardcoveredition'),
  openLibraryId: named('openlibrary'),
  ranobedbId: named('ranobedb'),
  koboId: named('kobo'),
  lubimyczytacId: named('lubimyczytac'),
  aladinId: named('aladin'),
  itunesId: named('itunes'),
};

const PROVIDER_FIELDS = Object.keys(PROVIDERS) as OpfProviderIdField[];

function parseIsbn(raw: string): { field: 'isbn10' | 'isbn13'; value: string } | null {
  const digits = raw.replace(/[^\dX]/gi, '');
  if (digits.length === 13) return { field: 'isbn13', value: digits };
  if (digits.length === 10) return { field: 'isbn10', value: digits };
  return null;
}

// An OPF is untrusted input: a scheme attribute only claims what a value is. Anything that cannot
// fit the column is not the identifier it claims to be, so it is dropped here rather than left to
// fail the metadata write or reappear as a 400 the next time the user saves the book by hand.
function readProviderId(field: OpfProviderIdField, raw: string): string | null {
  const { urns, prefixes } = PROVIDERS[field];
  const lower = raw.toLowerCase();
  const prefix = [...urns.map((urn) => `urn:${urn}:`), ...prefixes.map((name) => `${name}:`)].find((candidate) => lower.startsWith(candidate));
  const value = prefix ? raw.slice(prefix.length).trim() : raw;
  return value ? (boundProviderId(field, value) ?? null) : null;
}

/** Every BookOrbit field a dc:identifier fills. Empty for one BookOrbit has no field for, such as a DOI. */
export function readOpfIdentifier(rawScheme: string, rawValue: string): OpfIdentifierClaim[] {
  const scheme = rawScheme.toLowerCase().trim();
  const value = rawValue.trim();
  const lower = value.toLowerCase();
  if (!value) return [];

  const claims: OpfIdentifierClaim[] = [];

  const looksLikeBareIsbn = scheme === '' && /^[\d\s-]{9,17}$/.test(value) && /^\d{9}[\dX]$|^\d{13}$/.test(value.replace(/[\s-]/g, ''));
  if (scheme === 'isbn' || lower.includes('isbn') || looksLikeBareIsbn) {
    const isbn = parseIsbn(value);
    if (isbn) claims.push({ ...isbn, rank: SCHEME_RANK });
  }

  const barePrefix = scheme === '' && !lower.startsWith('urn:') && lower.includes(':') ? lower.slice(0, lower.indexOf(':')) : null;
  for (const field of PROVIDER_FIELDS) {
    const { schemes, urns, prefixes } = PROVIDERS[field];
    const rank = schemes.includes(scheme)
      ? SCHEME_RANK
      : urns.some((urn) => lower.startsWith(`urn:${urn}:`))
        ? URN_RANK
        : barePrefix !== null && prefixes.includes(barePrefix)
          ? PREFIX_RANK
          : null;
    const id = rank === null ? null : readProviderId(field, value);
    if (rank !== null && id !== null) claims.push({ field, value: id, rank });
  }

  return claims;
}

/** The value a scan takes for a field from the claims of all identifiers, in document order. */
export function pickOpfIdentifier(claims: readonly OpfIdentifierClaim[], field: OpfIdentifierField): string | null {
  let picked: OpfIdentifierClaim | null = null;
  for (const claim of claims) {
    if (claim.field === field && (picked === null || claim.rank < picked.rank)) picked = claim;
  }
  return picked?.value ?? null;
}

// MARC relator `nrt`, plus the spelled-out word some writers emit instead of the code.
const NARRATOR_ROLES = new Set(['nrt', 'narrator']);

function normalizeCreatorRole(role: string | null | undefined): string {
  const trimmed = role?.trim().toLowerCase() ?? '';
  const withoutPath = trimmed.split('/').at(-1) ?? '';
  return withoutPath.split(':').at(-1) ?? '';
}

/** Roles of a creator or contributor: the EPUB 3 refinements when it has any, else its role attribute. */
export function readCreatorRoles(refinedRoles: readonly string[], roleAttribute: string | null | undefined): string[] {
  return (refinedRoles.length > 0 ? refinedRoles : [roleAttribute]).map(normalizeCreatorRole).filter(Boolean);
}

/** A dc:creator without a role is an author by EPUB 2 convention. */
export function isAuthorCreator(roles: readonly string[]): boolean {
  return roles.length === 0 || roles.includes('aut');
}

export function isNarratorCreator(roles: readonly string[]): boolean {
  return roles.some((role) => NARRATOR_ROLES.has(role));
}

export function readCalibreSeriesIndex(raw: string): string | null {
  const parsed = parseSeriesIndex(raw);
  if (parsed === null) return null;

  // Calibre serializes whole-number series positions with a single `.0`; other
  // fractional digits are exact user-facing labels and must remain untouched.
  return /^\d+\.0$/.test(parsed) ? parsed.slice(0, -2) : parsed;
}
