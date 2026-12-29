import { randomUUID } from 'crypto';
import { readFile, unlink, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib';

import { PDF_BOOK_FILE_WRITE_FIELDS, type WriteResult } from '@bookorbit/types';
import { extractXmpXml, type XmpParsed } from '../../../../common/pdf-xmp-reader';
import { splitPdfInfoList } from '../../../../common/utils/pdf-info.utils';
import type { BookWritePayload, BookWritePayloadKey } from '../../interfaces/book-write-payload.interface';
import { replaceFileAtomically } from '../shared/atomic-file-replace';
import { BOOKORBIT_NS_PREFIX } from '../shared/bookorbit-ns';
import { resolveFieldsWritten } from '../shared/resolve-fields-written';
import { isSameList, isSamePublicationDate, isSameSet, isSameText, mergeKeywords, mergeXmp, resolvePublicationDate } from './pdf-xmp-builder';

const PDF_WRITABLE_FIELDS = new Set<BookWritePayloadKey>(PDF_BOOK_FILE_WRITE_FIELDS);

export function resolvePdfFieldsWritten(
  payload: BookWritePayload,
  fieldMask: Set<BookWritePayloadKey>,
): {
  fieldsWritten: string[];
  pdfFieldMask: Set<BookWritePayloadKey>;
} {
  const pdfFieldMask = new Set([...fieldMask].filter((key) => PDF_WRITABLE_FIELDS.has(key)));
  return {
    fieldsWritten: resolveFieldsWritten(payload, pdfFieldMask),
    pdfFieldMask,
  };
}

export function pdfTempPathFor(filePath: string): string {
  return join(dirname(filePath), `.tmp-${randomUUID()}.pdf`);
}

export async function removePdfTempFile(tempPath: string): Promise<void> {
  try {
    await unlink(tempPath);
  } catch {
    // Absent once the replace succeeded or before the write began.
  }
}

export async function writePdfMetadataInProcess(
  filePath: string,
  payload: BookWritePayload,
  pdfFieldMask: Set<BookWritePayloadKey>,
  startedAt = Date.now(),
  tempPath = pdfTempPathFor(filePath),
): Promise<WriteResult> {
  const fieldsWritten = resolveFieldsWritten(payload, pdfFieldMask);
  const originalBytes = await readFile(filePath);
  // Left to itself, pdf-lib names itself as the producer of every file it opens.
  const pdfDoc = await PDFDocument.load(originalBytes, { ignoreEncryption: true, updateMetadata: false });

  // pdf-lib cannot re-encrypt, so saving an encrypted PDF would strip its
  // encryption and write back still-encrypted byte streams, silently corrupting
  // the file. Skip the file write (DB metadata is persisted separately).
  if (pdfDoc.isEncrypted) {
    return { status: 'skipped', reason: 'encrypted-pdf', fieldsWritten: [], durationMs: Date.now() - startedAt };
  }

  const modifiedAt = new Date();
  const { xmpXml, stored, claimsPdfA1 } = mergeXmp(extractXmpXml(pdfDoc), payload, pdfFieldMask, modifiedAt);
  updateInfoDict(pdfDoc, payload, pdfFieldMask, stored);
  pdfDoc.setModificationDate(modifiedAt);
  embedXmp(pdfDoc, xmpXml);

  // PDF/A-1 is based on PDF 1.4, which has no object streams.
  const savedBytes = await pdfDoc.save({ useObjectStreams: !claimsPdfA1 });

  try {
    await writeFile(tempPath, savedBytes);
    await replaceFileAtomically(tempPath, filePath);
  } catch (error) {
    await removePdfTempFile(tempPath);
    throw error;
  }

  return { status: 'success', fieldsWritten, durationMs: Date.now() - startedAt };
}

/**
 * Brings the Info entries in line with the XMP packet. An entry changes only when the value BookOrbit
 * holds is another one than a scan takes from the file. The software that made the PDF and the day it
 * was made are not BookOrbit's: the publication date has a place of its own in the XMP packet.
 */
function updateInfoDict(pdfDoc: PDFDocument, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>, xmp: XmpParsed | null): void {
  const info = {
    title: readInfo(() => pdfDoc.getTitle()),
    author: readInfo(() => pdfDoc.getAuthor()),
    subject: readInfo(() => pdfDoc.getSubject()),
    keywords: readInfo(() => pdfDoc.getKeywords()),
  };
  // Without an XMP packet a scan takes these from the Info entries instead.
  const stored = {
    title: xmp ? xmp.title : info.title,
    authors: xmp ? xmp.authors.map((author) => author.name) : splitPdfInfoList(info.author),
    description: xmp ? xmp.description : info.subject,
    genres: xmp?.genres ?? [],
    tags: xmp ? xmp.tags : splitPdfInfoList(info.keywords),
  };

  const syncText = (
    entry: string,
    infoValue: string | null,
    storedValue: string | null,
    value: string | null,
    set: (value: string) => void,
  ): void => {
    if (value !== null) {
      if (!isSameText(storedValue, value) && !isSameText(infoValue, value)) set(value);
    } else if (storedValue !== null && isSameText(infoValue, storedValue)) deleteInfo(pdfDoc, entry);
  };
  if (fieldMask.has('title')) syncText('Title', info.title, stored.title, payload.title ?? null, (value) => pdfDoc.setTitle(value));
  if (fieldMask.has('description')) {
    syncText('Subject', info.subject, stored.description, payload.description ?? null, (value) => pdfDoc.setSubject(value));
  }

  const authors = fieldMask.has('authors') ? (payload.authors ?? []).map((author) => author.name) : stored.authors;
  if (!isSameList(stored.authors, authors)) {
    const isCopy = info.author === stored.authors.join(', ') || isSameList(splitPdfInfoList(info.author), stored.authors);
    if (authors.length > 0) pdfDoc.setAuthor(authors.join(', '));
    else if (isCopy) deleteInfo(pdfDoc, 'Author');
  }

  const genres = fieldMask.has('genres') ? (payload.genres ?? []) : stored.genres;
  const tags = fieldMask.has('tags') ? (payload.tags ?? []) : stored.tags;
  if (!isSameSet(stored.genres, genres) || !isSameSet(stored.tags, tags)) {
    const keywords = mergeKeywords(info.keywords, [...stored.genres, ...stored.tags], [...genres, ...tags]);
    if (keywords === null) deleteInfo(pdfDoc, 'Keywords');
    else pdfDoc.setKeywords([keywords]);
  }

  updateOwnCreationDate(pdfDoc, payload, fieldMask, xmp);
}

/** Earlier versions put the publication date in place of the creation date. Where they did, it still follows it. */
function updateOwnCreationDate(pdfDoc: PDFDocument, payload: BookWritePayload, fieldMask: Set<BookWritePayloadKey>, xmp: XmpParsed | null): void {
  const storedDate = xmp?.publishedDate ?? (xmp?.publishedYear ? `${xmp.publishedYear}-01-01` : null);
  if (storedDate === null || isSamePublicationDate(xmp, payload) || (!fieldMask.has('publishedDate') && !fieldMask.has('publishedYear'))) return;
  if (readInfo(() => pdfDoc.getCreator()) !== BOOKORBIT_NS_PREFIX) return;
  if (readInfo(() => pdfDoc.getCreationDate()?.toISOString()) !== `${storedDate}T00:00:00.000Z`) return;

  const publicationDate = resolvePublicationDate(payload, fieldMask);
  if (publicationDate === null) deleteInfo(pdfDoc, 'CreationDate');
  else pdfDoc.setCreationDate(new Date(`${publicationDate.length === 7 ? `${publicationDate}-01` : publicationDate}T00:00:00.000Z`));
}

// pdf-lib throws on an entry of the wrong type, which is no reason to give up the save.
function readInfo(read: () => string | undefined): string | null {
  try {
    return read()?.trim() || null;
  } catch {
    return null;
  }
}

function deleteInfo(pdfDoc: PDFDocument, entry: string): void {
  const info = pdfDoc.context.lookup(pdfDoc.context.trailerInfo.Info);
  if (info instanceof PDFDict) info.delete(PDFName.of(entry));
}

function embedXmp(pdfDoc: PDFDocument, xmpXml: string): void {
  const xmpStream = pdfDoc.context.stream(Buffer.from(xmpXml, 'utf-8'), { Type: 'Metadata', Subtype: 'XML' });
  const key = PDFName.of('Metadata');
  const existing = pdfDoc.catalog.get(key);
  // pdf-lib saves objects nothing refers to, so a new one for every save would leave each old packet in the file.
  if (existing instanceof PDFRef) pdfDoc.context.assign(existing, xmpStream);
  else pdfDoc.catalog.set(key, pdfDoc.context.register(xmpStream));
}
