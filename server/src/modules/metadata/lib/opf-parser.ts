import { XMLParser } from 'fast-xml-parser';
import { parseSeriesIndex } from '@bookorbit/types';
import {
  isAuthorCreator,
  isNarratorCreator,
  pickOpfIdentifier,
  readCalibreSeriesIndex,
  readCreatorRoles,
  readOpfIdentifier,
} from '../../../common/utils/opf-metadata.utils';
import { parsePublishedDateKey, parsePublishedYear } from '../../../common/utils/published-date.utils';

export interface ParsedOpf {
  title: string | null;
  /** The Sort Title the file carries for its main title: an EPUB 3 `file-as` refinement, else Calibre's `calibre:title_sort`. */
  sortTitle: string | null;
  subtitle: string | null;
  description: string | null;
  isbn10: string | null;
  isbn13: string | null;
  publisher: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  language: string | null;
  pageCount: number | null;
  rating: number | null;
  seriesName: string | null;
  seriesIndex: string | null;
  authors: { name: string; sortName: string | null }[];
  narrators: string[];
  genres: string[];
  tags: string[];
  googleBooksId: string | null;
  goodreadsId: string | null;
  amazonId: string | null;
  hardcoverId: string | null;
  hardcoverEditionId: string | null;
  openLibraryId: string | null;
  ranobedbId: string | null;
  koboId: string | null;
  lubimyczytacId: string | null;
  aladinId: string | null;
  itunesId: string | null;
  customMetadata: Record<string, string>;
  coverHref: string | null;
  /** Raw `rendition:layout` value; `pre-paginated` marks a fixed-layout book such as a comic. */
  renditionLayout: string | null;
}

/**
 * Extensions a converter leaves behind when it names `dc:title` after the file it was handed
 * rather than after the book. Common enough on redistributed EPUBs to be worth undoing: one seen
 * in the wild carried `D:\wwwroot\cleverpdf-web\523660\Circe - Madeline Miller.epub`, which
 * matches against no provider at all.
 */
const FILE_NAMED_TITLE = /^(?:.*[\\/])?([^\\/]+)\.(?:epub|kepub|mobi|azw3?|azw|fb2|pdf|djvu|lit|rtf|txt|cbz|cbr|cb7|cbt)$/i;

/**
 * A title that is really a path or a filename, reduced to the part that could be a title.
 *
 * The extension is what proves it. A real title may contain a slash or a colon, so neither is
 * enough on its own, but none ends in `.epub`. Anything else is returned untouched, because a
 * title BookOrbit does not understand is still the one the book claims.
 */
function titleFromFileName(value: string): string {
  const stem = FILE_NAMED_TITLE.exec(value.trim())?.[1];
  if (!stem) return value;
  const cleaned = stem.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || value;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  isArray: (name) => ['creator', 'contributor', 'identifier', 'subject', 'title', 'meta', 'item', 'reference'].includes(name),
  textNodeName: '#text',
  allowBooleanAttributes: true,
  htmlEntities: true,
  parseTagValue: false, // keep all values as strings to preserve ISBNs with leading zeroes
});

function toArray<T>(val: T | T[] | undefined): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function getText(node: unknown): string {
  if (typeof node === 'string') return node.trim();
  if (typeof node === 'object' && node !== null && '#text' in node) {
    return String((node as Record<string, unknown>)['#text']).trim();
  }
  return '';
}

function parseYear(raw: string): number | null {
  return parsePublishedYear(raw) ?? null;
}

function parseNumber(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseBookOrbitTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => String(item).trim()).filter(Boolean);
  } catch {
    return raw
      .split(/[,;]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
}

// Calibre stores custom-column values in a `calibre:user_metadata` JSON blob keyed by column name,
// each value carrying the actual value under `#value#`. Used only to fill page count / subtitle / extra tags when null/empty.
function parseCalibreUserMetadata(raw: string | null): { pageCount: number | null; subtitle: string | null; extraTags: string[] } {
  const empty = { pageCount: null, subtitle: null, extraTags: [] };
  if (!raw) return empty;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return empty;

  const cols = parsed as Record<string, unknown>;
  const columnValue = (key: string): unknown => {
    const col = cols[key];
    return typeof col === 'object' && col !== null && '#value#' in col ? (col as Record<string, unknown>)['#value#'] : undefined;
  };
  const coercePageCount = (v: unknown): number | null => {
    if (v === undefined || v === null) return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  };
  const coerceExtraTags = (v: unknown): string[] => {
    if (v === undefined || v === null) return [];
    if (Array.isArray(v)) return v.map((item) => String(item).trim()).filter(Boolean);
    if (typeof v === 'string')
      return v
        .split(v.includes('|') ? '|' : ',')
        .map((item) => item.trim())
        .filter(Boolean);
    return [];
  };

  const pageCount = coercePageCount(columnValue('#pagecount')) ?? coercePageCount(columnValue('#page_count'));
  const subRaw = columnValue('#subtitle');
  const subtitle = typeof subRaw === 'string' && subRaw.trim() ? subRaw.trim() : null;
  const extraTags = coerceExtraTags(columnValue('#extra_tags'));
  return { pageCount, subtitle, extraTags };
}

// Build a map of id → array of refining meta nodes (EPUB 3).
function buildRefineMap(metas: unknown[]): Map<string, unknown[]> {
  const map = new Map<string, unknown[]>();
  for (const meta of metas) {
    if (typeof meta !== 'object' || meta === null) continue;
    const m = meta as Record<string, unknown>;
    const refines = m['@_refines'];
    if (typeof refines === 'string') {
      const id = refines.startsWith('#') ? refines.slice(1) : refines;
      if (!map.has(id)) map.set(id, []);
      map.get(id)!.push(meta);
    }
  }
  return map;
}

function getRefineValue(refines: Map<string, unknown[]>, id: string, property: string): string | null {
  const nodes = refines.get(id) ?? [];
  for (const node of nodes) {
    const m = node as Record<string, unknown>;
    if (m['@_property'] === property) return getText(m);
  }
  return null;
}

function getRefineValues(refines: Map<string, unknown[]>, id: string, property: string): string[] {
  const values: string[] = [];
  for (const node of refines.get(id) ?? []) {
    const m = node as Record<string, unknown>;
    if (m['@_property'] === property) values.push(getText(m));
  }
  return values;
}

function readMainTitleSortTitle(titleNode: unknown, refines: Map<string, unknown[]>, idCounts: Map<string, number>): string | null {
  if (typeof titleNode !== 'object' || titleNode === null) return null;
  const id = (titleNode as Record<string, unknown>)['@_id'];
  if (typeof id !== 'string' || !id || idCounts.get(id) !== 1) return null;
  if (getRefineValues(refines, id, 'title-type').includes('subtitle')) return null;
  return getRefineValues(refines, id, 'file-as').find(Boolean) ?? null;
}

/** How many metadata elements declare each `id`; a refinement cannot name one element when an id is shared. */
function countElementIds(metadata: Record<string, unknown>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of Object.values(metadata)) {
    for (const node of toArray(value)) {
      if (typeof node !== 'object' || node === null) continue;
      const id = (node as Record<string, unknown>)['@_id'];
      if (typeof id === 'string' && id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

export function parseOpf(xml: string): ParsedOpf {
  const root = parser.parse(xml) as Record<string, unknown>;
  const pkg = (root['package'] ?? root['opf:package'] ?? {}) as Record<string, unknown>;
  const metadata = (pkg['metadata'] ?? pkg['opf:metadata'] ?? {}) as Record<string, unknown>;

  const rawMetas = toArray(metadata['meta']);
  const refineMap = buildRefineMap(rawMetas);

  // ── Calibre/EPUB2 named metas ──────────────────────────────────────────────
  function namedMeta(name: string): string | null {
    for (const m of rawMetas) {
      if (typeof m !== 'object' || m === null) continue;
      const mo = m as Record<string, unknown>;
      if (mo['@_name'] === name) {
        const content = mo['@_content'];
        return (typeof content === 'string' ? content : '').trim() || null;
      }
    }
    return null;
  }

  function propertyMeta(property: string): string | null {
    for (const m of rawMetas) {
      if (typeof m !== 'object' || m === null) continue;
      const mo = m as Record<string, unknown>;
      if (mo['@_property'] === property) {
        return getText(m) || null;
      }
    }
    return null;
  }

  const calibreUser = parseCalibreUserMetadata(propertyMeta('calibre:user_metadata'));

  // ── Titles ─────────────────────────────────────────────────────────────────
  let title: string | null = null;
  let subtitle: string | null = null;
  let mainTitleNode: unknown = null;

  const rawTitles = toArray(metadata['title']);
  if (rawTitles.length === 1) {
    mainTitleNode = rawTitles[0];
    title = getText(mainTitleNode);
  } else if (rawTitles.length > 1) {
    // EPUB 3: look for title-type refinements.
    for (const t of rawTitles) {
      const mo = (typeof t === 'object' && t !== null ? t : {}) as Record<string, unknown>;
      const id = mo['@_id'] as string | undefined;
      const type = id ? getRefineValue(refineMap, id, 'title-type') : null;
      if (type === 'subtitle') subtitle = getText(t);
      else if (title === null) {
        mainTitleNode = t;
        title = getText(t);
      }
    }
    if (title === null) {
      mainTitleNode = rawTitles[0];
      title = getText(mainTitleNode);
    }
  }
  if (title) title = titleFromFileName(title);
  subtitle ??= namedMeta('bookorbit:subtitle');
  subtitle ??= calibreUser.subtitle;

  // ── Sort title ─────────────────────────────────────────────────────────────
  // Only the element the parser took as the main title can carry it: a `file-as` that refines the
  // subtitle, a creator, or nothing says nothing about this title, and an id several elements share
  // does not identify one of them.
  const sortTitle = readMainTitleSortTitle(mainTitleNode, refineMap, countElementIds(metadata)) ?? namedMeta('calibre:title_sort');

  // ── Authors and narrators ──────────────────────────────────────────────────
  const authors: { name: string; sortName: string | null }[] = [];
  const narrators: string[] = [];
  const seenNarrators = new Set<string>();

  // A roleless <dc:creator> is an author by EPUB 2 convention, but a roleless <dc:contributor> is
  // not: contributors carry packaging tools (`bkp`) and other incidentals, so only an explicit
  // narrator role is taken from them.
  const collectPerson = (node: unknown, allowAuthor: boolean): void => {
    const mo = (typeof node === 'object' && node !== null ? node : {}) as Record<string, unknown>;
    const name = getText(node);
    if (!name) return;

    const id = mo['@_id'] as string | undefined;
    // EPUB 3: role via refines
    const roles3 = id ? getRefineValues(refineMap, id, 'role') : [];
    // EPUB 2: opf:role attribute
    const role2 = (mo['@_opf:role'] ?? mo['@_role']) as string | undefined;
    const roles = readCreatorRoles(roles3, role2);

    if (isNarratorCreator(roles)) {
      const key = name.toLowerCase();
      if (!seenNarrators.has(key)) {
        seenNarrators.add(key);
        narrators.push(name);
      }
    }

    if (!allowAuthor || !isAuthorCreator(roles)) return; // skip editors, illustrators, etc.

    // EPUB 3: file-as via refines; EPUB 2: opf:file-as attribute
    const sortName = (id ? getRefineValue(refineMap, id, 'file-as') : null) ?? ((mo['@_opf:file-as'] ?? mo['@_file-as'] ?? null) as string | null);

    authors.push({ name, sortName: sortName?.trim() || null });
  };

  for (const creator of toArray(metadata['creator'])) collectPerson(creator, true);
  for (const contributor of toArray(metadata['contributor'])) collectPerson(contributor, false);

  // ── Identifiers → ISBN + provider IDs ─────────────────────────────────────
  const identifiers = toArray(metadata['identifier']).flatMap((ident) => {
    const mo = (typeof ident === 'object' && ident !== null ? ident : {}) as Record<string, unknown>;
    return readOpfIdentifier((mo['@_opf:scheme'] ?? mo['@_scheme'] ?? '') as string, getText(ident));
  });

  const isbn13 = pickOpfIdentifier(identifiers, 'isbn13');
  let isbn10 = pickOpfIdentifier(identifiers, 'isbn10');
  isbn10 ??= propertyMeta('bookorbit:isbn10') ?? namedMeta('bookorbit:isbn10');

  // ── Genres and tags ────────────────────────────────────────────────────────
  const genres = toArray(metadata['subject']).map(getText).filter(Boolean);
  const tagsFromMeta = parseBookOrbitTags(propertyMeta('bookorbit:tags') ?? namedMeta('bookorbit:tags'));
  const tags = [...new Set([...tagsFromMeta, ...calibreUser.extraTags])];
  let pageCount = parseNumber(propertyMeta('bookorbit:page_count') ?? namedMeta('bookorbit:page_count'));
  pageCount ??= calibreUser.pageCount;
  const rating = parseNumber(propertyMeta('bookorbit:rating') ?? namedMeta('bookorbit:rating'));
  const customMetadata = collectCustomMetadata(rawMetas);

  // ── Series (Calibre EPUB2, then EPUB3) ────────────────────────────────────
  let seriesName: string | null = namedMeta('calibre:series');
  let seriesIndex: string | null = null;
  const rawSeriesIdx = namedMeta('calibre:series_index');
  if (rawSeriesIdx) {
    seriesIndex = readCalibreSeriesIndex(rawSeriesIdx);
  }

  if (!seriesName) {
    // EPUB 3: belongs-to-collection
    for (const m of rawMetas) {
      if (typeof m !== 'object' || m === null) continue;
      const mo = m as Record<string, unknown>;
      if (mo['@_property'] === 'belongs-to-collection') {
        seriesName = getText(m);
        const id = mo['@_id'] as string | undefined;
        if (id) {
          const pos = getRefineValue(refineMap, id, 'group-position');
          if (pos) seriesIndex = parseSeriesIndex(pos);
        }
        break;
      }
    }
  }

  // ── Scalar fields ──────────────────────────────────────────────────────────
  const descriptionNode = toArray(metadata['description'])[0];
  const description = getText(descriptionNode) || null;
  const publisher = getText(toArray(metadata['publisher'])[0]) || null;
  const language = getText(toArray(metadata['language'])[0]) || null;

  const rawDate = toArray(metadata['date'])[0];
  const rawDateText = rawDate ? getText(rawDate) : null;
  const publishedDate = rawDateText ? (parsePublishedDateKey(rawDateText) ?? null) : null;
  const publishedYear = rawDateText ? parseYear(rawDateText) : null;

  // ── Cover href (for sidecar OPFs linking to a sibling image file) ──────────
  // Priority 1: EPUB2 <guide><reference type="cover" href="..."/>
  // Priority 2: EPUB3 <manifest><item properties="cover-image" href="..."/>
  // Priority 3: Calibre <meta name="cover" content="manifest-item-id"/> -> manifest lookup
  let coverHref: string | null = null;

  const guide = (pkg['guide'] ?? {}) as Record<string, unknown>;
  for (const ref of toArray(guide['reference'])) {
    const ro = (typeof ref === 'object' && ref !== null ? ref : {}) as Record<string, unknown>;
    const type = ((ro['@_type'] as string | undefined) ?? '').toLowerCase().trim();
    if (type === 'cover') {
      const href = ((ro['@_href'] as string | undefined) ?? '').trim();
      if (href) {
        coverHref = href;
        break;
      }
    }
  }

  const manifest = (pkg['manifest'] ?? {}) as Record<string, unknown>;
  const manifestItems = toArray(manifest['item']);

  if (!coverHref) {
    for (const item of manifestItems) {
      const io = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
      const props = ((io['@_properties'] as string | undefined) ?? '').split(/\s+/);
      if (props.includes('cover-image')) {
        const href = ((io['@_href'] as string | undefined) ?? '').trim();
        if (href) {
          coverHref = href;
          break;
        }
      }
    }
  }

  if (!coverHref) {
    const coverItemId = namedMeta('cover');
    if (coverItemId) {
      for (const item of manifestItems) {
        const io = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
        if ((io['@_id'] as string | undefined) === coverItemId) {
          const href = ((io['@_href'] as string | undefined) ?? '').trim();
          if (href) {
            coverHref = href;
            break;
          }
        }
      }
    }
  }

  return {
    title: title || null,
    sortTitle,
    subtitle: subtitle || null,
    description,
    isbn10,
    isbn13,
    publisher,
    publishedDate,
    publishedYear,
    language: language || null,
    pageCount,
    rating,
    seriesName: seriesName || null,
    seriesIndex,
    authors,
    narrators,
    genres,
    tags,
    googleBooksId: pickOpfIdentifier(identifiers, 'googleBooksId'),
    goodreadsId: pickOpfIdentifier(identifiers, 'goodreadsId'),
    amazonId: pickOpfIdentifier(identifiers, 'amazonId'),
    hardcoverId: pickOpfIdentifier(identifiers, 'hardcoverId'),
    hardcoverEditionId: pickOpfIdentifier(identifiers, 'hardcoverEditionId'),
    openLibraryId: pickOpfIdentifier(identifiers, 'openLibraryId'),
    ranobedbId: pickOpfIdentifier(identifiers, 'ranobedbId'),
    koboId: pickOpfIdentifier(identifiers, 'koboId'),
    lubimyczytacId: pickOpfIdentifier(identifiers, 'lubimyczytacId'),
    aladinId: pickOpfIdentifier(identifiers, 'aladinId'),
    itunesId: pickOpfIdentifier(identifiers, 'itunesId'),
    customMetadata,
    coverHref,
    renditionLayout: propertyMeta('rendition:layout'),
  };
}

function collectCustomMetadata(rawMetas: unknown[]): Record<string, string> {
  const custom: Record<string, string> = {};
  const prefix = 'bookorbit:custom:';
  for (const meta of rawMetas) {
    if (typeof meta !== 'object' || meta === null) continue;
    const node = meta as Record<string, unknown>;
    const name = typeof node['@_name'] === 'string' ? node['@_name'] : '';
    const property = typeof node['@_property'] === 'string' ? node['@_property'] : '';
    const keySource = name.startsWith(prefix) ? name : property.startsWith(prefix) ? property : '';
    if (!keySource) continue;
    const key = keySource.slice(prefix.length);
    if (!/^[a-z0-9][a-z0-9_]{0,99}$/.test(key)) continue;
    const content = typeof node['@_content'] === 'string' ? node['@_content'].trim() : getText(meta);
    if (content) custom[key] = content;
  }
  return custom;
}
