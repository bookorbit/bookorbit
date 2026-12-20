import { BOOK_FILE_WRITE_FIELDS } from '@bookorbit/types';
import type { BookWritePayloadKey } from './interfaces/book-write-payload.interface';

export const FORMAT_EPUB = 'epub';
export const FORMAT_FB2 = 'fb2';
export const FORMAT_PDF = 'pdf';
export const FORMAT_CBZ = 'cbz';
export const FORMAT_CB7 = 'cb7';
export const FORMAT_M4B = 'm4b';
export const FORMAT_M4A = 'm4a';
export const FORMAT_MP3 = 'mp3';
export const FORMAT_FLAC = 'flac';
export const FORMAT_MOBI = 'mobi';
export const FORMAT_AZW3 = 'azw3';
export const FORMAT_AZW = 'azw';

export const CBX_FORMATS = [FORMAT_CBZ, FORMAT_CB7] as const;
export const AUDIO_WRITE_FORMATS = [FORMAT_M4B, FORMAT_M4A, FORMAT_MP3, FORMAT_FLAC] as const;
export const KINDLE_WRITE_FORMATS = [FORMAT_MOBI, FORMAT_AZW3, FORMAT_AZW] as const;

export const BOOK_WRITE_FIELD_KEYS = BOOK_FILE_WRITE_FIELDS satisfies readonly BookWritePayloadKey[];

export function createBookWriteFieldMask(): Set<BookWritePayloadKey> {
  return new Set(BOOK_WRITE_FIELD_KEYS);
}

/**
 * Fields a comic can hold without BookOrbit ever having stored them: a scan imports neither the page
 * count nor the rating, and earlier versions skipped the ISBN, the tags and the ComicVine id. An empty
 * one is therefore no sign that somebody cleared it.
 */
export const COMIC_FIELDS_SCANS_MISS = ['pageCount', 'rating', 'isbn13', 'tags', 'comicvineId'] as const satisfies readonly BookWritePayloadKey[];

export const COMIC_INFO_PROVIDER_ID_KEYS = [
  'goodreadsId',
  'amazonId',
  'hardcoverId',
  'googleBooksId',
  'openLibraryId',
  'koboId',
  'comicvineId',
] as const satisfies readonly BookWritePayloadKey[];

export const COMIC_INFO_MANAGED_NOTES_KEYS = [
  'subtitle',
  'isbn10',
  'goodreadsId',
  'amazonId',
  'hardcoverId',
  'hardcoverEditionId',
  'googleBooksId',
  'openLibraryId',
  'ranobedbId',
  'koboId',
  'lubimyczytacId',
  'aladinId',
  'comicvineId',
] as const satisfies readonly BookWritePayloadKey[];

type ComicInfoProviderKey = (typeof COMIC_INFO_PROVIDER_ID_KEYS)[number];

export const COMIC_INFO_PROVIDER_WEB_URL_BUILDERS: Record<ComicInfoProviderKey, (id: string) => string> = {
  goodreadsId: (id: string) => `https://www.goodreads.com/book/show/${id}`,
  amazonId: (id: string) => `https://www.amazon.com/dp/${id}`,
  hardcoverId: (id: string) => `https://hardcover.app/books/${id}`,
  googleBooksId: (id: string) => `https://books.google.com/books?id=${id}`,
  openLibraryId: (id: string) => `https://openlibrary.org/works/${id}`,
  koboId: (id: string) => `https://www.kobo.com/us/en/ebook/${id}`,
  comicvineId: (id: string) => `https://comicvine.gamespot.com/-/4000-${id}/`,
};

export const EPUB_PROVIDER_IDENTIFIER_SCHEMES = {
  goodreadsId: 'GOODREADS',
  amazonId: 'AMAZON',
  hardcoverId: 'HARDCOVER',
  hardcoverEditionId: 'HARDCOVER_EDITION',
  googleBooksId: 'GOOGLE',
  openLibraryId: 'OPENLIBRARY',
  ranobedbId: 'RANOBEDB',
  koboId: 'KOBO',
  lubimyczytacId: 'LUBIMYCZYTAC',
  aladinId: 'ALADIN',
  itunesId: 'ITUNES',
} as const satisfies Partial<Record<BookWritePayloadKey, string>>;
