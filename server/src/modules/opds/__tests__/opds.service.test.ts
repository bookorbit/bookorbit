import { Test } from '@nestjs/testing';
import { XMLParser } from 'fast-xml-parser';

import { OpdsService } from '../opds.service';
import type { OpdsBookEntry } from '../opds-book.service';
import { OPDS_FACET_SORTS } from '../opds-sort.helpers';

const BASE = '/api/v1/opds';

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

describe('OpdsService', () => {
  let service: OpdsService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ providers: [OpdsService] }).compile();
    service = module.get(OpdsService);
  });

  describe('generateRootNavigation', () => {
    it('produces valid OPDS navigation XML', () => {
      const xml = service.generateRootNavigation();

      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom"');
      expect(xml).toContain('<title>bookorbit OPDS Catalog</title>');
      expect(xml).toContain('<id>urn:bookorbit:root</id>');
    });

    it('contains all expected navigation entries', () => {
      const xml = service.generateRootNavigation();

      expect(xml).toContain('All Books');
      expect(xml).toContain('Recent Books');
      expect(xml).toContain('Random Books');
      expect(xml).toContain('Libraries');
      expect(xml).toContain('Collections');
      expect(xml).toContain('SmartScopes');
      expect(xml).toContain('Authors');
      expect(xml).toContain('Series');
    });

    it('includes search link', () => {
      const xml = service.generateRootNavigation();
      expect(xml).toContain(`href="${BASE}/search.opds"`);
    });

    it('uses relative paths for all links', () => {
      const xml = service.generateRootNavigation();
      expect(xml).not.toContain('http://localhost');
      expect(xml).toContain(`href="${BASE}"`);
      expect(xml).toContain(`href="${BASE}/catalog"`);
    });
  });

  // Moon+ Reader and CrossPoint never fetch the OpenSearch description; they detect search
  // only from a rel="search" href that already carries {searchTerms} (issue #860).
  describe('inline templated search link', () => {
    const feeds: [string, () => string][] = [
      ['root', () => service.generateRootNavigation()],
      ['libraries', () => service.generateLibrariesNavigation([{ id: 1, name: 'Main', bookCount: 2 }])],
      ['collections', () => service.generateCollectionsNavigation([{ id: 1, name: 'Favourites', bookCount: 2 }])],
      ['smart scopes', () => service.generateSmartScopesNavigation([{ id: 1, name: 'Unread', icon: null }])],
      ['authors', () => service.generateAuthorsNavigation([{ id: 1, name: 'Brandon Sanderson', bookCount: 2 }])],
      [
        'author series',
        () => service.generateAuthorSeriesNavigation({ id: 1, name: 'Brandon Sanderson' }, [{ id: 10, name: 'Mistborn', bookCount: 3 }], 5),
      ],
      ['series', () => service.generateSeriesNavigation([{ id: 1, name: 'Mistborn', bookCount: 2 }])],
      ['acquisition', () => service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 0, 1, 50, `${BASE}/catalog`, 'tok')],
    ];

    it.each(feeds)('%s feed advertises both search links', (_name, generate) => {
      const xml = generate();

      expect(xml).toContain(`<link rel="search" href="${BASE}/search.opds" type="application/opensearchdescription+xml"/>`);
      expect(xml).toContain(`<link rel="search" href="${BASE}/catalog?q={searchTerms}" type="application/atom+xml" title="Search"/>`);
    });

    it('leaves the searchTerms placeholder unescaped so clients can substitute it', () => {
      const xml = service.generateRootNavigation();

      expect(xml).toContain('{searchTerms}');
      expect(xml).not.toContain('%7BsearchTerms%7D');
    });

    it('keeps the templated link type free of profile and kind parameters', () => {
      const xml = service.generateRootNavigation();
      const templated = xml.split('\n').find((line) => line.includes('{searchTerms}'))!;

      expect(templated).toContain('type="application/atom+xml"');
      expect(templated).not.toContain('profile=opds-catalog');
    });

    it('matches the template advertised by the OpenSearch description', () => {
      const templated = service
        .generateRootNavigation()
        .split('\n')
        .find((line) => line.includes('{searchTerms}'))!;

      expect(service.generateOpenSearchDescription()).toContain(`template="${BASE}/catalog?q={searchTerms}"`);
      expect(templated).toContain(`href="${BASE}/catalog?q={searchTerms}"`);
    });
  });

  describe('generateLibrariesNavigation', () => {
    it('generates entries for each library', () => {
      const xml = service.generateLibrariesNavigation([
        { id: 1, name: 'Fiction', bookCount: 42 },
        { id: 2, name: 'Non-Fiction', bookCount: 13 },
      ]);

      expect(xml).toContain('<title>Fiction</title>');
      expect(xml).toContain('42 books');
      expect(xml).toContain(`${BASE}/catalog?libraryId=1`);
      expect(xml).toContain('<title>Non-Fiction</title>');
    });

    it('handles empty libraries list', () => {
      const xml = service.generateLibrariesNavigation([]);
      expect(xml).toContain('<title>Libraries</title>');
      expect(xml).not.toContain('<entry>');
    });
  });

  describe('generateCollectionsNavigation', () => {
    it('generates entries for each collection', () => {
      const xml = service.generateCollectionsNavigation([{ id: 5, name: 'Favorites', bookCount: 7 }]);

      expect(xml).toContain('<title>Favorites</title>');
      expect(xml).toContain(`${BASE}/catalog?collectionId=5`);
    });
  });

  describe('generateAuthorsNavigation', () => {
    it('links each author by id, never by name', () => {
      const xml = service.generateAuthorsNavigation([{ id: 7, name: 'Gabriel García Márquez', bookCount: 4 }]);

      expect(xml).toContain('<title>Gabriel García Márquez</title>');
      expect(xml).toContain(`<id>urn:bookorbit:author:7</id>`);
      expect(xml).toContain(`href="${BASE}/catalog?authorId=7"`);
      expect(xml).not.toContain('author=');
    });

    it('escapes reserved characters in the title and keeps them out of the href', () => {
      const xml = service.generateAuthorsNavigation([{ id: 3, name: 'AC/DC & Friends', bookCount: 1 }]);

      expect(xml).toContain('<title>AC/DC &amp; Friends</title>');
      expect(xml).toContain(`href="${BASE}/catalog?authorId=3"`);
      expect(xml).not.toContain('AC%2FDC');
    });

    it('keeps two authors whose names differ only by case or accents as separate links', () => {
      const xml = service.generateAuthorsNavigation([
        { id: 1, name: 'Jose Saramago', bookCount: 1 },
        { id: 2, name: 'José Saramago', bookCount: 2 },
      ]);

      expect(xml).toContain(`href="${BASE}/catalog?authorId=1"`);
      expect(xml).toContain(`href="${BASE}/catalog?authorId=2"`);
    });

    it('emits self/first/previous/next links reflecting the current page and hasNext', () => {
      const xml = service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 2, 10, true);

      expect(xml).toContain(`<link rel="self" href="${BASE}/authors?page=2&amp;size=10"`);
      expect(xml).toContain(`<link rel="first" href="${BASE}/authors?page=1&amp;size=10"`);
      expect(xml).toContain(`<link rel="previous" href="${BASE}/authors?page=1&amp;size=10"`);
      expect(xml).toContain(`<link rel="next" href="${BASE}/authors?page=3&amp;size=10"`);
    });

    it('omits previous/first on page 1 and omits next when hasNext is false', () => {
      const xml = service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 1, 10, false);

      expect(xml).toContain(`<link rel="self" href="${BASE}/authors?page=1&amp;size=10"`);
      expect(xml).not.toContain('rel="previous"');
      expect(xml).not.toContain('rel="first"');
      expect(xml).not.toContain('rel="next"');
    });

    it('links authors to the per-author series navigation feed when collapseSeries is enabled', () => {
      const xml = service.generateAuthorsNavigation([{ id: 12, name: 'Frank Herbert', bookCount: 3 }], 1, 50, false, 1, true);

      expect(xml).toContain(`href="${BASE}/authors/12"`);
      expect(xml).toContain('type="application/atom+xml;profile=opds-catalog;kind=navigation"');
      expect(xml).not.toContain(`href="${BASE}/catalog?authorId=12"`);
    });
  });

  describe('generateAuthorSeriesNavigation', () => {
    it('lists All Books first followed by each series scoped to authorId and seriesId', () => {
      const xml = service.generateAuthorSeriesNavigation(
        { id: 4, name: 'Agatha Christie' },
        [
          { id: 10, name: 'Hercule Poirot', bookCount: 98 },
          { id: 11, name: 'Miss Marple', bookCount: 12 },
        ],
        222,
      );

      expect(xml).toContain('<title>Agatha Christie</title>');
      expect(xml).toContain('<id>urn:bookorbit:author:4:series</id>');
      expect(xml).toContain(`<link rel="self" href="${BASE}/authors/4"`);
      expect(xml).toContain(`<link rel="start" href="${BASE}"`);
      expect(xml).toContain(`<link rel="up" href="${BASE}/authors"`);

      const allIndex = xml.indexOf('<title>All Books</title>');
      const poirotIndex = xml.indexOf('<title>Hercule Poirot</title>');
      const marpleIndex = xml.indexOf('<title>Miss Marple</title>');
      expect(allIndex).toBeGreaterThan(-1);
      expect(poirotIndex).toBeGreaterThan(allIndex);
      expect(marpleIndex).toBeGreaterThan(poirotIndex);

      expect(xml).toContain(`<id>urn:bookorbit:author:4:all</id>`);
      expect(xml).toContain('222 books');
      expect(xml).toContain(`href="${BASE}/catalog?authorId=4"`);
      expect(xml).toContain(`<id>urn:bookorbit:author:4:series:10</id>`);
      expect(xml).toContain('98 books');
      expect(xml).toContain(`href="${BASE}/catalog?authorId=4&amp;seriesId=10"`);
      expect(xml).toContain(`href="${BASE}/catalog?authorId=4&amp;seriesId=11"`);
    });

    it('escapes special characters in author and series names', () => {
      const xml = service.generateAuthorSeriesNavigation({ id: 9, name: "O'Brien & Co." }, [{ id: 2, name: '<Book & Film>', bookCount: 1 }], 1);

      expect(xml).toContain('<title>O&apos;Brien &amp; Co.</title>');
      expect(xml).toContain('<title>&lt;Book &amp; Film&gt;</title>');
    });

    it('still includes All Books when an author has no series', () => {
      const xml = service.generateAuthorSeriesNavigation({ id: 5, name: 'Solo Author' }, [], 3);

      expect(xml).toContain('<title>All Books</title>');
      expect(xml).toContain('3 books');
      expect(xml).toContain(`href="${BASE}/catalog?authorId=5"`);
    });
  });

  describe('generateSeriesNavigation', () => {
    it('URL-encodes series names', () => {
      const xml = service.generateSeriesNavigation([{ name: 'The Lord of the Rings', bookCount: 3 }]);

      expect(xml).toContain(encodeURIComponent('The Lord of the Rings'));
    });

    it('uses stable series ids when available', () => {
      const xml = service.generateSeriesNavigation([{ id: 42, name: 'The Lord of the Rings', bookCount: 3 }]);

      expect(xml).toContain('urn:bookorbit:series:42');
      expect(xml).toContain(`${BASE}/catalog?seriesId=42`);
      expect(xml).not.toContain('catalog?series=The%20Lord%20of%20the%20Rings');
    });
  });

  describe('generateAcquisitionFeed', () => {
    it('includes book entry with title, author, and acquisition link', () => {
      const book = sampleBook();
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).toContain('<title>Mistborn: The Final Empire</title>');
      expect(xml).toContain('<name>Brandon Sanderson</name>');
      expect(xml).toContain('application/epub+zip');
      expect(xml).toContain('http://opds-spec.org/acquisition');
    });

    it('includes cover and thumbnail links with relative paths', () => {
      const book = sampleBook();
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).toContain(`${BASE}/1/cover`);
      expect(xml).toContain(`${BASE}/1/thumbnail`);
      expect(xml).toContain('http://opds-spec.org/image"');
      expect(xml).toContain('http://opds-spec.org/image/thumbnail"');
      expect(xml).not.toMatch(/href="http:\/\/localhost/);
    });

    it('omits cover and thumbnail links when hasCover is false', () => {
      const book = sampleBook({ hasCover: false });
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).not.toContain('http://opds-spec.org/image');
      expect(xml).not.toContain(`${BASE}/1/cover`);
      expect(xml).not.toContain(`${BASE}/1/thumbnail`);
    });

    it('includes series link when seriesName is set', () => {
      const book = sampleBook();
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).toContain('Mistborn #1');
      expect(xml).toContain(`${BASE}/catalog?seriesId=1`);
    });

    it('omits series link when seriesName is null', () => {
      const book = sampleBook({ seriesId: null, seriesName: null, seriesIndex: null });
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).not.toContain('http://opds-spec.org/sort/series');
    });

    it('includes Dublin Core metadata', () => {
      const book = sampleBook();
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).toContain('<dc:language>en</dc:language>');
      expect(xml).toContain('<dc:publisher>Tor Books</dc:publisher>');
      expect(xml).toContain('urn:isbn:9780765311788');
    });

    it('includes totalResults element', () => {
      const xml = service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 42, 1, 50, `${BASE}/catalog?page=1&size=50`, 'test-token');

      expect(xml).toContain('<opensearch:totalResults>42</opensearch:totalResults>');
    });

    it('adds pagination links for multi-page results', () => {
      const xml = service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 100, 2, 10, `${BASE}/catalog?size=10&page=2`, 'test-token');

      expect(xml).toContain('rel="previous"');
      expect(xml).toContain('rel="next"');
      expect(xml).toContain('rel="first"');
      expect(xml).toContain('rel="last"');
    });

    it('emits an up link back to the authors feed when upPath is provided', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog:author:Frank%20Herbert',
        [],
        3,
        1,
        50,
        `${BASE}/catalog?author=Frank+Herbert&page=1&size=50`,
        'test-token',
        undefined,
        'author_asc',
        `${BASE}/authors`,
      );

      expect(xml).toContain(`<link rel="up" href="${BASE}/authors"`);
      expect(xml).toContain('opds:facetGroup="Sort"');
    });

    it('omits the up link when upPath is absent', () => {
      const xml = service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 3, 1, 50, `${BASE}/catalog?page=1&size=50`, 'test-token');

      expect(xml).not.toContain('rel="up"');
    });

    it('generates correct pagination URLs', () => {
      const xml = service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 100, 2, 10, `${BASE}/catalog?size=10&page=2`, 'test-token');

      expect(xml).toContain(`${BASE}/catalog?size=10&amp;page=1`);
      expect(xml).toContain(`${BASE}/catalog?size=10&amp;page=3`);
      expect(xml).toContain(`${BASE}/catalog?size=10&amp;page=10`);
    });

    it('generates correct pagination URLs with filters', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [],
        100,
        2,
        10,
        `${BASE}/catalog?libraryId=5&page=2&size=10`,
        'test-token',
      );

      expect(xml).toContain('libraryId=5');
      expect(xml).toContain('page=3');
      expect(xml).not.toMatch(/page=2&amp;page=/);
    });

    it('omits previous/first links on page 1', () => {
      const xml = service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 100, 1, 10, `${BASE}/catalog?size=10&page=1`, 'test-token');

      expect(xml).not.toContain('rel="previous"');
      expect(xml).not.toContain('rel="first"');
      expect(xml).toContain('rel="next"');
    });

    it('omits next/last links on last page', () => {
      const xml = service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 20, 2, 10, `${BASE}/catalog?size=10&page=2`, 'test-token');

      expect(xml).not.toContain('rel="next"');
      expect(xml).not.toContain('rel="last"');
      expect(xml).toContain('rel="previous"');
    });

    it('handles multiple file formats per book', () => {
      const book = sampleBook({
        files: [
          { id: 10, format: 'epub' },
          { id: 11, format: 'pdf' },
        ],
      });
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).toContain('application/epub+zip');
      expect(xml).toContain('application/pdf');
      expect(xml).toContain('fileId=10');
      expect(xml).toContain('fileId=11');
    });

    type FeedLink = { rel: string; href: string; 'opds:activeFacet'?: string };

    function feedLinks(xml: string) {
      const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(xml);
      return parsed.feed.link as FeedLink[];
    }

    function linkParams(links: FeedLink[], rel: string) {
      const matches = links.filter((link) => link.rel === rel);
      expect(matches, rel).toHaveLength(1);
      return new URL(matches[0].href, 'http://localhost').searchParams;
    }

    it('emits one Sort facet link per option when activeSort is provided', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [],
        100,
        2,
        10,
        `${BASE}/catalog?page=2&size=10&sort=title_asc`,
        'test-token',
        undefined,
        'title_asc',
      );

      const facetLinks = xml.match(/<link rel="http:\/\/opds-spec\.org\/facet"[^>]*opds:facetGroup="Sort"[^>]*\/>/g) ?? [];
      expect(facetLinks).toHaveLength(OPDS_FACET_SORTS.length);
    });

    it('marks exactly one facet active matching activeSort', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [],
        100,
        2,
        10,
        `${BASE}/catalog?page=2&size=10&sort=published_desc`,
        'test-token',
        undefined,
        'published_desc',
      );

      const activeLinks = xml.match(/opds:activeFacet="true"/g) ?? [];
      expect(activeLinks).toHaveLength(1);

      const activeFacet = OPDS_FACET_SORTS.find((f) => f.sort === 'published_desc')!;
      const activeLinkRe = new RegExp(`<link[^>]*sort=${activeFacet.value}[^>]*opds:activeFacet="true"[^>]*/>`);
      expect(xml).toMatch(activeLinkRe);
    });

    it('facet links reset to page 1 and preserve existing filters', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [],
        100,
        3,
        10,
        `${BASE}/catalog?libraryId=5&page=3&size=10&sort=title_asc`,
        'test-token',
        undefined,
        'title_asc',
      );

      const facetLinks = feedLinks(xml).filter((link) => link.rel === 'http://opds-spec.org/facet');
      expect(facetLinks).toHaveLength(OPDS_FACET_SORTS.length);
      for (const link of facetLinks) {
        const params = new URL(link.href, 'http://localhost').searchParams;
        expect(params.getAll('page')).toEqual(['1']);
        expect(params.getAll('libraryId')).toEqual(['5']);
      }
    });

    it('self and pagination links retain the active sort', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [],
        100,
        2,
        10,
        `${BASE}/catalog?page=2&size=10&sort=author_desc`,
        'test-token',
        undefined,
        'author_desc',
      );

      const links = feedLinks(xml);
      for (const rel of ['self', 'next', 'previous', 'first', 'last']) {
        const params = linkParams(links, rel);
        expect(params.getAll('sort')).toEqual(['author_desc']);
        if (rel === 'last') expect(params.getAll('page')).toEqual(['10']);
      }
    });

    it('per-collection feed emits the full Sort facet group', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog:collectionId:7',
        [],
        100,
        1,
        10,
        `${BASE}/catalog?collectionId=7&page=1&size=10&sort=title_asc`,
        'test-token',
        undefined,
        'title_asc',
      );

      const facetLinks = xml.match(/<link rel="http:\/\/opds-spec\.org\/facet"[^>]*opds:facetGroup="Sort"[^>]*\/>/g) ?? [];
      expect(facetLinks).toHaveLength(OPDS_FACET_SORTS.length);
    });

    it('per-collection feed preserves collectionId and resets page on every facet href', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog:collectionId:7',
        [],
        100,
        3,
        10,
        `${BASE}/catalog?collectionId=7&page=3&size=10&sort=title_asc`,
        'test-token',
        undefined,
        'title_asc',
      );

      const facetLinks = feedLinks(xml).filter((link) => link.rel === 'http://opds-spec.org/facet');
      expect(facetLinks).toHaveLength(OPDS_FACET_SORTS.length);
      for (const link of facetLinks) {
        const params = new URL(link.href, 'http://localhost').searchParams;
        expect(params.getAll('collectionId')).toEqual(['7']);
        expect(params.getAll('page')).toEqual(['1']);
      }
    });

    it('per-collection feed keeps collectionId and sort on self and pagination links', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog:collectionId:7',
        [],
        100,
        2,
        10,
        `${BASE}/catalog?collectionId=7&page=2&size=10&sort=author_desc`,
        'test-token',
        undefined,
        'author_desc',
      );

      const links = feedLinks(xml);
      for (const rel of ['self', 'next', 'previous', 'first', 'last']) {
        const params = linkParams(links, rel);
        expect(params.getAll('collectionId')).toEqual(['7']);
        expect(params.getAll('sort')).toEqual(['author_desc']);
      }
    });

    it('per-collection feed marks the active facet from the sort override', () => {
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog:collectionId:7',
        [],
        100,
        1,
        10,
        `${BASE}/catalog?collectionId=7&page=1&size=10&sort=published_desc`,
        'test-token',
        undefined,
        'published_desc',
      );

      const activeLinks = xml.match(/opds:activeFacet="true"/g) ?? [];
      expect(activeLinks).toHaveLength(1);
      const activeFacet = OPDS_FACET_SORTS.find((f) => f.sort === 'published_desc')!;
      const activeLinkRe = new RegExp(`<link[^>]*collectionId=7[^>]*sort=${activeFacet.value}[^>]*opds:activeFacet="true"[^>]*/>`);
      expect(xml).toMatch(activeLinkRe);
    });

    it.each([
      ['collectionId', '7'],
      ['libraryId', '3'],
      ['seriesId', '4'],
      ['smartScopeId', '9'],
      ['author', 'Frank Herbert'],
      ['authorId', '12'],
      ['series', 'Dune'],
      ['q', 'dune'],
    ])('shared /catalog route carries the %s filter through facet and pagination links', (parameter, value) => {
      const selfPath = `${BASE}/catalog?${parameter}=${encodeURIComponent(value)}&page=2&size=10&sort=title_asc`;
      const xml = service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 100, 2, 10, selfPath, 'test-token', undefined, 'title_asc');

      const links = feedLinks(xml);
      const facetLinks = links.filter((link) => link.rel === 'http://opds-spec.org/facet');
      const facetParams = facetLinks.map((link) => new URL(link.href, 'http://localhost').searchParams);
      const sorts = facetParams.map((params) => params.get('sort'));
      expect(sorts).toEqual(OPDS_FACET_SORTS.map((facet) => facet.value));
      for (const params of facetParams) {
        expect(params.getAll(parameter)).toEqual([value]);
        expect(params.getAll('page')).toEqual(['1']);
      }

      const next = linkParams(links, 'next');
      expect(next.getAll(parameter)).toEqual([value]);
      expect(next.getAll('page')).toEqual(['3']);
      expect(next.getAll('sort')).toEqual(['title_asc']);
    });

    it.each([
      ['authorId=12', 'author_asc'],
      ['author=Frank+Herbert&sort=author_desc', 'author_desc'],
    ] as const)('marks the active author sort on an author feed with %s', (query, sort) => {
      const selfPath = `${BASE}/catalog?${query}&page=1&size=10`;
      const xml = service.generateAcquisitionFeed('Catalog', 'urn:bookorbit:catalog', [], 3, 1, 10, selfPath, 'test-token', undefined, sort);
      const active = feedLinks(xml).filter((link) => link['opds:activeFacet'] === 'true');
      expect(active).toHaveLength(1);
      expect(new URL(active[0].href, 'http://localhost').searchParams.get('sort')).toBe(sort);
    });

    it('omits Sort facets when activeSort is not provided', () => {
      const xml = service.generateAcquisitionFeed('Recent', 'urn:bookorbit:recent', [], 100, 1, 10, `${BASE}/recent?page=1&size=10`, 'test-token');

      expect(xml).not.toContain('opds:facetGroup="Sort"');
    });
  });

  describe('generateOpenSearchDescription', () => {
    it('produces valid OpenSearch XML with search template', () => {
      const xml = service.generateOpenSearchDescription();

      expect(xml).toContain('<OpenSearchDescription');
      expect(xml).toContain('<ShortName>bookorbit OPDS</ShortName>');
      expect(xml).toContain('{searchTerms}');
      expect(xml).toContain(`${BASE}/catalog?q={searchTerms}`);
    });
  });

  describe('feed well-formedness (issue #260)', () => {
    // XML 1.0 Char production forbids every code point below 0x20 except tab/LF/CR,
    // plus the noncharacters U+FFFE/U+FFFF. A feed carrying any of these is not
    // well-formed, and lenient OPDS clients (e.g. KOReader) recover by shifting
    // entry boundaries, pairing one entry's title with a neighbouring entry's
    // acquisition link, which downloads the wrong book.
    /* eslint-disable no-control-regex -- detecting these characters is the purpose of this matcher */
    const XML_1_0_INVALID = new RegExp(
      '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\uFFFE\\uFFFF]|[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?<![\\uD800-\\uDBFF])[\\uDC00-\\uDFFF]',
    );
    /* eslint-enable no-control-regex */

    function acquisitionHref(entry: Record<string, unknown>): string {
      const links = entry.link as Array<Record<string, string>>;
      const acq = links.find((link) => link['@_rel'] === 'http://opds-spec.org/acquisition');
      return acq!['@_href'];
    }

    it('strips control characters from metadata so each title keeps its own download link', () => {
      // Recent feed, newest first. "Children of Dune" was imported just before
      // "Empire of AI"; its extracted metadata carries the exact junk that
      // corrupted the feed in issue #260: a vertical tab and a lone surrogate in
      // the title, and a NUL in the description.
      const empire = sampleBook({
        id: 501,
        title: 'Empire of AI',
        description: 'How AI was built',
        seriesName: null,
        seriesIndex: null,
        files: [{ id: 9001, format: 'epub' }],
      });
      const children = sampleBook({
        id: 500,
        title: 'Children of Dune\u000B\uD800',
        description: 'Book three of the Dune\u0000 Chronicles',
        seriesName: null,
        seriesIndex: null,
        files: [{ id: 9000, format: 'epub' }],
      });

      const xml = service.generateAcquisitionFeed(
        'Recent Books',
        'urn:bookorbit:recent',
        [empire, children],
        2,
        1,
        50,
        `${BASE}/recent?page=1&size=50`,
        'test-token',
      );

      expect(XML_1_0_INVALID.test(xml)).toBe(false);

      const parsed = new XMLParser({ ignoreAttributes: false, isArray: (name) => name === 'entry' || name === 'link' }).parse(xml);
      const entries = parsed.feed.entry as Array<Record<string, unknown>>;
      const byTitle = new Map(entries.map((entry) => [entry.title, entry]));

      expect(acquisitionHref(byTitle.get('Empire of AI')!)).toContain('/501/download?fileId=9001');
      expect(acquisitionHref(byTitle.get('Children of Dune')!)).toContain('/500/download?fileId=9000');
    });

    it('produces well-formed entries when titles, authors, and publisher contain control characters', () => {
      const book = sampleBook({
        title: 'Bad \u000BTitle',
        authors: ['Jane\u0000 Doe'],
        publisher: 'Acme\u001F Press',
      });

      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(XML_1_0_INVALID.test(xml)).toBe(false);
      expect(xml).toContain('<title>Bad Title</title>');
      expect(xml).toContain('<name>Jane Doe</name>');
      expect(xml).toContain('<dc:publisher>Acme Press</dc:publisher>');
    });
  });

  describe('XML escaping', () => {
    it('escapes special characters in titles', () => {
      const book = sampleBook({ title: 'Rock & Roll <Vol. 1> "Greatest"' });
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).toContain('&amp;');
      expect(xml).toContain('&lt;');
      expect(xml).toContain('&gt;');
      expect(xml).toContain('&quot;');
      expect(xml).not.toContain('<Vol. 1>');
    });

    it('escapes special characters in author names', () => {
      const book = sampleBook({ authors: ["O'Brien & Sons"] });
      const xml = service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [book],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );

      expect(xml).toContain('&amp;');
      expect(xml).toContain('&apos;');
    });
  });

  describe('book descriptions', () => {
    function feedFor(description: string | null): string {
      return service.generateAcquisitionFeed(
        'Catalog',
        'urn:bookorbit:catalog',
        [sampleBook({ description })],
        1,
        1,
        50,
        `${BASE}/catalog?page=1&size=50`,
        'test-token',
      );
    }

    it('sends an HTML description as plain text with its paragraph and line breaks', () => {
      const xml = feedFor('<p>The <strong>first</strong> book &amp; its sequel.</p><p>Line one<br>line two</p>');

      expect(xml).toContain('<content type="text">The first book &amp; its sequel.\nLine one\nline two</content>');
      expect(xml).not.toContain('&lt;p&gt;');
      expect(xml).not.toContain('&lt;strong&gt;');
    });

    it('keeps a plain-text description and its line breaks unchanged', () => {
      const xml = feedFor('Part one.\n\nPart two.');

      expect(xml).toContain('<content type="text">Part one.\n\nPart two.</content>');
    });

    it.each([
      ['no description', null],
      ['a description holding only markup', '<p> </p><br>'],
    ])('sends empty content for %s', (_label, description) => {
      expect(feedFor(description)).toContain('<content type="text"/>');
    });
  });
});
