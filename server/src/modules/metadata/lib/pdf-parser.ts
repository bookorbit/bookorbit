import { readFile, stat } from 'fs/promises';
import { PDFDocument } from 'pdf-lib';

import { BOOKORBIT_NS_PREFIX } from '../../../common/bookorbit-ns';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { splitPdfInfoList } from '../../../common/utils/pdf-info.utils';
import { pickSingleIsbn } from './isbn-detect';
import { extractPdfCover } from './pdf-cover';
import { readPdfIsbnHits } from './pdf-isbn-scan';
import { extractPopplerPdfMetadata, needsPdfPassword, type PdfSourceMetadata } from './pdf-poppler-metadata';
import { extractXmpXml, parseXmp, type XmpParsed } from './pdf-xmp-reader';

export interface PdfParsed {
  title: string | null;
  subtitle: string | null;
  authors: { name: string; sortName: string | null }[];
  description: string | null;
  publisher: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  language: string | null;
  genres: string[];
  tags: string[];
  isbn10: string | null;
  isbn13: string | null;
  seriesName: string | null;
  seriesIndex: string | null;
  rating: number | null;
  pageCount: number | null;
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
  coverBuffer: Buffer | null;
}

export interface PdfParseWarning {
  code: 'cover-extraction-failed' | 'encrypted-metadata-fallback-failed' | 'parse-failed';
  absolutePath: string;
  errorClass: string;
  errorMessage: string;
}

export interface PdfParseOptions {
  extractCover?: boolean;
  /** False leaves the pages unread when the metadata names no ISBN. */
  scanIsbn?: boolean;
  onWarning?: (warning: PdfParseWarning) => void;
}

/** A PDF from this size up is read with poppler alone, because pdf-lib holds the whole file, and every object in it, in memory. */
export const PDF_LIB_MAX_BYTES = 25 * 1024 * 1024;

function clean(value: string | undefined): string | null {
  if (!value) return null;
  const s = value.trim();
  return s.length > 0 ? s : null;
}

function createWarning(code: PdfParseWarning['code'], absolutePath: string, error: unknown): PdfParseWarning {
  const errorClass = error instanceof Error ? error.name : 'Error';
  const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : String(error));
  return { code, absolutePath, errorClass, errorMessage };
}

export async function parsePdfFile(absolutePath: string, options: PdfParseOptions = {}): Promise<PdfParsed | null> {
  try {
    const { size } = await stat(absolutePath);
    const source = size < PDF_LIB_MAX_BYTES ? await readWithPdfLib(absolutePath, options) : await readLargePdf(absolutePath, options);
    return await toPdfParsed(absolutePath, source, options);
  } catch (error) {
    options.onWarning?.(createWarning('parse-failed', absolutePath, error));
    return null;
  }
}

async function readWithPdfLib(absolutePath: string, options: PdfParseOptions): Promise<PdfSourceMetadata> {
  const doc = await PDFDocument.load(await readFile(absolutePath), { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) return readEncrypted(absolutePath, doc.getPageCount(), options);

  return {
    title: clean(doc.getTitle()),
    author: clean(doc.getAuthor()),
    subject: clean(doc.getSubject()),
    keywords: clean(doc.getKeywords()),
    creator: clean(doc.getCreator()),
    producer: clean(doc.getProducer()),
    pageCount: doc.getPageCount(),
    xmpXml: extractXmpXml(doc),
  };
}

/** With nothing known but, perhaps, how many pages there are. */
function lockedPdf(absolutePath: string, pageCount: number | null, error: unknown, options: PdfParseOptions): PdfSourceMetadata {
  options.onWarning?.(createWarning('encrypted-metadata-fallback-failed', absolutePath, error));
  return { title: null, author: null, subject: null, keywords: null, creator: null, producer: null, pageCount, xmpXml: null };
}

async function readLargePdf(absolutePath: string, options: PdfParseOptions): Promise<PdfSourceMetadata> {
  try {
    return await extractPopplerPdfMetadata(absolutePath);
  } catch (error) {
    if (needsPdfPassword(error)) return lockedPdf(absolutePath, null, error, options);
    throw error;
  }
}

/** pdf-lib reads an encrypted file's texts without decrypting them, so only its page count is of use. */
async function readEncrypted(absolutePath: string, pageCount: number, options: PdfParseOptions): Promise<PdfSourceMetadata> {
  try {
    const source = await extractPopplerPdfMetadata(absolutePath);
    return { ...source, pageCount: source.pageCount ?? pageCount };
  } catch (error) {
    return lockedPdf(absolutePath, pageCount, error, options);
  }
}

async function toPdfParsed(absolutePath: string, source: PdfSourceMetadata, options: PdfParseOptions): Promise<PdfParsed> {
  // XMP is the authoritative source; Info Dictionary is fallback-only.
  const xmp: XmpParsed | null = source.xmpXml ? parseXmp(source.xmpXml) : null;
  const hasXmp = xmp !== null;

  const infoKeywords = splitPdfInfoList(source.keywords);
  const isBookorbitInfo = source.creator === BOOKORBIT_NS_PREFIX;
  const infoAuthors = splitPdfInfoList(source.author).map((name) => ({ name, sortName: null }));

  // With no ISBN in the XMP, the one ISBN the first and last pages print, if they print exactly one.
  const isbn =
    xmp?.isbn10 || xmp?.isbn13
      ? { isbn10: xmp.isbn10 ?? null, isbn13: xmp.isbn13 ?? null }
      : options.scanIsbn === false
        ? { isbn10: null, isbn13: null }
        : pickSingleIsbn((await readPdfIsbnHits(absolutePath, source.pageCount)) ?? []);

  let coverBuffer: Buffer | null = null;
  if (options.extractCover === true) {
    try {
      coverBuffer = await extractPdfCover(absolutePath);
    } catch (error) {
      options.onWarning?.(createWarning('cover-extraction-failed', absolutePath, error));
    }
  }

  return {
    title: hasXmp ? xmp.title : source.title,
    subtitle: xmp?.subtitle ?? null,
    authors: hasXmp ? xmp.authors : infoAuthors,
    description: hasXmp ? xmp.description : source.subject,
    publisher: hasXmp ? (xmp.publisher ?? null) : isBookorbitInfo ? source.producer : null,
    publishedDate: xmp?.publishedDate ?? null,
    publishedYear: xmp?.publishedYear ?? null,
    language: xmp?.language ?? null,
    genres: xmp?.genres?.length ? xmp.genres : [],
    // Info Dict keywords are genres+tags mixed; only use as tags when XMP is absent.
    tags: hasXmp ? xmp.tags : infoKeywords,
    isbn10: isbn.isbn10,
    isbn13: isbn.isbn13,
    seriesName: xmp?.seriesName ?? null,
    seriesIndex: xmp?.seriesIndex ?? null,
    rating: xmp?.rating ?? null,
    pageCount: hasXmp ? (xmp.pageCount ?? (xmp.pageCountCleared || isBookorbitInfo ? null : source.pageCount)) : source.pageCount,
    googleBooksId: xmp?.googleBooksId ?? null,
    goodreadsId: xmp?.goodreadsId ?? null,
    amazonId: xmp?.amazonId ?? null,
    hardcoverId: xmp?.hardcoverId ?? null,
    hardcoverEditionId: xmp?.hardcoverEditionId ?? null,
    openLibraryId: xmp?.openLibraryId ?? null,
    ranobedbId: xmp?.ranobedbId ?? null,
    koboId: xmp?.koboId ?? null,
    lubimyczytacId: xmp?.lubimyczytacId ?? null,
    aladinId: xmp?.aladinId ?? null,
    itunesId: xmp?.itunesId ?? null,
    coverBuffer,
  };
}
