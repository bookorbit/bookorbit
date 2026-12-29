import { EPUB_BOOK_FILE_WRITE_FIELDS } from '@bookorbit/types';
import { XMLParser, XMLBuilder } from 'fast-xml-parser';
import { type BookWritePayload, type BookWritePayloadKey, publishedDateText } from '../../interfaces/book-write-payload.interface';
import { EPUB_PROVIDER_IDENTIFIER_SCHEMES } from '../../file-write.constants';
import { BOOKORBIT_NS_PREFIX as APP_WRITE_NAMESPACE, BOOKORBIT_NS_URI as APP_NS_URI } from '../shared/bookorbit-ns';
import { resolveFieldsWritten } from '../shared/resolve-fields-written';
import {
  attr,
  createIdMinter,
  DC_NS_URI,
  getChildNodes,
  getNodeAttrs,
  localName,
  makeEmptyNode,
  makeTextNode,
  nodeTagName,
  type OrderedNode,
} from './epub-opf-nodes';
import {
  isRewrittenOnEverySave,
  MAIN_TITLE_ID,
  reconcileMetadata,
  SERIES_COLLECTION_ID,
  SUBTITLE_ID,
  type ReconciledMetadata,
} from './epub-opf-reconciler';

const writerParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: false,
  preserveOrder: true,
  isArray: (name) => ['dc:creator', 'dc:identifier', 'dc:subject', 'dc:title', 'meta', 'item', 'link', 'reference'].includes(name),
  textNodeName: '#text',
  allowBooleanAttributes: true,
  // Everything the writer does not replace is written back from this parse, so it must come
  // through as it was: number parsing turns an identifier like 0441172717 into 441172717, and an
  // undecoded character reference (&#169;) has its ampersand escaped again on the way out.
  parseTagValue: false,
  htmlEntities: true,
});

const writerBuilder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  preserveOrder: true,
  textNodeName: '#text',
  suppressBooleanAttributes: false,
});

const EPUB_WRITABLE_FIELDS = new Set<BookWritePayloadKey>(EPUB_BOOK_FILE_WRITE_FIELDS);
const CUSTOM_METADATA_PREFIX = `${APP_WRITE_NAMESPACE}:custom:`;
const OPF_NS_URI = 'http://www.idpf.org/2007/opf';

function creatorId(name: string): string {
  return (
    'creator-' +
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 30)
  );
}

function detectEpubVersion(pkg: Record<string, unknown>): 3 | 2 {
  const version = attr(pkg, '@_version');
  if (version.startsWith('3')) return 3;
  if (version.startsWith('2')) return 2;
  throw new Error(`Unsupported EPUB version: "${version || '(missing)'}"`);
}

function getUniqueIdentifierRef(pkg: Record<string, unknown>): string {
  return attr(pkg, '@_unique-identifier') || 'uid';
}

function getPackageNode(parsed: OrderedNode[]): { pkgNode: OrderedNode; pkgTag: string; pkgAttrs: Record<string, unknown> } | null {
  for (let i = 0; i < parsed.length; i++) {
    const node = parsed[i] as Record<string, unknown>;
    const pkgTag = nodeTagName(node);
    if (localName(pkgTag) === 'package') {
      const attrs = (node[':@'] ?? {}) as Record<string, unknown>;
      return { pkgNode: node, pkgTag, pkgAttrs: attrs };
    }
  }
  return null;
}

function findMetadata(pkgContent: OrderedNode[]): { node: OrderedNode; tag: string; children: OrderedNode[] } | null {
  for (const node of pkgContent) {
    const tag = nodeTagName(node);
    if (localName(tag) === 'metadata') {
      return { node, tag, children: (node[tag] as OrderedNode[]) ?? [] };
    }
  }
  return null;
}

function childTag(parentTag: string, name: string): string {
  const separatorIndex = parentTag.indexOf(':');
  return separatorIndex === -1 ? name : `${parentTag.slice(0, separatorIndex)}:${name}`;
}

// Writes the values the file does not hold yet, in front of the ones it does.
function buildFreshMetadata(
  { missing: payload, movedTitle, movedAuthors, sortTitle }: ReconciledMetadata,
  epubVersion: 3 | 2,
  metaTag: string,
  mintId: (base: string) => string,
): OrderedNode[] {
  const nodes: OrderedNode[] = [...movedTitle];

  // dc:title
  if (payload.title != null) {
    if (epubVersion === 3) {
      const id = mintId(MAIN_TITLE_ID);
      nodes.push(makeTextNode('dc:title', payload.title, { '@_id': id }));
      nodes.push(makeTextNode(metaTag, 'main', { '@_refines': `#${id}`, '@_property': 'title-type' }));
      if (sortTitle.newTitleRefinement) {
        nodes.push(makeTextNode(metaTag, sortTitle.newTitleRefinement, { '@_refines': `#${id}`, '@_property': 'file-as' }));
      }
    } else {
      nodes.push(makeTextNode('dc:title', payload.title));
    }
  }

  if (sortTitle.calibreMeta) {
    nodes.push(makeEmptyNode(metaTag, { '@_name': 'calibre:title_sort', '@_content': sortTitle.calibreMeta }));
  }

  // subtitle (EPUB3 as second dc:title, EPUB2 as bookorbit:subtitle meta)
  if (payload.subtitle != null) {
    if (epubVersion === 3) {
      const id = mintId(SUBTITLE_ID);
      nodes.push(makeTextNode('dc:title', payload.subtitle, { '@_id': id }));
      nodes.push(makeTextNode(metaTag, 'subtitle', { '@_refines': `#${id}`, '@_property': 'title-type' }));
    } else {
      nodes.push(makeEmptyNode(metaTag, { '@_name': `${APP_WRITE_NAMESPACE}:subtitle`, '@_content': payload.subtitle }));
    }
  }

  // dc:creator for each author
  if (payload.authors?.length) {
    for (const author of payload.authors) {
      const inFile = movedAuthors.get(author);
      if (inFile) {
        nodes.push(...inFile);
        continue;
      }
      const fileAs = author.sortName ?? author.name;
      if (epubVersion === 3) {
        const id = mintId(creatorId(author.name));
        nodes.push(makeTextNode('dc:creator', author.name, { '@_id': id }));
        nodes.push(makeTextNode(metaTag, 'aut', { '@_refines': `#${id}`, '@_property': 'role', '@_scheme': 'marc:relators' }));
        nodes.push(makeTextNode(metaTag, fileAs, { '@_refines': `#${id}`, '@_property': 'file-as' }));
      } else {
        nodes.push(
          makeTextNode('dc:creator', author.name, {
            '@_opf:role': 'aut',
            '@_opf:file-as': fileAs,
          }),
        );
      }
    }
  }

  // dc:description
  if (payload.description != null) {
    nodes.push(makeTextNode('dc:description', payload.description));
  }

  // dc:publisher
  if (payload.publisher != null) {
    nodes.push(makeTextNode('dc:publisher', payload.publisher));
  }

  const publicationDate = resolvePublicationDate(payload);
  if (publicationDate != null) {
    nodes.push(makeTextNode('dc:date', publicationDate));
  }

  // dc:language
  if (payload.language != null) {
    nodes.push(makeTextNode('dc:language', payload.language));
  }

  // dc:subject per genre
  if (payload.genres?.length) {
    for (const g of payload.genres) {
      nodes.push(makeTextNode('dc:subject', g));
    }
  }

  // ISBN identifiers
  if (payload.isbn13 != null) {
    nodes.push(makeTextNode('dc:identifier', `urn:isbn:${payload.isbn13}`));
  }

  if (payload.isbn10 != null) {
    if (epubVersion === 3) {
      nodes.push(makeTextNode(metaTag, payload.isbn10, { '@_property': `${APP_WRITE_NAMESPACE}:isbn10` }));
    } else {
      nodes.push(makeEmptyNode(metaTag, { '@_name': `${APP_WRITE_NAMESPACE}:isbn10`, '@_content': payload.isbn10 }));
    }
  }

  // Provider identifiers — opf:scheme attribute style (interoperable with Calibre and most readers)
  for (const field of EPUB_PROVIDER_IDENTIFIER_KEYS) {
    const value = payload[field];
    if (typeof value === 'string' && value !== '') {
      nodes.push(makeTextNode('dc:identifier', value, { '@_opf:scheme': EPUB_PROVIDER_IDENTIFIER_SCHEMES[field] }));
    }
  }

  // Series - dual write (Calibre EPUB2 + EPUB3 belongs-to-collection)
  if (payload.seriesName != null) {
    nodes.push(makeEmptyNode(metaTag, { '@_name': 'calibre:series', '@_content': payload.seriesName }));
    if (payload.seriesIndex != null) {
      nodes.push(makeEmptyNode(metaTag, { '@_name': 'calibre:series_index', '@_content': String(payload.seriesIndex) }));
    }

    const collectionId = mintId(SERIES_COLLECTION_ID);
    nodes.push(makeTextNode(metaTag, payload.seriesName, { '@_id': collectionId, '@_property': 'belongs-to-collection' }));
    nodes.push(makeTextNode(metaTag, 'series', { '@_refines': `#${collectionId}`, '@_property': 'collection-type' }));
    if (payload.seriesIndex != null) {
      nodes.push(makeTextNode(metaTag, String(payload.seriesIndex), { '@_refines': `#${collectionId}`, '@_property': 'group-position' }));
    }
  }

  // pageCount
  if (payload.pageCount != null) {
    if (epubVersion === 3) {
      nodes.push(makeTextNode(metaTag, String(payload.pageCount), { '@_property': `${APP_WRITE_NAMESPACE}:page_count` }));
    } else {
      nodes.push(makeEmptyNode(metaTag, { '@_name': `${APP_WRITE_NAMESPACE}:page_count`, '@_content': String(payload.pageCount) }));
    }
  }

  // rating
  if (payload.rating != null) {
    if (epubVersion === 3) {
      nodes.push(makeTextNode(metaTag, String(payload.rating), { '@_property': `${APP_WRITE_NAMESPACE}:rating` }));
    } else {
      nodes.push(makeEmptyNode(metaTag, { '@_name': `${APP_WRITE_NAMESPACE}:rating`, '@_content': String(payload.rating) }));
    }
  }

  // tags as JSON
  if (payload.tags?.length) {
    const tagsJson = JSON.stringify(payload.tags);
    if (epubVersion === 3) {
      nodes.push(makeTextNode(metaTag, tagsJson, { '@_property': `${APP_WRITE_NAMESPACE}:tags` }));
    } else {
      nodes.push(makeEmptyNode(metaTag, { '@_name': `${APP_WRITE_NAMESPACE}:tags`, '@_content': tagsJson }));
    }
  }

  // Custom metadata
  for (const entry of payload.customMetadata ?? []) {
    if (entry.value === null || entry.value === undefined) continue;
    const property = `${CUSTOM_METADATA_PREFIX}${entry.key}`;
    const value = String(entry.value);
    if (epubVersion === 3) {
      nodes.push(makeTextNode(metaTag, value, { '@_property': property }));
    } else {
      nodes.push(makeEmptyNode(metaTag, { '@_name': property, '@_content': value }));
    }
  }

  // EPUB3: dcterms:modified is required
  if (epubVersion === 3) {
    nodes.push(makeTextNode(metaTag, new Date().toISOString(), { '@_property': 'dcterms:modified' }));
  }

  return nodes;
}

export function build(opfXml: string, payload: BookWritePayload): { newOpfXml: string; fieldsWritten: string[] } {
  const parsed = writerParser.parse(opfXml) as OrderedNode[];
  const pkgResult = getPackageNode(parsed);
  if (!pkgResult) throw new Error('Cannot find <package> element in OPF');

  const { pkgNode, pkgTag, pkgAttrs } = pkgResult;
  const epubVersion = detectEpubVersion(pkgAttrs);

  // Ensure bookorbit namespace prefix is declared on the <package> element for EPUB3.
  // pkgAttrs is a live reference to the :@ object inside the parsed tree, so
  // mutating it directly is sufficient - no need to walk children.
  if (epubVersion === 3) {
    const existingPrefix = attr(pkgAttrs, '@_prefix');
    const nsDecl = `${APP_WRITE_NAMESPACE}: ${APP_NS_URI}`;
    if (!existingPrefix.includes(`${APP_WRITE_NAMESPACE}:`)) {
      pkgAttrs['@_prefix'] = existingPrefix ? `${existingPrefix} ${nsDecl}` : nsDecl;
    }
  }

  // An unprefixed <package> without a default namespace (epubBuilder writes `mlns=` for `xmlns=`)
  // leaves every package element in no namespace. Once xmlns:opf is bound below, namespace-aware
  // readers such as foliate look for OPF elements by namespace and find no <spine>.
  if (!pkgTag.includes(':') && !attr(pkgAttrs, '@_xmlns')) {
    pkgAttrs['@_xmlns'] = OPF_NS_URI;
  }

  // Ensure xmlns:opf is declared so opf:scheme attributes on dc:identifier (and opf:role/opf:file-as
  // on dc:creator in EPUB2) resolve to a bound namespace. Many EPUB3 files omit this declaration;
  // adding it to <package> is valid and covers the whole subtree.
  if (!attr(pkgAttrs, '@_xmlns:opf')) {
    pkgAttrs['@_xmlns:opf'] = OPF_NS_URI;
  }

  // Some EPUBs scope xmlns:dc to each dc:* element. Rebuilding metadata removes those
  // declarations, so bind the regenerated elements from their common package ancestor.
  if (!attr(pkgAttrs, '@_xmlns:dc')) {
    pkgAttrs['@_xmlns:dc'] = DC_NS_URI;
  }

  const pkgContent = getChildNodes(pkgNode);
  const metadata = findMetadata(pkgContent);
  if (!metadata) throw new Error('Cannot find <metadata> element in OPF');

  const metaTag = childTag(metadata.tag, 'meta');
  // Only a title that has to be given an id asks for one before the reconciled nodes are known.
  let idForTitle: ((base: string) => string) | undefined;
  const reconciled = reconcileMetadata(metadata.children, payload, {
    epubVersion,
    uniqueIdentifierId: getUniqueIdentifierRef(pkgAttrs),
    metaTag,
    ancestorAttrs: [getNodeAttrs(metadata.node), pkgAttrs],
    mintId: (base) => (idForTitle ??= createIdMinter([...pkgContent.filter((node) => node !== metadata.node), ...metadata.children]))(base),
  });
  const { kept, movedTitle, movedAuthors } = reconciled;
  const mintId = createIdMinter([
    ...pkgContent.filter((node) => node !== metadata.node),
    ...kept,
    ...movedTitle,
    ...[...movedAuthors.values()].flat(),
  ]);

  // BookOrbit's own entries are written anew on every save. Behind everything else they keep their
  // place, so saving twice gives the same document.
  const freshNodes = buildFreshMetadata(reconciled, epubVersion, metaTag, mintId);
  metadata.node[metadata.tag] = [
    ...freshNodes.filter((node) => !isRewrittenOnEverySave(node)),
    ...kept,
    ...freshNodes.filter((node) => isRewrittenOnEverySave(node)),
  ];

  const newOpfXml = String(writerBuilder.build(parsed));

  const customFieldsWritten = (payload.customMetadata ?? [])
    .filter((entry) => entry.value !== null && entry.value !== undefined)
    .map((entry) => `customMetadata:${entry.key}`);

  const fieldsWritten = resolveFieldsWritten(payload, EPUB_WRITABLE_FIELDS).filter((field) => field !== 'sortTitle' || reconciled.sortTitle.written);
  return { newOpfXml, fieldsWritten: [...fieldsWritten, ...customFieldsWritten] };
}

type EpubProviderIdentifierKey = keyof typeof EPUB_PROVIDER_IDENTIFIER_SCHEMES;
const EPUB_PROVIDER_IDENTIFIER_KEYS = Object.keys(EPUB_PROVIDER_IDENTIFIER_SCHEMES) as EpubProviderIdentifierKey[];

function resolvePublicationDate(payload: BookWritePayload): string | null {
  const date = publishedDateText(payload);
  if (date) return date;
  if (payload.publishedYear != null) return `${payload.publishedYear}-01-01`;
  return null;
}
