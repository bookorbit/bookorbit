import type { ReleaseQuery } from './indexer-adapter';
import { buildSearchText, respellQuery } from './search-text';

function query(overrides: Partial<ReleaseQuery> = {}): ReleaseQuery {
  return { title: 'Dune', author: 'Frank Herbert', isbn13: null, isbn13s: [], mediaKind: 'ebook', language: null, limit: 25, ...overrides };
}

describe('buildSearchText', () => {
  it('joins the title and the author', () => {
    expect(buildSearchText(query())).toBe('Dune Frank Herbert');
  });

  it('searches without an author when the request names none', () => {
    expect(buildSearchText(query({ author: null }))).toBe('Dune');
  });

  /**
   * Measured against MyAnonaMouse: dropping "(Unabridged)" is the difference between six releases
   * and none, and a metadata provider puts it on nearly every audiobook.
   */
  it('drops the edition qualifier a metadata provider appends', () => {
    expect(buildSearchText(query({ title: 'Project Hail Mary (Unabridged)', author: 'Andy Weir' }))).toBe('Project Hail Mary Andy Weir');
    expect(buildSearchText(query({ title: 'Dune [Deluxe Edition]', author: null }))).toBe('Dune');
    expect(buildSearchText(query({ title: 'Dune (2005) (Retail)', author: null }))).toBe('Dune');
  });

  it('keeps the original title when it is nothing but a qualifier', () => {
    expect(buildSearchText(query({ title: '(Unabridged)', author: null }))).toBe('(Unabridged)');
  });
});

describe('respellQuery', () => {
  it.each(['de', 'ger', 'de-AT', null])('spells umlauts out for a request in %s', (language) => {
    expect(respellQuery(query({ title: 'Die Heiligtümer und der große Phönix', author: 'Jörg Müller', language }))).toMatchObject({
      title: 'Die Heiligtuemer und der grosse Phoenix',
      author: 'Joerg Mueller',
    });
  });

  it('only drops the mark where the language is not German', () => {
    expect(respellQuery(query({ title: 'Män som hatar kvinnor', language: 'sv' }))?.title).toBe('Man som hatar kvinnor');
    expect(respellQuery(query({ title: 'Les Misérables', language: 'fr' }))?.title).toBe('Les Miserables');
  });

  it('asks for nothing more when the title is already in plain letters', () => {
    expect(respellQuery(query())).toBeNull();
    expect(respellQuery(query({ title: 'Der Schwarm', author: 'Frank Schätzing' }))).toBeNull();
  });

  it('ignores a letter that only the stripped edition qualifier carries', () => {
    expect(respellQuery(query({ title: 'Der Schwarm (Ungekürzt)', author: 'Frank Schätzing', language: 'de' }))).toBeNull();
  });

  it('leaves other scripts alone', () => {
    expect(respellQuery(query({ title: 'Мастер и Маргарита: чёрный край', author: 'Михаил Булгаков' }))).toBeNull();
    expect(respellQuery(query({ title: 'ノルウェイの森 ガギグ', author: null }))).toBeNull();
  });

  it('keeps everything else about the query', () => {
    const original = query({ title: 'Phönix', author: null, language: 'de', mediaKind: 'audiobook', limit: 50 });
    expect(respellQuery(original)).toEqual({ ...original, title: 'Phoenix' });
  });
});
