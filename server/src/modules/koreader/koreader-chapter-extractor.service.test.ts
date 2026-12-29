import { Logger } from '@nestjs/common';
import * as unzipper from 'unzipper';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KoreaderChapterExtractorService } from './koreader-chapter-extractor.service';

vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

const FILE = { absolutePath: '/path/to/book.epub', format: 'epub' };
const STORED = [{ chapterIndex: 0, href: 'OPS/chapter.xhtml', title: '第一章' }];

const CONTAINER = '<container><rootfiles><rootfile full-path="OPS/content.opf"/></rootfiles></container>';
const PACKAGE = `<package><manifest>
  <item id="nav" href="nav.xhtml" properties="nav"/>
  <item id="chapter" href="chapter.xhtml"/>
</manifest><spine><itemref idref="chapter"/></spine></package>`;
const NAV = `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><section><nav epub:type="toc"><ol>
  <li><span>Part 1</span><ol>
    <li><a href="chapter.xhtml#start"><ruby>第一章<rt>だいいっしょう</rt></ruby></a></li>
    <li><a href="chapter.xhtml#next">Later in the same chapter</a></li>
  </ol></li>
</ol></nav></section></body></html>`;

function makeZip(nav: string) {
  return {
    files: Object.entries({ 'META-INF/container.xml': CONTAINER, 'OPS/content.opf': PACKAGE, 'OPS/nav.xhtml': nav }).map(([path, content]) => ({
      path,
      buffer: () => Promise.resolve(Buffer.from(content)),
    })),
  } as unknown as unzipper.CentralDirectory;
}

describe('KoreaderChapterExtractorService', () => {
  const repo = {
    findChapterExtractionFile: vi.fn(),
    getChapters: vi.fn(),
    replaceExtractedChapters: vi.fn(),
  };
  const open = vi.spyOn(unzipper.Open, 'file');
  let service: KoreaderChapterExtractorService;

  beforeEach(() => {
    vi.clearAllMocks();
    repo.findChapterExtractionFile.mockResolvedValue(FILE);
    repo.getChapters.mockResolvedValue([]);
    repo.replaceExtractedChapters.mockResolvedValue(true);
    open.mockResolvedValue(makeZip(NAV));
    service = new KoreaderChapterExtractorService(repo as never);
  });

  it.each([undefined, { absolutePath: '/path/to/book.pdf', format: 'pdf' }])('skips a missing or non-EPUB file (%j)', async (file) => {
    repo.findChapterExtractionFile.mockResolvedValue(file);

    await expect(service.extractAndStoreChapters(1)).resolves.toEqual([]);
    expect(open).not.toHaveBeenCalled();
  });

  it('uses current cached titles without opening the archive', async () => {
    repo.getChapters.mockResolvedValue(STORED);

    await expect(service.extractAndStoreChapters(1)).resolves.toEqual(STORED);
    expect(repo.getChapters).toHaveBeenCalledWith(1, 2);
    expect(open).not.toHaveBeenCalled();
  });

  it('extracts the first linked ruby label from a wrapped TOC under a linkless parent', async () => {
    await expect(service.extractAndStoreChapters(1)).resolves.toEqual(STORED);
    expect(repo.getChapters).toHaveBeenCalledWith(1, 2);
    expect(repo.replaceExtractedChapters).toHaveBeenCalledWith(1, FILE.absolutePath, 2, STORED);
  });

  it('returns cached chapters to concurrent callers while extracting only once', async () => {
    let finish!: (zip: unzipper.CentralDirectory) => void;
    let markStarted!: () => void;
    const pending = new Promise<unzipper.CentralDirectory>((resolve) => {
      finish = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    open.mockImplementationOnce(() => {
      markStarted();
      return pending;
    });
    repo.getChapters.mockResolvedValueOnce([]).mockResolvedValueOnce(STORED);

    const extraction = service.extractAndStoreChapters(1);
    await started;
    const concurrentResult = service.extractAndStoreChapters(1);
    await expect(concurrentResult).resolves.toEqual(STORED);
    finish(makeZip(NAV));
    await extraction;

    expect(open).toHaveBeenCalledTimes(1);
    expect(repo.replaceExtractedChapters).toHaveBeenCalledTimes(1);
  });

  it('preserves the cache on a read failure and retries the next time', async () => {
    open.mockRejectedValueOnce(new Error('bad zip'));

    await expect(service.extractAndStoreChapters(1)).resolves.toEqual([]);
    expect(repo.replaceExtractedChapters).not.toHaveBeenCalled();
    await expect(service.extractAndStoreChapters(1)).resolves.toHaveLength(1);
    expect(open).toHaveBeenCalledTimes(2);
  });
});
