import { extractCb7Cover } from '../lib/cover-cb7';
import { extractCbrCover } from '../lib/cover-cbr';
import { extractCbzCover } from '../lib/cover-cbz';
import { extractCb7Metadata, extractCbrMetadata, extractCbzMetadata } from '../lib/cbz-metadata';
import { parseBookFilename } from '../lib/filename-parser';
import { detectComicContainerFormat } from '../../../common/comic-format-detect';
import type { FormatExtractOptions, FormatExtractor, ParsedBookData } from './format-extractor.interface';

type ComicFormat = 'cbz' | 'cbr' | 'cb7';

const metadataExtractors: Record<ComicFormat, (path: string) => ReturnType<typeof extractCbzMetadata>> = {
  cbz: extractCbzMetadata,
  cbr: extractCbrMetadata,
  cb7: extractCb7Metadata,
};

const coverExtractors: Record<ComicFormat, (path: string) => Promise<Buffer | null>> = {
  cbz: extractCbzCover,
  cbr: extractCbrCover,
  cb7: extractCb7Cover,
};

export class ComicFormatExtractor implements FormatExtractor {
  constructor(private readonly format: ComicFormat) {}

  async extract(absolutePath: string, options?: FormatExtractOptions): Promise<ParsedBookData | null> {
    const actualFormat = await detectComicContainerFormat(absolutePath, this.format);
    const [comicMetadata, cover] = await Promise.all([
      metadataExtractors[actualFormat](absolutePath),
      options?.cover === false ? null : coverExtractors[actualFormat](absolutePath).catch(() => null),
    ]);

    const fb = parseBookFilename(absolutePath);
    return {
      title: comicMetadata?.title ?? fb.title,
      description: comicMetadata?.description ?? null,
      isbn10: comicMetadata?.isbn10 ?? null,
      isbn13: comicMetadata?.isbn13 ?? null,
      publisher: comicMetadata?.publisher ?? null,
      publishedDate: comicMetadata?.publishedDate ?? null,
      publishedYear: comicMetadata?.publishedYear ?? fb.publishedYear ?? null,
      publishedMonth: comicMetadata?.publishedMonth ?? null,
      language: comicMetadata?.language ?? null,
      seriesName: comicMetadata?.seriesName ?? null,
      seriesIndex: comicMetadata?.seriesIndex ?? null,
      seriesTotalBooks: comicMetadata?.seriesTotalBooks ?? null,
      authors: comicMetadata?.authors ?? [],
      genres: comicMetadata?.genres ?? [],
      tags: comicMetadata?.tags ?? [],
      googleBooksId: comicMetadata?.googleBooksId ?? null,
      goodreadsId: comicMetadata?.goodreadsId ?? null,
      amazonId: comicMetadata?.amazonId ?? null,
      hardcoverId: comicMetadata?.hardcoverId ?? null,
      hardcoverEditionId: comicMetadata?.hardcoverEditionId ?? null,
      openLibraryId: comicMetadata?.openLibraryId ?? null,
      ranobedbId: comicMetadata?.ranobedbId ?? null,
      koboId: comicMetadata?.koboId ?? null,
      comicvineId: comicMetadata?.comicvineId ?? null,
      lubimyczytacId: comicMetadata?.lubimyczytacId ?? null,
      aladinId: comicMetadata?.aladinId ?? null,
      itunesId: comicMetadata?.itunesId ?? null,
      cover: cover ?? null,
      comicMetadata: comicMetadata?.comicMetadata ?? null,
    };
  }
}
