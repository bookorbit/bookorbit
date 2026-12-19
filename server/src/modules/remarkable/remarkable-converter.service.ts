import { BadRequestException, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExtractorFromFile, UnrarError } from 'node-unrar-js';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { compareArchiveEntryNames } from '../../common/archive-entry-sort';
import { createCbzZipEntryReadStream, readCbzZipIndex } from '../../common/cbz-zip-reader';
import { detectComicContainerFormat } from '../../common/comic-format-detect';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { REMARKABLE_MAX_FILE_BYTES, REMARKABLE_PAPER_PRO_HEIGHT, REMARKABLE_PAPER_PRO_WIDTH } from './remarkable.constants';

const COMIC_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif']);
const QUALITY_LADDER = [82, 68, 52] as const;

function isComicImage(entryName: string): boolean {
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.split('/').some((part) => part.startsWith('.') || part === '__MACOSX')) {
    return false;
  }
  const dot = normalized.lastIndexOf('.');
  return dot !== -1 && COMIC_IMAGE_EXTS.has(normalized.slice(dot).toLowerCase());
}

async function readStreamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

@Injectable()
export class RemarkableConverterService {
  private readonly logger = new Logger(RemarkableConverterService.name);

  async convertComicToPdf(input: { userId: number; bookId: number; absolutePath: string; sourceFormat: 'cbz' | 'cbr' }): Promise<Buffer> {
    const start = Date.now();
    this.logger.log(
      `[remarkable.convert] [start] userId=${input.userId} bookId=${input.bookId} sourceFormat=${input.sourceFormat} - converting comic to PDF`,
    );

    try {
      const container = await detectComicContainerFormat(input.absolutePath, input.sourceFormat);
      const pages = container === 'cbr' ? await this.extractCbrImages(input.absolutePath) : await this.extractCbzImages(input.absolutePath);

      if (pages.length === 0) {
        throw new UnprocessableEntityException('No readable image pages found inside this comic archive.');
      }

      let lastPdf: Buffer | null = null;
      for (const quality of QUALITY_LADDER) {
        const pdfBytes = await this.buildPdfFromImages(pages, quality);
        lastPdf = Buffer.from(pdfBytes);
        if (lastPdf.byteLength <= REMARKABLE_MAX_FILE_BYTES) {
          this.logger.log(
            `[remarkable.convert] [end] userId=${input.userId} bookId=${input.bookId} durationMs=${Date.now() - start} sourceFormat=${input.sourceFormat} pages=${pages.length} quality=${quality} bytes=${lastPdf.byteLength} - comic converted to PDF`,
          );
          return lastPdf;
        }
      }

      throw new BadRequestException(
        `Converted PDF (${Math.round((lastPdf?.byteLength ?? 0) / (1024 * 1024))} MB) exceeds the 100 MB reMarkable Cloud upload limit.`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[remarkable.convert] [fail] userId=${input.userId} bookId=${input.bookId} durationMs=${Date.now() - start} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(message)}" - comic conversion failed`,
      );
      throw error;
    }
  }

  protected async extractCbzImages(absolutePath: string): Promise<Buffer[]> {
    const index = await readCbzZipIndex(absolutePath);
    if (!index) {
      throw new UnprocessableEntityException('CBZ archive is unreadable.');
    }
    const entries = index.entries.filter((entry) => isComicImage(entry.name)).sort((a, b) => compareArchiveEntryNames(a.name, b.name));

    const pages: Buffer[] = [];
    for (const entry of entries) {
      const stream = createCbzZipEntryReadStream(absolutePath, entry);
      pages.push(await readStreamToBuffer(stream));
    }
    return pages;
  }

  protected async extractCbrImages(absolutePath: string): Promise<Buffer[]> {
    const listExtractor = await createExtractorFromFile({ filepath: absolutePath });
    const { fileHeaders } = listExtractor.getFileList();
    const names: string[] = [];
    try {
      for (const header of fileHeaders) {
        if (!header.flags.directory && isComicImage(header.name)) {
          names.push(header.name);
        }
      }
    } catch (err) {
      if (!(err instanceof UnrarError) || names.length === 0) {
        throw new UnprocessableEntityException(`CBR archive is unreadable: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    names.sort((a, b) => compareArchiveEntryNames(a, b));
    if (names.length === 0) return [];

    const tmpDir = await mkdtemp(join(tmpdir(), 'bookorbit-rm-cbr-'));
    try {
      const extractExtractor = await createExtractorFromFile({ filepath: absolutePath, targetPath: tmpDir });
      const { files } = extractExtractor.extract({ files: names });
      const byName = new Map<string, Buffer>();
      for (const file of files) {
        if (file.fileHeader.flags.directory) continue;
        if (file.extraction) {
          byName.set(file.fileHeader.name, Buffer.from(file.extraction));
        } else {
          try {
            byName.set(file.fileHeader.name, await readFile(join(tmpDir, file.fileHeader.name)));
          } catch {
            // Skip unreadable entry
          }
        }
      }

      return names.map((name) => byName.get(name)).filter((buf): buf is Buffer => Boolean(buf));
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  protected async buildPdfFromImages(rawImages: Buffer[], quality: number): Promise<Uint8Array> {
    const pdf = await PDFDocument.create();
    for (const rawImage of rawImages) {
      const jpegBuffer = await sharp(rawImage)
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize({
          width: REMARKABLE_PAPER_PRO_WIDTH,
          height: REMARKABLE_PAPER_PRO_HEIGHT,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();

      const embedded = await pdf.embedJpg(jpegBuffer);
      const page = pdf.addPage([embedded.width, embedded.height]);
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width: embedded.width,
        height: embedded.height,
      });
    }
    return pdf.save({ useObjectStreams: true });
  }
}
