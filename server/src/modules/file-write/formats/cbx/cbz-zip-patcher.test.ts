import { EventEmitter } from 'events';
import { PassThrough, Readable } from 'stream';
import type { MockedFunction } from 'vitest';
import { createWriteStream } from 'fs';
import * as fs from 'fs/promises';
import { randomUUID } from 'crypto';
import * as unzipper from 'unzipper';
import { ZipArchive } from 'archiver';

import { readComicInfoFromZip, writeComicInfoToZip } from './cbz-zip-patcher';

vi.mock('fs', async () => {
  const actual = await vi.importActual('fs');
  return {
    ...actual,
    createWriteStream: vi.fn(),
  };
});

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual('fs/promises');
  return {
    ...actual,
    rename: vi.fn(),
    unlink: vi.fn(),
  };
});

vi.mock('crypto', async () => {
  const actual = await vi.importActual('crypto');
  return {
    ...actual,
    randomUUID: vi.fn(),
  };
});

vi.mock('unzipper', () => ({
  Open: {
    file: vi.fn(),
  },
}));

let lastArchive: EventEmitter & {
  append: vi.Mock;
  pipe: vi.Mock;
  finalize: vi.Mock;
};

const processedEntries: string[] = [];

vi.mock('archiver', () => ({
  ZipArchive: vi.fn(function () {
    let output: EventEmitter | null = null;
    const emitter = new EventEmitter() as EventEmitter & {
      append: vi.Mock;
      pipe: vi.Mock;
      finalize: vi.Mock;
    };
    // The real archiver emits `entry` once it has consumed and written an appended source.
    emitter.append = vi.fn((source: unknown, data: { name: string }) => {
      if (source instanceof Readable) source.resume();
      setImmediate(() => {
        processedEntries.push(data.name);
        emitter.emit('entry', data);
      });
      return emitter;
    });
    emitter.pipe = vi.fn((out: EventEmitter) => {
      output = out;
    });
    emitter.finalize = vi.fn(() => {
      setImmediate(() => output?.emit('close'));
    });
    lastArchive = emitter;
    return emitter;
  }),
}));

const mockCreateWriteStream = createWriteStream as MockedFunction<typeof createWriteStream>;
const mockRename = fs.rename as MockedFunction<typeof fs.rename>;
const mockUnlink = fs.unlink as MockedFunction<typeof fs.unlink>;
const mockRandomUuid = randomUUID as MockedFunction<typeof randomUUID>;
const mockOpenFile = unzipper.Open.file as MockedFunction<typeof unzipper.Open.file>;
const streamFrom = (value: string) => Readable.from([Buffer.from(value)]);

describe('cbz-zip-patcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    processedEntries.length = 0;
    mockRandomUuid.mockReturnValue('uuid-1234');
    mockRename.mockResolvedValue(undefined);
    mockUnlink.mockResolvedValue(undefined);
    mockCreateWriteStream.mockImplementation(() => new PassThrough() as never);
  });

  it('readComicInfoFromZip finds comicinfo case-insensitively at the archive root only', async () => {
    mockOpenFile.mockResolvedValue({
      files: [
        { path: 'Issue 1/ComicInfo.xml', buffer: vi.fn().mockResolvedValue(Buffer.from('<ComicInfo><Title>Nested</Title></ComicInfo>')) },
        { path: 'comicinfo.XML', buffer: vi.fn().mockResolvedValue(Buffer.from('<ComicInfo/>')) },
      ],
    } as never);

    await expect(readComicInfoFromZip('/book.cbz')).resolves.toBe('<ComicInfo/>');
  });

  it('readComicInfoFromZip returns null when comic info is absent', async () => {
    mockOpenFile.mockResolvedValue({ files: [{ path: 'a.txt' }] } as never);

    await expect(readComicInfoFromZip('/book.cbz')).resolves.toBeNull();
  });

  it('writeComicInfoToZip preserves other entries and writes xml to existing comic info path', async () => {
    const existingEntry = {
      path: 'comicinfo.XML',
      stream: vi.fn(() => streamFrom('oldxml')),
    };
    const imageEntry = {
      path: 'pages/001.jpg',
      stream: vi.fn(() => streamFrom('img')),
    };

    mockOpenFile.mockResolvedValue({ files: [existingEntry, imageEntry] } as never);

    await writeComicInfoToZip('/books/a.cbz', '<ComicInfo><Title>New</Title></ComicInfo>');

    expect(ZipArchive).toHaveBeenCalledWith({ zlib: { level: 6 } });
    expect(imageEntry.stream).toHaveBeenCalledTimes(1);
    expect(lastArchive.append).toHaveBeenCalledWith(expect.objectContaining({ pipe: expect.any(Function) }), { name: 'pages/001.jpg' });
    expect(lastArchive.append).toHaveBeenCalledWith(Buffer.from('<ComicInfo><Title>New</Title></ComicInfo>', 'utf-8'), {
      name: 'comicinfo.XML',
    });
    expect(mockRename).toHaveBeenCalledWith('/books/.cbx-write-uuid-1234', '/books/a.cbz');
  });

  it('opens each page stream only after the previous page was written', async () => {
    const openedAfter: string[][] = [];
    const pages = ['pages/001.jpg', 'pages/002.jpg', 'pages/003.jpg'].map((path) => ({
      path,
      stream: vi.fn(() => {
        openedAfter.push([...processedEntries]);
        return streamFrom(path);
      }),
    }));

    mockOpenFile.mockResolvedValue({ files: pages } as never);

    await writeComicInfoToZip('/books/a.cbz', '<ComicInfo/>');

    expect(openedAfter).toEqual([[], ['pages/001.jpg'], ['pages/001.jpg', 'pages/002.jpg']]);
    expect(processedEntries).toEqual(['pages/001.jpg', 'pages/002.jpg', 'pages/003.jpg', 'ComicInfo.xml']);
    for (const page of pages) expect(page.stream).toHaveBeenCalledTimes(1);
  });

  it('rejects when a source entry stream errors while patching', async () => {
    const sourceError = Object.assign(new Error('ENOENT: no such file or directory, open /books/a.cbz'), { code: 'ENOENT' });
    const imageEntry = {
      path: 'pages/001.jpg',
      stream: vi.fn(() => {
        const source = new PassThrough();
        process.nextTick(() => source.emit('error', sourceError));
        return source;
      }),
    };
    mockOpenFile.mockResolvedValue({ files: [imageEntry] } as never);

    await expect(writeComicInfoToZip('/books/a.cbz', '<ComicInfo/>')).rejects.toThrow('ENOENT');

    expect(imageEntry.stream).toHaveBeenCalledTimes(1);
    expect(mockRename).not.toHaveBeenCalled();
  });

  it('deletes temp archive when rename fails', async () => {
    mockOpenFile.mockResolvedValue({ files: [] } as never);
    mockRename.mockRejectedValue(new Error('cross-device link'));

    await expect(writeComicInfoToZip('/books/a.cbz', '<ComicInfo/>')).rejects.toThrow('cross-device link');

    expect(mockUnlink).toHaveBeenCalledWith('/books/.cbx-write-uuid-1234');
  });
});
