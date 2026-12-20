import { parseSeriesIndex } from '@bookorbit/types';

import { normalizeMetadataText, normalizeMetadataTextKey } from '../../../../common/utils/metadata-text-normalize.utils';
import {
  isAuthorCreator,
  pickOpfIdentifier,
  readCalibreSeriesIndex,
  readCreatorRoles,
  readOpfIdentifier,
  type OpfIdentifierField,
} from '../../../../common/utils/opf-metadata.utils';
import { parsePublishedDateKey, parsePublishedYear } from '../../../../common/utils/published-date.utils';
import { EPUB_PROVIDER_IDENTIFIER_SCHEMES } from '../../file-write.constants';
import type { BookWritePayload } from '../../interfaces/book-write-payload.interface';
import { BOOKORBIT_NS_PREFIX } from '../shared/bookorbit-ns';
import {
  attr,
  getNodeAttrs,
  getNodeText,
  isDublinCore,
  localName,
  makeTextNode,
  nodeTagName,
  refinedId,
  setNodeText,
  type OrderedNode,
} from './epub-opf-nodes';

export const MAIN_TITLE_ID = 't-main';
export const SUBTITLE_ID = 't-sub';
export const SERIES_COLLECTION_ID = 'series-col';
const CALIBRE_TITLE_SORT = 'calibre:title_sort';

const MANAGED_DC = new Set(['title', 'creator', 'description', 'publisher', 'date', 'language', 'subject', 'identifier']);
const IDENTIFIER_FIELDS: readonly OpfIdentifierField[] = [
  'isbn10',
  'isbn13',
  ...(Object.keys(EPUB_PROVIDER_IDENTIFIER_SCHEMES) as (keyof typeof EPUB_PROVIDER_IDENTIFIER_SCHEMES)[]),
];

type Author = NonNullable<BookWritePayload['authors']>[number];

export interface ReconciledMetadata {
  /** What stays where it is, in document order. New elements go in front of it. */
  kept: OrderedNode[];
  /** The payload without the values the kept elements already hold. */
  missing: BookWritePayload;
  /** The title the file already has, when it has to be moved in front of a new subtitle. */
  movedTitle: OrderedNode[];
  /** Authors the file already has, when they have to be moved to give the authors their order. */
  movedAuthors: Map<Author, OrderedNode[]>;
  sortTitle: SortTitleWrite;
}

/** What a save does with the Sort Title; whatever the file already holds is updated in place by the reconciler. */
export interface SortTitleWrite {
  /** False when the stored value is blank or the file's own value is protected: the save leaves the file's Sort Title as it is. */
  written: boolean;
  /** The text for a calibre:title_sort meta the file does not have yet. */
  calibreMeta: string | null;
  /** The text for a file-as refinement on a main title this save creates. */
  newTitleRefinement: string | null;
}

export interface ReconcileOptions {
  epubVersion: 3 | 2;
  uniqueIdentifierId: string;
  metaTag: string;
  ancestorAttrs: Record<string, unknown>[];
  /** Hands out an id nothing in the package has or refers to. */
  mintId: (base: string) => string;
}

/**
 * Works out what a save has to change in the package metadata. An element that still says what
 * BookOrbit holds stays, with the metas refining it, and so does an element a scan takes nothing
 * from: a creator who is not an author, a DOI, the date of a modification. An element whose value
 * was changed or cleared goes. Only what is then missing has to be written.
 *
 * A scan reads one value where a file may hold several, such as a second language or ISBN. The
 * others stay behind the new value, and go once the field is cleared: a scan would read them next.
 */
export function reconcileMetadata(children: OrderedNode[], payload: BookWritePayload, options: ReconcileOptions): ReconciledMetadata {
  const source = new SourceMetadata(children, options);
  const missing: BookWritePayload = { ...payload };

  const movedTitle = reconcileTitles(source, payload, missing, options);
  const movedAuthors = reconcileAuthors(source, payload, missing, options);
  const sortTitle = reconcileSortTitle(source, payload, missing, options);
  reconcileDescription(source, payload, missing);
  reconcileRepeatable(source, payload, missing, 'publisher');
  reconcileRepeatable(source, payload, missing, 'language');
  reconcileDate(source, payload, missing);
  reconcileGenres(source, payload, missing);
  reconcileIdentifiers(source, payload, missing);
  reconcileSeries(source, payload, missing);

  const remaining = new Set(source.remaining());
  const moved = new Set([...movedTitle, ...[...movedAuthors.values()].flat()]);
  return {
    kept: [...remaining].filter((node) => !moved.has(node)),
    missing,
    movedTitle: movedTitle.filter((node) => remaining.has(node)),
    movedAuthors: new Map([...movedAuthors].map(([author, nodes]) => [author, nodes.filter((node) => remaining.has(node))])),
    sortTitle,
  };
}

interface SourceElement {
  node: OrderedNode;
  id: string;
  text: string;
  /** The metas refining it, in document order. */
  refinements: OrderedNode[];
}

class SourceMetadata {
  private readonly nodes: OrderedNode[];
  private readonly refinementsById = new Map<string, OrderedNode[]>();
  private readonly idCounts = new Map<string, number>();
  private readonly dropped = new Set<OrderedNode>();
  private readonly uidNode: OrderedNode | undefined;

  constructor(
    children: OrderedNode[],
    private readonly options: ReconcileOptions,
  ) {
    this.nodes = [...children];
    for (const node of children) {
      const id = attr(getNodeAttrs(node), '@_id');
      if (id) this.idCounts.set(id, (this.idCounts.get(id) ?? 0) + 1);
      if (isMeta(node) && refinedId(node)) this.refinementsOf(refinedId(node)).push(node);
    }
    this.uidNode = children.find(
      (node) => this.dublinCoreName(node) === 'identifier' && attr(getNodeAttrs(node), '@_id') === options.uniqueIdentifierId,
    );
  }

  /** The Dublin Core elements of that name which hold a value. */
  elements(name: string): SourceElement[] {
    return this.nodes.filter((node) => this.dublinCoreName(node) === name && getNodeText(node) !== '').map((node) => this.describe(node));
  }

  metas(attribute: '@_name' | '@_property', value: string): SourceElement[] {
    return this.nodes.filter((node) => isMeta(node) && attr(getNodeAttrs(node), attribute) === value).map((node) => this.describe(node));
  }

  /** Ids are unique in a valid file. Where one is not, refinements cannot be told apart. */
  hasSharedId({ id }: SourceElement): boolean {
    return (this.idCounts.get(id) ?? 0) > 1;
  }

  drop(elements: SourceElement[]): void {
    this.dropNodes(elements.map((element) => element.node));
  }

  dropNodes(nodes: OrderedNode[]): void {
    for (const node of nodes) if (node !== this.uidNode) this.dropped.add(node);
  }

  isDropped({ node }: SourceElement): boolean {
    return this.dropped.has(node);
  }

  addRefinement({ node, id }: SourceElement, added: OrderedNode): void {
    this.nodes.splice(this.nodes.indexOf(node) + 1, 0, added);
    this.refinementsOf(id).unshift(added);
  }

  remaining(): OrderedNode[] {
    this.dropNodes(this.nodes.filter((node) => isRewrittenOnEverySave(node) || (this.dublinCoreName(node) !== null && getNodeText(node) === '')));
    this.dropOrphanedRefinements();
    this.dropRepeatedRefinements();
    return this.nodes.filter((node) => !this.dropped.has(node));
  }

  // A refinement goes with the element it refines. The ids BookOrbit gives out are always included:
  // earlier versions left their refinements behind when the title or subtitle itself was removed.
  private dropOrphanedRefinements(): void {
    const survivingIds = new Set(this.nodes.filter((node) => !this.dropped.has(node)).map((node) => attr(getNodeAttrs(node), '@_id')));
    const gone = [...this.dropped].map((node) => attr(getNodeAttrs(node), '@_id'));
    const queue = [...gone, MAIN_TITLE_ID, SUBTITLE_ID, SERIES_COLLECTION_ID].filter((id) => id !== '' && !survivingIds.has(id));

    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      for (const node of this.refinementsOf(id)) {
        if (this.dropped.has(node)) continue;
        this.dropped.add(node);
        const ownId = attr(getNodeAttrs(node), '@_id');
        if (ownId) queue.push(ownId);
      }
    }
  }

  // Earlier versions added another copy of a title's refinements on every save.
  private dropRepeatedRefinements(): void {
    const seen = new Set<string>();
    for (const node of this.nodes) {
      if (!isMeta(node) || refinedId(node) === '' || this.dropped.has(node)) continue;
      const serialized = JSON.stringify(node);
      if (seen.has(serialized)) this.dropped.add(node);
      seen.add(serialized);
    }
  }

  private dublinCoreName(node: OrderedNode): string | null {
    const tag = nodeTagName(node);
    const name = localName(tag);
    return MANAGED_DC.has(name) && isDublinCore(tag, [getNodeAttrs(node), ...this.options.ancestorAttrs]) ? name : null;
  }

  private describe(node: OrderedNode): SourceElement {
    const id = attr(getNodeAttrs(node), '@_id');
    return { node, id, text: getNodeText(node), refinements: id ? this.refinementsOf(id) : [] };
  }

  private refinementsOf(id: string): OrderedNode[] {
    const refinements = this.refinementsById.get(id) ?? [];
    this.refinementsById.set(id, refinements);
    return refinements;
  }
}

function reconcileTitles(
  source: SourceMetadata,
  payload: BookWritePayload,
  missing: BookWritePayload,
  { epubVersion }: ReconcileOptions,
): OrderedNode[] {
  const { subtitles, mainTitles } = splitTitles(source);

  if (isSameText(subtitles.at(-1)?.text, payload.subtitle)) missing.subtitle = null;
  else source.drop(subtitles);

  if (!isSameText(mainTitles[0]?.text, payload.title)) {
    source.drop(mainTitles);
    return [];
  }

  missing.title = null;
  const subtitleIsNew = epubVersion === 3 && missing.subtitle != null;
  return subtitleIsNew ? [mainTitles[0].node, ...mainTitles[0].refinements] : [];
}

function splitTitles(source: SourceMetadata): { subtitles: SourceElement[]; mainTitles: SourceElement[] } {
  const titles = source.elements('title');
  const subtitles = titles.length > 1 ? titles.filter((title) => refinement(title, 'title-type') === 'subtitle') : [];
  return { subtitles, mainTitles: titles.filter((title) => !subtitles.includes(title)) };
}

function reconcileAuthors(
  source: SourceMetadata,
  payload: BookWritePayload,
  missing: BookWritePayload,
  options: ReconcileOptions,
): Map<Author, OrderedNode[]> {
  const credited = source.elements('creator').filter((creator) => {
    const roles = creator.refinements.filter((node) => attr(getNodeAttrs(node), '@_property') === 'role').map(getNodeText);
    return isAuthorCreator(readCreatorRoles(roles, attributeByLocalName(creator.node, 'role')?.value));
  });

  const reused = new Map<Author, SourceElement>();
  for (const author of payload.authors ?? []) {
    const key = normalizeMetadataTextKey(author.name);
    const creator = credited.find((candidate) => normalizeMetadataTextKey(candidate.text) === key && !source.hasSharedId(candidate));
    if (creator && updateAuthor(source, creator, author, options)) reused.set(author, creator);
  }

  const kept = new Set(reused.values());
  source.drop(credited.filter((creator) => !kept.has(creator)));

  const order = (payload.authors ?? []).map((author) => reused.get(author));
  const inFileOrder = credited.filter((creator) => kept.has(creator));
  if (order.every((creator, index) => creator !== undefined && creator === inFileOrder[index])) {
    missing.authors = [];
    return new Map();
  }

  const isDisplaySequence = (node: OrderedNode) => attr(getNodeAttrs(node), '@_property') === 'display-seq';
  source.dropNodes(inFileOrder.flatMap((creator) => creator.refinements.filter(isDisplaySequence)));
  return new Map([...reused].map(([author, creator]) => [author, [creator.node, ...creator.refinements]]));
}

/** Gives a creator the name and sort name BookOrbit holds. False when the element has nowhere to put the sort name. */
function updateAuthor(source: SourceMetadata, creator: SourceElement, author: Author, { epubVersion, metaTag }: ReconcileOptions): boolean {
  const sortName = normalizeMetadataText(author.sortName);
  const refinedSortName = creator.refinements.find((node) => attr(getNodeAttrs(node), '@_property') === 'file-as');
  const sortNameAttribute = attributeByLocalName(creator.node, 'file-as');

  // No sort name in BookOrbit does not mean somebody cleared it: it belongs to the author, not to this book.
  if (sortName !== null) {
    if (refinedSortName) updateText(refinedSortName, sortName);
    else if (sortNameAttribute) {
      if (!isSameName(sortNameAttribute.value, sortName)) getNodeAttrs(creator.node)[sortNameAttribute.name] = sortName;
    } else if (epubVersion === 2) creator.node[':@'] = { ...getNodeAttrs(creator.node), '@_opf:file-as': sortName };
    else if (creator.id) {
      source.addRefinement(creator, makeTextNode(metaTag, sortName, { '@_refines': `#${creator.id}`, '@_property': 'file-as' }));
    } else return false;
  }

  updateText(creator.node, author.name);
  return true;
}

/**
 * The Sort Title is written as a `file-as` refinement of the main title (EPUB 3) and as Calibre's
 * `calibre:title_sort`, the two places a scan reads it from.
 *
 * The stored value may be one BookOrbit generated without ever reading the file. An automatic value
 * therefore never replaces a different Sort Title the file carries for the title being written; that
 * one is curated data. A value that is manual or embedded, or that the file does not contradict, is
 * written. A missing source counts as automatic. A file whose title is another one describes a
 * title this save replaces, so what it holds is stale and is replaced as well. When the save
 * rewrites a protected title element, the refinement moves to the new one instead of going with the old.
 */
function reconcileSortTitle(source: SourceMetadata, payload: BookWritePayload, missing: BookWritePayload, options: ReconcileOptions): SortTitleWrite {
  missing.sortTitle = null;
  const untouched: SortTitleWrite = { written: false, calibreMeta: null, newTitleRefinement: null };
  const wanted = payload.sortTitle?.trim();
  if (!wanted) return untouched;

  const title = splitTitles(source).mainTitles[0];
  const keptTitle = title && !source.isDropped(title) ? title : undefined;
  const refinable = options.epubVersion === 3 && !(keptTitle && refinement(keptTitle, 'title-type') === 'subtitle');
  // The refinement names its title by id, which a title does not need to have and which must not be shared.
  const refiners = refinable && title && !source.hasSharedId(title) ? title.refinements : [];
  const refinements = refiners.filter((node) => attr(getNodeAttrs(node), '@_property') === 'file-as');
  const calibreMetas = source.metas('@_name', CALIBRE_TITLE_SORT);

  const refined = refinements.map(getNodeText).find(Boolean);
  const carried = [...refinements.map(getNodeText), ...calibreMetas.map(calibreContent)].filter(Boolean);
  const isProtected = (payload.sortTitleSource ?? 'auto') === 'auto' && title !== undefined && isSameName(title.text, payload.title);
  if (isProtected && carried.some((value) => value !== wanted)) {
    return !keptTitle && refined ? { ...untouched, newTitleRefinement: refined } : untouched;
  }

  for (const meta of calibreMetas) {
    if (calibreContent(meta) !== wanted) meta.node[':@'] = { ...getNodeAttrs(meta.node), '@_content': wanted };
  }
  // Whatever form the file already uses is updated in place. The other one is only added to a file that holds neither.
  const holdsNone = refinements.length === 0 && calibreMetas.length === 0;
  const calibreMeta = holdsNone ? wanted : null;
  if (!refinable) return { written: true, calibreMeta, newTitleRefinement: null };
  if (!keptTitle) return { written: true, calibreMeta, newTitleRefinement: holdsNone || refinements.length > 0 ? wanted : null };

  const target = refinements.find((node) => getNodeText(node) !== '') ?? refinements[0];
  if (target) updateText(target, wanted);
  else if (holdsNone && !source.hasSharedId(keptTitle)) {
    const id = keptTitle.id || options.mintId(MAIN_TITLE_ID);
    if (!keptTitle.id) keptTitle.node[':@'] = { ...getNodeAttrs(keptTitle.node), '@_id': id };
    source.addRefinement({ ...keptTitle, id }, makeTextNode(options.metaTag, wanted, { '@_refines': `#${id}`, '@_property': 'file-as' }));
  }
  return { written: true, calibreMeta, newTitleRefinement: null };
}

function calibreContent({ node }: SourceElement): string {
  return attr(getNodeAttrs(node), '@_content').trim();
}

function reconcileDescription(source: SourceMetadata, payload: BookWritePayload, missing: BookWritePayload): void {
  const descriptions = source.elements('description');
  if (isSameText(descriptions[0]?.text, payload.description)) missing.description = null;
  else source.drop(descriptions);
}

function reconcileRepeatable(source: SourceMetadata, payload: BookWritePayload, missing: BookWritePayload, field: 'publisher' | 'language'): void {
  const [first, ...others] = source.elements(field);
  const value = payload[field];
  if (!first) return;

  // Scans used to read nothing at all from a file that names several, so an empty field in
  // BookOrbit does not mean somebody cleared them.
  if (value == null) {
    if (others.length === 0) source.drop([first]);
    return;
  }

  if (isSameName(first.text, value)) {
    missing[field] = null;
    return;
  }
  const repeated = others.filter((element) => isSameName(element.text, value));
  source.drop(repeated.length > 0 ? repeated : [first]);
}

function reconcileDate(source: SourceMetadata, payload: BookWritePayload, missing: BookWritePayload): void {
  const dates = source.elements('date');
  const date = parsePublishedDateKey(dates[0]?.text) ?? null;
  const year = parsePublishedYear(dates[0]?.text) ?? null;

  // A date without a day, such as 1991-07, is stored as its year and stays while that year does.
  const isSame = payload.publishedDate ? date === payload.publishedDate : date === null && year === (payload.publishedYear ?? null);
  if (isSame) {
    missing.publishedDate = null;
    missing.publishedYear = null;
    return;
  }

  const isCleared = !payload.publishedDate && payload.publishedYear == null;
  source.drop(dates.filter((element) => isCleared || isPublicationDate(element)));
}

// EPUB 2 gives a file one date per event. One that names no event is the publication date.
function isPublicationDate({ node }: SourceElement): boolean {
  return ['', 'publication'].includes(attributeByLocalName(node, 'event')?.value.trim().toLowerCase() ?? '');
}

function reconcileGenres(source: SourceMetadata, payload: BookWritePayload, missing: BookWritePayload): void {
  const genres = new Map((payload.genres ?? []).map((genre) => [normalizeMetadataTextKey(genre), genre]));
  const found = new Set<string | null>();

  for (const subject of source.elements('subject')) {
    const key = normalizeMetadataTextKey(subject.text);
    const genre = genres.get(key);
    if (genre === undefined || (found.has(key) && subject.refinements.length === 0)) {
      source.drop([subject]);
      continue;
    }
    updateText(subject.node, genre);
    found.add(key);
  }

  missing.genres = (payload.genres ?? []).filter((genre) => !found.has(normalizeMetadataTextKey(genre)));
}

function reconcileIdentifiers(source: SourceMetadata, payload: BookWritePayload, missing: BookWritePayload): void {
  const identifiers = source.elements('identifier').map((element) => ({
    element,
    claims: readOpfIdentifier(attributeByLocalName(element.node, 'scheme')?.value ?? '', element.text),
  }));
  const currentValue = (field: OpfIdentifierField) =>
    pickOpfIdentifier(
      identifiers.filter(({ element }) => !source.isDropped(element)).flatMap(({ claims }) => claims),
      field,
    );
  const dropHolding = (field: OpfIdentifierField, isUnwanted: (value: string) => boolean) =>
    source.drop(
      identifiers.filter(({ claims }) => claims.some((claim) => claim.field === field && isUnwanted(claim.value))).map(({ element }) => element),
    );

  for (const field of IDENTIFIER_FIELDS) {
    const wanted = normalizeIdentifier(field, payload[field]);
    const current = normalizeIdentifier(field, currentValue(field));
    if (wanted === current) continue;

    // An ISBN-10 is written as a BookOrbit meta, which a scan only looks at when no identifier holds one.
    if (wanted === null || field === 'isbn10') dropHolding(field, () => true);
    else dropHolding(field, (value) => normalizeIdentifier(field, value) === current);
  }

  for (const field of IDENTIFIER_FIELDS) {
    const wanted = normalizeIdentifier(field, payload[field]);
    if (wanted === null || wanted === normalizeIdentifier(field, currentValue(field))) missing[field] = null;
    else dropHolding(field, (value) => normalizeIdentifier(field, value) === wanted);
  }
}

function normalizeIdentifier(field: OpfIdentifierField, value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  const isIsbn = field === 'isbn10' || field === 'isbn13';
  return (isIsbn && trimmed.replace(/[\s-]/g, '').toUpperCase()) || trimmed || null;
}

function reconcileSeries(source: SourceMetadata, payload: BookWritePayload, missing: BookWritePayload): void {
  const nameMetas = source.metas('@_name', 'calibre:series');
  const indexMetas = source.metas('@_name', 'calibre:series_index');
  const collections = source.metas('@_property', 'belongs-to-collection');

  const calibreName = nameMetas[0] ? attr(getNodeAttrs(nameMetas[0].node), '@_content').trim() : '';
  const name = calibreName || (collections[0]?.text ?? '');
  const position = calibreName || !collections[0] ? null : refinement(collections[0], 'group-position');
  const index = position
    ? parseSeriesIndex(position)
    : readCalibreSeriesIndex(indexMetas[0] ? attr(getNodeAttrs(indexMetas[0].node), '@_content') : '');

  if (name === '' && payload.seriesName == null) return;
  if (isSameName(name, payload.seriesName) && index === (payload.seriesIndex ?? null)) {
    missing.seriesName = null;
    missing.seriesIndex = null;
    return;
  }

  const isReplaced = (collection: SourceElement) =>
    payload.seriesName == null ||
    collection.id === SERIES_COLLECTION_ID ||
    isSameName(collection.text, name) ||
    isSameName(collection.text, payload.seriesName);
  source.drop([...nameMetas, ...indexMetas, ...collections.filter(isReplaced)]);
}

function isMeta(node: OrderedNode): boolean {
  return localName(nodeTagName(node)) === 'meta';
}

/** The entries BookOrbit adds under its own prefix, and the date of the last change. */
export function isRewrittenOnEverySave(node: OrderedNode): boolean {
  if (!isMeta(node)) return false;
  const attrs = getNodeAttrs(node);
  const ownPrefix = `${BOOKORBIT_NS_PREFIX}:`;
  return (
    attr(attrs, '@_name').startsWith(ownPrefix) ||
    attr(attrs, '@_property').startsWith(ownPrefix) ||
    (attr(attrs, '@_property') === 'dcterms:modified' && refinedId(node) === '')
  );
}

function refinement(element: SourceElement, property: string): string | null {
  const node = element.refinements.find((candidate) => attr(getNodeAttrs(candidate), '@_property') === property);
  return node ? getNodeText(node) : null;
}

function attributeByLocalName(node: OrderedNode, name: string): { name: string; value: string } | null {
  const entry = Object.entries(getNodeAttrs(node)).find(([key]) => localName(key.replace(/^@_/, '')) === name);
  return entry && typeof entry[1] === 'string' ? { name: entry[0], value: entry[1] } : null;
}

function isSameText(text: string | undefined, value: string | null | undefined): boolean {
  if (text === undefined || value == null) return false;
  return text.replace(/\r\n?/g, '\n') === value.replace(/\r\n?/g, '\n').trim();
}

/** Names are stored with their whitespace collapsed. */
function isSameName(text: string, value: string | null | undefined): boolean {
  const name = normalizeMetadataText(value);
  return name !== null && normalizeMetadataText(text) === name;
}

function updateText(node: OrderedNode, value: string): void {
  if (normalizeMetadataText(getNodeText(node)) !== normalizeMetadataText(value)) setNodeText(node, value);
}
