import { Test } from '@nestjs/testing';
import { XMLParser } from 'fast-xml-parser';

import { OpdsService } from '../opds.service';
import type { OpdsBookEntry } from '../opds-book.service';
import { OPDS_MIME_ACQ, OPDS_MIME_ATOM, OPDS_MIME_NAV, OPDS_MIME_SEARCH } from '../opds-xml.helpers';

const BASE = '/api/v1/opds';

const ATOM_NS = 'http://www.w3.org/2005/Atom';
const DC_NS = 'http://purl.org/dc/terms/';
const OPDS_NS = 'http://opds-spec.org/2010/catalog';
const OPENSEARCH_NS = 'http://a9.com/-/spec/opensearch/1.1/';

const ACQ_REL = 'http://opds-spec.org/acquisition';
const IMAGE_REL = 'http://opds-spec.org/image';
const THUMBNAIL_REL = 'http://opds-spec.org/image/thumbnail';
const FACET_REL = 'http://opds-spec.org/facet';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  isArray: (name) => name === 'entry' || name === 'link' || name === 'author',
});

function parseFeed(xml: string): Record<string, any> {
  const root = parser.parse(xml);
  expect(root.feed).toBeDefined();
  return root.feed;
}

function links(node: Record<string, any>): Array<Record<string, string>> {
  return (node.link ?? []) as Array<Record<string, string>>;
}

function linkByRel(node: Record<string, any>, rel: string): Record<string, string> | undefined {
  return links(node).find((link) => link['@_rel'] === rel);
}

function entries(feed: Record<string, any>): Array<Record<string, any>> {
  return (feed.entry ?? []) as Array<Record<string, any>>;
}

function sampleBook(overrides?: Partial<OpdsBookEntry>): OpdsBookEntry {
  return {
    id: 1,
    title: 'Mistborn: The Final Empire',
    folderPath: '/books/mistborn',
    addedAt: new Date('2025-01-01'),
    updatedAt: new Date('2025-01-02'),
    description: 'A fantasy novel by Brandon Sanderson',
    seriesId: 1,
    seriesName: 'Mistborn',
    seriesIndex: '1',
    language: 'en',
    publisher: 'Tor Books',
    isbn13: '9780765311788',
    hasCover: true,
    authors: ['Brandon Sanderson'],
    files: [{ id: 10, format: 'epub' }],
    ...overrides,
  };
}

function assertFeedEssentials(xml: string, feed: Record<string, any>) {
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  expect(feed['@_xmlns']).toBe(ATOM_NS);
  expect(feed['@_xmlns:dc']).toBe(DC_NS);
  expect(feed['@_xmlns:opds']).toBe(OPDS_NS);
  expect(feed['@_xmlns:opensearch']).toBe(OPENSEARCH_NS);
  expect(feed['@_xmlns:thr']).toBeUndefined();
  expect(xml).not.toContain('thr:');

  expect(feed.id).toEqual(expect.any(String));
  expect(feed.id).not.toHaveLength(0);
  expect(feed.title).toEqual(expect.any(String));
  expect(feed.title).not.toHaveLength(0);
  expect(() => new Date(feed.updated).toISOString()).not.toThrow();

  const feedAuthors = (feed.author ?? []) as Array<Record<string, string>>;
  expect(feedAuthors[0]).toMatchObject({
    name: 'bookorbit',
    uri: 'https://github.com/bookorbit/bookorbit',
  });
}

function assertEntryEssentials(entry: Record<string, any>) {
  expect(entry.id).toEqual(expect.any(String));
  expect(entry.id).not.toHaveLength(0);
  expect(entry.title).toEqual(expect.any(String));
  expect(entry.title).not.toHaveLength(0);
  expect(() => new Date(entry.updated).toISOString()).not.toThrow();
}

// Both search links are required. Compliant clients follow the OpenSearch descriptor;
// Moon+ Reader and CrossPoint only detect the inline templated link (issue #860).
function assertSearchLinks(feed: Record<string, any>) {
  const searchLinks = links(feed).filter((link) => link['@_rel'] === 'search');
  expect(searchLinks).toEqual([
    expect.objectContaining({ '@_href': `${BASE}/search.opds`, '@_type': OPDS_MIME_SEARCH }),
    expect.objectContaining({ '@_href': `${BASE}/catalog?q={searchTerms}`, '@_type': OPDS_MIME_ATOM }),
  ]);
}

function assertNavigationFeed(xml: string, expectedEntryTypes: Record<string, string>) {
  const feed = parseFeed(xml);
  assertFeedEssentials(xml, feed);
  expect(linkByRel(feed, 'self')?.['@_type']).toBe(OPDS_MIME_NAV);
  expect(linkByRel(feed, 'start')).toMatchObject({
    '@_href': BASE,
    '@_type': OPDS_MIME_NAV,
  });
  assertSearchLinks(feed);

  const navEntries = entries(feed);
  expect(navEntries).toHaveLength(Object.keys(expectedEntryTypes).length);
  for (const entry of navEntries) {
    assertEntryEssentials(entry);
    const expectedType = expectedEntryTypes[entry.title as string];
    expect(expectedType, `unexpected navigation entry: ${entry.title}`).toBeDefined();
    expect(linkByRel(entry, 'subsection')?.['@_type']).toBe(expectedType);
  }
}

describe('OPDS 1.2 conformance', () => {
  let service: OpdsService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ providers: [OpdsService] }).compile();
    service = module.get(OpdsService);
  });

  it('generates a conformant root navigation feed', () => {
    const xml = service.generateRootNavigation();
    assertNavigationFeed(xml, {
      'All Books': OPDS_MIME_ACQ,
      'Recent Books': OPDS_MIME_ACQ,
      'Random Books': OPDS_MIME_ACQ,
      Libraries: OPDS_MIME_NAV,
      Collections: OPDS_MIME_NAV,
      SmartScopes: OPDS_MIME_NAV,
      Authors: OPDS_MIME_NAV,
      Series: OPDS_MIME_NAV,
    });
  });

  it('generates a conformant libraries navigation feed', () => {
    const xml = service.generateLibrariesNavigation([
      { id: 1, name: 'Fiction', bookCount: 42 },
      { id: 2, name: 'Non-Fiction', bookCount: 13 },
    ]);
    assertNavigationFeed(xml, { Fiction: OPDS_MIME_ACQ, 'Non-Fiction': OPDS_MIME_ACQ });
  });

  it('generates a conformant collections navigation feed', () => {
    const xml = service.generateCollectionsNavigation([{ id: 5, name: 'Favorites', bookCount: 7 }]);
    assertNavigationFeed(xml, { Favorites: OPDS_MIME_ACQ });
  });

  it('generates a conformant smart-scopes navigation feed', () => {
    const xml = service.generateSmartScopesNavigation([{ id: 3, name: 'Unread', icon: null }]);
    assertNavigationFeed(xml, { Unread: OPDS_MIME_ACQ });
  });

  it('generates a conformant authors navigation feed', () => {
    const xml = service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }]);
    assertNavigationFeed(xml, { 'Frank Herbert': OPDS_MIME_ACQ });
  });

  it('links author entries to an id-keyed acquisition feed', () => {
    const feed = parseFeed(service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }]));
    const [entry] = (feed.entry ?? []) as Array<Record<string, any>>;
    const [subsection] = (Array.isArray(entry.link) ? entry.link : [entry.link]) as Array<Record<string, string>>;

    expect(entry.id).toBe('urn:bookorbit:author:12');
    expect(subsection).toMatchObject({ '@_rel': 'subsection', '@_href': `${BASE}/catalog?authorId=12`, '@_type': OPDS_MIME_ACQ });
  });

  it('generates a conformant series navigation feed', () => {
    const xml = service.generateSeriesNavigation([{ id: 42, name: 'The Lord of the Rings', bookCount: 3 }]);
    assertNavigationFeed(xml, { 'The Lord of the Rings': OPDS_MIME_ACQ });
  });

  it('generates a conformant acquisition feed and entry', () => {
    const xml = service.generateAcquisitionFeed(
      'Catalog',
      'urn:bookorbit:catalog',
      [sampleBook()],
      100,
      2,
      10,
      `${BASE}/catalog?page=2&size=10`,
      'test-token',
    );
    const feed = parseFeed(xml);

    assertFeedEssentials(xml, feed);
    expect(feed['opensearch:totalResults']).toBe('100');
    expect(linkByRel(feed, 'self')?.['@_type']).toBe(OPDS_MIME_ACQ);
    expect(linkByRel(feed, 'start')?.['@_type']).toBe(OPDS_MIME_NAV);
    assertSearchLinks(feed);

    for (const rel of ['first', 'previous', 'next', 'last']) {
      expect(linkByRel(feed, rel)?.['@_type']).toBe(OPDS_MIME_ACQ);
    }

    const entry = entries(feed)[0];
    assertEntryEssentials(entry);

    const acquisition = linkByRel(entry, ACQ_REL);
    expect(acquisition?.['@_type']).toBe('application/epub+zip');
    expect(linkByRel(entry, IMAGE_REL)?.['@_type']).toBe('image/jpeg');
    expect(linkByRel(entry, THUMBNAIL_REL)?.['@_type']).toBe('image/jpeg');

    const authorNames = ((entry.author ?? []) as Array<Record<string, string>>).map((author) => author.name);
    expect(authorNames).toContain('Brandon Sanderson');
  });

  it('generates a conformant OpenSearch descriptor', () => {
    const xml = service.generateOpenSearchDescription();
    const description = parser.parse(xml).OpenSearchDescription;

    expect(description).toBeDefined();
    expect(description['@_xmlns']).toBe(OPENSEARCH_NS);
    expect(description.ShortName).toBeTruthy();

    const urls = Array.isArray(description.Url) ? description.Url : [description.Url];
    const acquisitionUrl = urls.find((url: Record<string, string>) => url['@_type'] === OPDS_MIME_ACQ);
    expect(acquisitionUrl?.['@_template']).toContain('{searchTerms}');
  });

  describe('authors navigation pagination', () => {
    it('emits navigation-typed first/previous/next links on a middle page', () => {
      const xml = service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 2, 10, true);
      const feed = parseFeed(xml);

      assertFeedEssentials(xml, feed);
      expect(linkByRel(feed, 'self')?.['@_href']).toBe(`${BASE}/authors?page=2&size=10`);
      expect(linkByRel(feed, 'first')?.['@_href']).toBe(`${BASE}/authors?page=1&size=10`);
      expect(linkByRel(feed, 'previous')?.['@_href']).toBe(`${BASE}/authors?page=1&size=10`);
      expect(linkByRel(feed, 'next')?.['@_href']).toBe(`${BASE}/authors?page=3&size=10`);
      for (const rel of ['self', 'first', 'previous', 'next']) {
        expect(linkByRel(feed, rel)?.['@_type']).toBe(OPDS_MIME_NAV);
      }
    });

    it('omits first/previous on page 1, next on the final page, and last without a total', () => {
      const xml = service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 1, 10, false);
      const feed = parseFeed(xml);

      for (const rel of ['first', 'previous', 'next', 'last']) {
        expect(linkByRel(feed, rel)).toBeUndefined();
      }
    });

    it('links to the final author beyond the SQL offset window', () => {
      const feed = parseFeed(service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 50_001, 1, true, 50_002));
      for (const rel of ['next', 'last']) {
        expect(linkByRel(feed, rel)?.['@_href']).toBe(`${BASE}/authors?page=50002&size=1`);
      }
    });

    it('emits a navigation-typed last link to the final page when a total is supplied', () => {
      const xml = service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 2, 10, true, 95);
      const feed = parseFeed(xml);

      expect(linkByRel(feed, 'last')).toMatchObject({ '@_href': `${BASE}/authors?page=10&size=10`, '@_type': OPDS_MIME_NAV });
    });

    it('emits navigation-typed author subsection links when collapseSeries is true', () => {
      const xml = service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 1, 50, false, 1, true);
      const feed = parseFeed(xml);

      assertFeedEssentials(xml, feed);
      expect(linkByRel(entries(feed)[0], 'subsection')).toMatchObject({
        '@_href': `${BASE}/authors/12`,
        '@_type': OPDS_MIME_NAV,
      });
    });
  });

  it('generates a conformant per-author series navigation feed', () => {
    const xml = service.generateAuthorSeriesNavigation(
      { id: 12, name: 'Frank Herbert' },
      [
        { id: 1, name: 'Dune', bookCount: 6 },
        { id: 2, name: 'Pandora', bookCount: 4 },
      ],
      10,
    );

    assertNavigationFeed(xml, {
      'All Books': OPDS_MIME_ACQ,
      Dune: OPDS_MIME_ACQ,
      Pandora: OPDS_MIME_ACQ,
    });

    const feed = parseFeed(xml);
    expect(linkByRel(feed, 'self')).toMatchObject({ '@_href': `${BASE}/authors/12`, '@_type': OPDS_MIME_NAV });
    expect(linkByRel(feed, 'up')).toMatchObject({ '@_href': `${BASE}/authors`, '@_type': OPDS_MIME_NAV });
  });

  it('generates conformant sort facets on an acquisition feed', () => {
    const xml = service.generateAcquisitionFeed(
      'Catalog',
      'urn:bookorbit:catalog',
      [sampleBook()],
      100,
      2,
      10,
      `${BASE}/catalog?page=2&size=10&sort=title_asc`,
      'test-token',
      undefined,
      'title_asc',
    );
    const feed = parseFeed(xml);

    assertFeedEssentials(xml, feed);
    const facetLinks = links(feed).filter((link) => link['@_rel'] === FACET_REL);
    expect(facetLinks).toHaveLength(10);
    expect(xml).toContain('xmlns:opds="http://opds-spec.org/2010/catalog"');
    for (const facet of facetLinks) {
      expect(facet['@_type']).toBe(OPDS_MIME_ACQ);
      expect(facet['@_title']).toBeTruthy();
      expect(facet['@_opds:facetGroup']).toBe('Sort');
    }
    expect(facetLinks.filter((link) => link['@_opds:activeFacet'] === 'true')).toHaveLength(1);
  });

  it('carries an up link from a filtered acquisition feed to its parent navigation feed', () => {
    const xml = service.generateAcquisitionFeed(
      'Catalog',
      'urn:bookorbit:catalog:author:Frank%20Herbert',
      [sampleBook({ id: 7, authors: ['Frank Herbert'], seriesId: null, seriesName: null, seriesIndex: null })],
      3,
      1,
      50,
      `${BASE}/catalog?author=Frank+Herbert&page=1&size=50&sort=author_asc`,
      'test-token',
      undefined,
      'author_asc',
      `${BASE}/authors`,
    );
    const feed = parseFeed(xml);

    assertFeedEssentials(xml, feed);
    expect(linkByRel(feed, 'up')).toMatchObject({ '@_href': `${BASE}/authors`, '@_type': OPDS_MIME_NAV });
  });
});
