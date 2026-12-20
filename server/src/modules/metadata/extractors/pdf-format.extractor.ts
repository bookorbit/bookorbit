import { parseBookFilename } from '../lib/filename-parser';
import { parsePdfFile, type PdfParseOptions } from '../lib/pdf-parser';
import type { FormatExtractOptions, FormatExtractor, ParsedBookData } from './format-extractor.interface';

type PdfFormatExtractorOptions = Pick<PdfParseOptions, 'extractCover' | 'onWarning'>;

export class PdfFormatExtractor implements FormatExtractor {
  constructor(private readonly options: PdfFormatExtractorOptions = {}) {}

  async extract(absolutePath: string, options?: FormatExtractOptions): Promise<ParsedBookData | null> {
    const pdf = await parsePdfFile(absolutePath, {
      extractCover: this.options.extractCover === true && options?.cover !== false,
      scanIsbn: options?.isbn !== false,
      onWarning: this.options.onWarning,
    });
    if (!pdf) return null;

    const fb = !pdf.title ? parseBookFilename(absolutePath) : null;
    return {
      title: pdf.title ?? fb?.title ?? null,
      subtitle: pdf.subtitle,
      description: pdf.description,
      isbn10: pdf.isbn10,
      isbn13: pdf.isbn13,
      publisher: pdf.publisher,
      publishedDate: pdf.publishedDate,
      publishedYear: pdf.publishedYear ?? fb?.publishedYear ?? null,
      language: pdf.language,
      seriesName: pdf.seriesName,
      seriesIndex: pdf.seriesIndex,
      authors: pdf.authors,
      genres: pdf.genres,
      tags: pdf.tags,
      rating: pdf.rating,
      googleBooksId: pdf.googleBooksId,
      goodreadsId: pdf.goodreadsId,
      amazonId: pdf.amazonId,
      hardcoverId: pdf.hardcoverId,
      hardcoverEditionId: pdf.hardcoverEditionId,
      openLibraryId: pdf.openLibraryId,
      ranobedbId: pdf.ranobedbId,
      koboId: pdf.koboId,
      lubimyczytacId: pdf.lubimyczytacId,
      aladinId: pdf.aladinId,
      itunesId: pdf.itunesId,
      cover: pdf.coverBuffer,
      pageCount: pdf.pageCount,
    };
  }
}
