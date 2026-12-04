import { readFile, rename, stat, unlink, writeFile } from 'fs/promises';
import type { MockedFunction } from 'vitest';
import { randomUUID } from 'crypto';
import { PDFDocument } from 'pdf-lib';

import { extractXmpXml, parseXmp } from '../../../../common/pdf-xmp-reader';
import { PDF_WORKER_WRITE_THRESHOLD_BYTES, PdfFormatWriter } from './pdf-format-writer';
import { writePdfMetadataInWorker } from './pdf-worker-runner';

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual('fs/promises');
  return {
    ...actual,
    readFile: vi.fn(),
    stat: vi.fn(),
    writeFile: vi.fn(),
    rename: vi.fn(),
    unlink: vi.fn(),
    chmod: vi.fn().mockResolvedValue(undefined),
    chown: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('crypto', async () => {
  const actual = await vi.importActual('crypto');
  return {
    ...actual,
    randomUUID: vi.fn(),
  };
});

vi.mock('./pdf-worker-runner', () => ({
  writePdfMetadataInWorker: vi.fn(),
}));

const mockReadFile = readFile as MockedFunction<typeof readFile>;
const mockStat = stat as MockedFunction<typeof stat>;
const mockWriteFile = writeFile as MockedFunction<typeof writeFile>;
const mockRename = rename as MockedFunction<typeof rename>;
const mockUnlink = unlink as MockedFunction<typeof unlink>;
const mockRandomUuid = randomUUID as MockedFunction<typeof randomUUID>;
const mockWritePdfMetadataInWorker = writePdfMetadataInWorker as MockedFunction<typeof writePdfMetadataInWorker>;

describe('PdfFormatWriter', () => {
  let pdfBytes: Buffer;

  beforeAll(async () => {
    const document = await PDFDocument.create({ updateMetadata: false });
    document.addPage([200, 200]);
    pdfBytes = Buffer.from(await document.save());
  });

  async function openAsEncrypted(): Promise<PDFDocument> {
    const document = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    Object.defineProperty(document, 'isEncrypted', { value: true });
    vi.spyOn(document, 'save');
    vi.mocked(PDFDocument.load).mockResolvedValue(document);
    return document;
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.spyOn(PDFDocument, 'load');
    mockReadFile.mockResolvedValue(pdfBytes as never);
    mockStat.mockResolvedValue({ size: PDF_WORKER_WRITE_THRESHOLD_BYTES - 1 } as never);
    mockWriteFile.mockResolvedValue(undefined);
    mockRename.mockResolvedValue(undefined);
    mockUnlink.mockResolvedValue(undefined);
    mockRandomUuid.mockReturnValue('abc-uuid');
    mockWritePdfMetadataInWorker.mockResolvedValue({ status: 'success', fieldsWritten: ['title'], durationMs: 200 });
  });

  it('returns dry-run result without touching filesystem/pdf-lib', async () => {
    const writer = new PdfFormatWriter();

    const result = await writer.write('/a.pdf', { title: 'Dune' }, { fieldMask: new Set(['title']), dryRun: true });

    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('dry-run');
    expect(mockStat).not.toHaveBeenCalled();
    expect(mockReadFile).not.toHaveBeenCalled();
    expect(PDFDocument.load).not.toHaveBeenCalled();
  });

  it('writes PDF metadata + XMP and atomically replaces file', async () => {
    const writer = new PdfFormatWriter();

    const payload = {
      title: 'Dune',
      authors: [{ name: 'Frank Herbert', sortName: null }],
      description: 'Sci-fi classic',
      publisher: 'Ace',
      publishedYear: 1965,
      genres: ['Sci-Fi'],
      tags: ['Classic'],
    };

    const result = await writer.write('/books/dune.pdf', payload, {
      fieldMask: new Set(['title', 'authors', 'description', 'publisher', 'publishedYear', 'genres', 'tags']),
      dryRun: false,
    });

    const [tempPath, savedBytes] = mockWriteFile.mock.calls[0];
    const saved = await PDFDocument.load(savedBytes as Uint8Array, { updateMetadata: false });
    expect(saved.getTitle()).toBe('Dune');
    expect(saved.getAuthor()).toBe('Frank Herbert');
    expect(saved.getSubject()).toBe('Sci-fi classic');
    expect(saved.getKeywords()).toBe('Sci-Fi, Classic');
    expect(parseXmp(extractXmpXml(saved)!)).toMatchObject({
      title: 'Dune',
      authors: [{ name: 'Frank Herbert', sortName: null }],
      description: 'Sci-fi classic',
      publisher: 'Ace',
      publishedYear: 1965,
      genres: ['Sci-Fi'],
      tags: ['Classic'],
    });

    expect(tempPath).toBe('/books/.tmp-abc-uuid.pdf');
    expect(mockRename).toHaveBeenCalledWith('/books/.tmp-abc-uuid.pdf', '/books/dune.pdf');
    expect(result.status).toBe('success');
  });

  it('delegates large PDFs to a worker without loading or saving on the main thread', async () => {
    mockStat.mockResolvedValue({ size: PDF_WORKER_WRITE_THRESHOLD_BYTES } as never);

    const writer = new PdfFormatWriter();
    const payload = {
      title: 'Dune',
      authors: [{ name: 'Frank Herbert', sortName: null }],
      coverBytes: Buffer.from('cover'),
    };

    const result = await writer.write('/books/large.pdf', payload, {
      fieldMask: new Set(['title', 'authors', 'coverBytes']),
      dryRun: false,
    });

    expect(mockWritePdfMetadataInWorker).toHaveBeenCalledWith({
      filePath: '/books/large.pdf',
      payload,
      fieldMask: ['title', 'authors'],
    });
    expect(mockReadFile).not.toHaveBeenCalled();
    expect(PDFDocument.load).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
    expect(mockRename).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'success', fieldsWritten: ['title'] });
    expect(typeof result.durationMs).toBe('number');
  });

  it('propagates worker failures for large PDFs', async () => {
    mockStat.mockResolvedValue({ size: PDF_WORKER_WRITE_THRESHOLD_BYTES + 1 } as never);
    mockWritePdfMetadataInWorker.mockRejectedValue(new Error('worker failed'));

    const writer = new PdfFormatWriter();

    await expect(writer.write('/books/large.pdf', { title: 'Dune' }, { fieldMask: new Set(['title']), dryRun: false })).rejects.toThrow(
      'worker failed',
    );

    expect(mockReadFile).not.toHaveBeenCalled();
    expect(PDFDocument.load).not.toHaveBeenCalled();
  });

  it('deletes temp file when rename fails', async () => {
    mockRename.mockRejectedValue(new Error('permission denied'));

    const writer = new PdfFormatWriter();

    await expect(writer.write('/books/dune.pdf', { title: 'Dune' }, { fieldMask: new Set(['title']), dryRun: false })).rejects.toThrow(
      'permission denied',
    );

    expect(mockUnlink).toHaveBeenCalledWith('/books/.tmp-abc-uuid.pdf');
  });

  it('deletes temp file when writing it fails', async () => {
    mockWriteFile.mockRejectedValue(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));

    const writer = new PdfFormatWriter();

    await expect(writer.write('/books/dune.pdf', { title: 'Dune' }, { fieldMask: new Set(['title']), dryRun: false })).rejects.toThrow(
      'no space left on device',
    );

    expect(mockRename).not.toHaveBeenCalled();
    expect(mockUnlink).toHaveBeenCalledWith('/books/.tmp-abc-uuid.pdf');
  });

  it('skips encrypted PDFs without mutating or rewriting the file', async () => {
    const pdfDoc = await openAsEncrypted();

    const writer = new PdfFormatWriter();

    const result = await writer.write('/books/secret.pdf', { title: 'Dune' }, { fieldMask: new Set(['title']), dryRun: false });

    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('encrypted-pdf');
    expect(result.fieldsWritten).toEqual([]);
    expect(typeof result.durationMs).toBe('number');

    // The file must be left untouched: no metadata applied, nothing saved or replaced.
    expect(pdfDoc.getTitle()).toBeUndefined();
    expect(pdfDoc.save).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
    expect(mockRename).not.toHaveBeenCalled();
  });

  it('checks encryption before mutating, even when no writable fields are in the mask', async () => {
    const pdfDoc = await openAsEncrypted();

    const writer = new PdfFormatWriter();

    const result = await writer.write('/books/secret.pdf', { title: 'Dune' }, { fieldMask: new Set([]), dryRun: false });

    expect(PDFDocument.load).toHaveBeenCalledWith(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('encrypted-pdf');
    expect(pdfDoc.save).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
  });
});
