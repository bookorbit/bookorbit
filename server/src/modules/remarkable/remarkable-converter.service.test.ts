import { UnprocessableEntityException } from '@nestjs/common';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { RemarkableConverterService } from './remarkable-converter.service';

class TestableConverterService extends RemarkableConverterService {
  constructor(private readonly mockPages: Buffer[]) {
    super();
  }

  protected override extractCbzImages(): Promise<Buffer[]> {
    return Promise.resolve(this.mockPages);
  }
}

describe('RemarkableConverterService', () => {
  it('converts extracted comic images into a valid multi-page PDF resized for Paper Pro', async () => {
    const page1 = await sharp({
      create: { width: 2000, height: 3000, channels: 4, background: { r: 220, g: 120, b: 80, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const page2 = await sharp({
      create: { width: 800, height: 1200, channels: 3, background: { r: 40, g: 90, b: 180 } },
    })
      .webp()
      .toBuffer();

    const service = new TestableConverterService([page1, page2]);
    const pdfBytes = await service.convertComicToPdf({
      userId: 1,
      bookId: 99,
      absolutePath: '/tmp/nonexistent-mocked.cbz',
      sourceFormat: 'cbz',
    });

    const parsed = await PDFDocument.load(pdfBytes);
    expect(parsed.getPageCount()).toBe(2);
    const first = parsed.getPage(0).getSize();
    expect(first.width).toBeLessThanOrEqual(1620);
    expect(first.height).toBeLessThanOrEqual(2160);
    const second = parsed.getPage(1).getSize();
    expect(second.width).toBe(800);
    expect(second.height).toBe(1200);
  });

  it('throws UnprocessableEntityException when archive has no readable image pages', async () => {
    const service = new TestableConverterService([]);

    await expect(
      service.convertComicToPdf({
        userId: 1,
        bookId: 99,
        absolutePath: '/tmp/empty.cbz',
        sourceFormat: 'cbz',
      }),
    ).rejects.toThrow(UnprocessableEntityException);
  });
});
