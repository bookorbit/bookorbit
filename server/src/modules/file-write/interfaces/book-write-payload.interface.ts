import type { BookFileWriteField, CustomMetadataBookValue, PublishedDatePrecision, SortTextSource } from '@bookorbit/types';

export interface BookWritePayload {
  title?: string | null;
  /** What Library Order files the book under: the stored Sort Title, else the title. Only an EPUB takes it. */
  sortTitle?: string | null;
  /** Where `sortTitle` came from. An automatic value never replaces one a file already carries. */
  sortTitleSource?: SortTextSource;
  subtitle?: string | null;
  description?: string | null;
  publisher?: string | null;
  publishedDate?: string | null;
  /** `month` when the first of the month in `publishedDate` only stands for the month. */
  publishedDatePrecision?: PublishedDatePrecision | null;
  publishedYear?: number | null;
  language?: string | null;
  pageCount?: number | null;
  seriesName?: string | null;
  seriesIndex?: string | null;
  isbn10?: string | null;
  isbn13?: string | null;
  rating?: number | null;
  authors?: { name: string; sortName: string | null }[];
  genres?: string[];
  tags?: string[];
  googleBooksId?: string | null;
  goodreadsId?: string | null;
  amazonId?: string | null;
  hardcoverId?: string | null;
  hardcoverEditionId?: string | null;
  openLibraryId?: string | null;
  ranobedbId?: string | null;
  koboId?: string | null;
  lubimyczytacId?: string | null;
  aladinId?: string | null;
  comicvineId?: string | null;
  comicIssueNumber?: string | null;
  comicVolumeName?: string | null;
  comicPencillers?: string[];
  comicInkers?: string[];
  comicColorists?: string[];
  comicLetterers?: string[];
  comicCoverArtists?: string[];
  comicCharacters?: string[];
  comicTeams?: string[];
  comicLocations?: string[];
  comicStoryArcs?: string[];
  itunesId?: string | null;
  audibleId?: string | null;
  librofmId?: string | null;
  narrators?: string[];
  customMetadata?: CustomMetadataBookValue[];
  coverBytes?: Buffer | null;
}

export type BookWritePayloadKey = BookFileWriteField;

/** The published date as a file should state it: a date known to the month carries no day. */
export function publishedDateText(payload: Pick<BookWritePayload, 'publishedDate' | 'publishedDatePrecision'>): string | null {
  if (!payload.publishedDate) return null;
  return payload.publishedDatePrecision === 'month' ? payload.publishedDate.slice(0, 7) : payload.publishedDate;
}

type AssertNoFieldDrift<T extends never> = T;
export type BookWritePayloadMissingFieldCheck = AssertNoFieldDrift<Exclude<BookWritePayloadKey, keyof BookWritePayload>>;
export type BookWritePayloadExtraFieldCheck = AssertNoFieldDrift<
  Exclude<keyof BookWritePayload, BookWritePayloadKey | 'customMetadata' | 'publishedDatePrecision' | 'sortTitleSource'>
>;
