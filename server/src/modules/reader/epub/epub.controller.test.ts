import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { FASTIFY_ROUTE_CONFIG_METADATA } from '@nestjs/platform-fastify/constants.js';
import { PassThrough } from 'stream';

import { EpubController } from './epub.controller';

describe('EpubController', () => {
  const epubService = {
    getBookInfo: vi.fn(),
    getMediaOverlayPlaylist: vi.fn(),
    streamMediaOverlayFile: vi.fn(),
    streamFile: vi.fn(),
  };

  const controller = new EpubController(epubService as any);
  const nativeClient = { headers: {} } as any;

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('passes undefined fileId when query is absent', async () => {
    const user = { id: 5, isSuperuser: false, permissions: [] } as any;
    epubService.getBookInfo.mockResolvedValue({ title: 'ok' });

    await controller.getBookInfo(11, undefined, user);

    expect(epubService.getBookInfo).toHaveBeenCalledWith(11, undefined, user);
  });

  it('parses numeric fileId query values', async () => {
    const user = { id: 5, isSuperuser: false, permissions: [] } as any;
    epubService.getBookInfo.mockResolvedValue({ title: 'ok' });

    await controller.getBookInfo(11, ' 12 ', user);

    expect(epubService.getBookInfo).toHaveBeenCalledWith(11, 12, user);
  });

  it.each(['abc', '12abc', '-1', '0'])('rejects invalid fileId query: %s', (fileId) => {
    expect(() => controller.getBookInfo(11, fileId, { id: 5, isSuperuser: false, permissions: [] } as any)).toThrow(
      new BadRequestException('Invalid fileId'),
    );
  });

  it('decodes wildcard file path, sets headers, and streams payload', async () => {
    const user = { id: 1, isSuperuser: false, permissions: [] } as any;
    const stream = new PassThrough();
    const reply = {
      header: vi.fn(),
      send: vi.fn(),
    };

    epubService.streamFile.mockResolvedValue({
      stream,
      contentType: 'application/xhtml+xml',
      size: 321,
    });

    await controller.getFile(9, 'OPS/text/Chapter%201.xhtml', '13', user, nativeClient, reply as any);

    expect(epubService.streamFile).toHaveBeenCalledWith(9, 'OPS/text/Chapter 1.xhtml', 13, user, 'OPS/text/Chapter%201.xhtml');
    expect(reply.header).toHaveBeenCalledWith('Content-Type', 'application/xhtml+xml');
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 321);
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'private, max-age=3600');
    expect(reply.send).toHaveBeenCalledWith(stream);
  });

  describe('book resources opened or embedded by a browser', () => {
    const user = { id: 1, isSuperuser: false, permissions: [] } as any;
    const request = (destination: string) => ({ headers: { 'sec-fetch-dest': destination } }) as any;
    const makeReply = () => ({ code: vi.fn().mockReturnThis(), header: vi.fn(), send: vi.fn() });

    it.each([
      'document',
      'iframe',
      'frame',
      'embed',
      'object',
      'script',
      'worker',
      'sharedworker',
      'serviceworker',
      'xslt',
      'manifest',
      'fencedframe',
    ])('refuses %s requests for an entry before reading the book', async (destination) => {
      await expect(controller.getFile(9, 'OPS/x.js', undefined, user, request(destination), makeReply() as any)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(controller.getMediaOverlayFile(9, 'OPS/a.mp3', undefined, user, request(destination), makeReply() as any)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(epubService.streamFile).not.toHaveBeenCalled();
      expect(epubService.streamMediaOverlayFile).not.toHaveBeenCalled();
    });

    it.each(['empty', 'image', 'font', 'audio', 'video', 'track', 'style'])('serves %s requests', async (destination) => {
      epubService.streamFile.mockResolvedValue({ stream: new PassThrough(), contentType: 'image/png', size: 3 });
      await controller.getFile(9, 'OPS/x.png', undefined, user, request(destination), makeReply() as any);
      expect(epubService.streamFile).toHaveBeenCalledOnce();
    });

    it('serves clients that send no fetch metadata, as the native readers do', async () => {
      epubService.streamFile.mockResolvedValue({ stream: new PassThrough(), contentType: 'text/javascript', size: 3 });
      const reply = makeReply();
      await controller.getFile(9, 'OPS/x.js', undefined, user, nativeClient, reply as any);
      expect(reply.header).toHaveBeenCalledWith('Content-Type', 'text/javascript');
    });

    it('makes every served entry inert and keyed on its fetch destination', async () => {
      epubService.streamFile.mockResolvedValue({ stream: new PassThrough(), contentType: 'image/svg+xml', size: 3 });
      const reply = makeReply();
      await controller.getFile(9, 'OPS/x.svg', undefined, user, request('empty'), reply as any);
      expect(reply.header).toHaveBeenCalledWith('Content-Security-Policy', "sandbox; default-src 'none'");
      expect(reply.header).toHaveBeenCalledWith('Vary', 'Sec-Fetch-Dest');
    });

    it('serves only audio or video types for narration, whatever the manifest declares', async () => {
      const served = async (contentType: string) => {
        epubService.streamMediaOverlayFile.mockResolvedValue({
          body: new PassThrough(),
          length: 1,
          contentType,
          size: 1,
          status: 200,
          contentRange: null,
        });
        const reply = makeReply();
        await controller.getMediaOverlayFile(9, 'OPS/a', undefined, user, request('audio'), reply as any);
        expect(reply.header).toHaveBeenCalledWith('Content-Security-Policy', "sandbox; default-src 'none'");
        expect(reply.header).toHaveBeenCalledWith('Vary', 'Sec-Fetch-Dest');
        return reply.header.mock.calls.find(([name]) => name === 'Content-Type')?.[1];
      };

      expect(await served('audio/mpeg')).toBe('audio/mpeg');
      expect(await served('audio/mp4')).toBe('audio/mp4');
      expect(await served('video/mp4')).toBe('video/mp4');
      expect(await served('text/html')).toBe('application/octet-stream');
      expect(await served('application/xhtml+xml')).toBe('application/octet-stream');
      expect(await served('image/svg+xml')).toBe('application/octet-stream');
      expect(await served('text/javascript')).toBe('application/octet-stream');
    });
  });

  it('delegates media-overlay playlist requests', async () => {
    const user = { id: 5, isSuperuser: false, permissions: [] } as any;
    epubService.getMediaOverlayPlaylist.mockResolvedValue({ items: [] });

    await controller.getMediaOverlay(11, '12', user);

    expect(epubService.getMediaOverlayPlaylist).toHaveBeenCalledWith(11, 12, user);
  });

  it('sets range headers for media-overlay audio files and streams the body', async () => {
    const user = { id: 1, isSuperuser: false, permissions: [] } as any;
    const reply = {
      code: vi.fn().mockReturnThis(),
      header: vi.fn(),
      send: vi.fn(),
    };
    const body = new PassThrough();
    epubService.streamMediaOverlayFile.mockResolvedValue({
      body,
      length: 4,
      contentType: 'audio/mpeg',
      size: 10,
      status: 206,
      contentRange: 'bytes 2-5/10',
    });

    await controller.getMediaOverlayFile(9, 'OPS/audio/ch1.mp3', '13', user, { headers: { range: 'bytes=2-5' } } as any, reply as any);

    expect(epubService.streamMediaOverlayFile).toHaveBeenCalledWith(9, 'OPS/audio/ch1.mp3', 13, 'bytes=2-5', user);
    expect(reply.code).toHaveBeenCalledWith(206);
    expect(reply.header).toHaveBeenCalledWith('Content-Type', 'audio/mpeg');
    expect(reply.header).toHaveBeenCalledWith('Accept-Ranges', 'bytes');
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 4);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes 2-5/10');
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'private, max-age=3600');
    expect(reply.header).not.toHaveBeenCalledWith('X-Content-Length-Full', expect.anything());
    expect(reply.send).toHaveBeenCalledWith(body);
  });

  // A streamed body the compressor took would lose the Content-Length the ranges are read against.
  it('opts the media-overlay audio route out of response compression', () => {
    expect(Reflect.getMetadata(FASTIFY_ROUTE_CONFIG_METADATA, EpubController.prototype.getMediaOverlayFile)).toEqual({ compress: false });
  });

  it('answers an unsatisfiable media-overlay range with 416 and an empty body', async () => {
    const reply = { code: vi.fn().mockReturnThis(), header: vi.fn(), send: vi.fn() };
    epubService.streamMediaOverlayFile.mockResolvedValue({
      body: Buffer.alloc(0),
      length: 0,
      contentType: 'audio/mpeg',
      size: 10,
      status: 416,
      contentRange: 'bytes */10',
    });

    await controller.getMediaOverlayFile(9, 'OPS/audio/ch1.mp3', '13', { id: 1 } as any, { headers: { range: 'bytes=20-' } } as any, reply as any);

    expect(reply.code).toHaveBeenCalledWith(416);
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 0);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes */10');
    expect(reply.send).toHaveBeenCalledWith(Buffer.alloc(0));
  });

  it('names the full length of a whole media-overlay file', async () => {
    const reply = { code: vi.fn().mockReturnThis(), header: vi.fn(), send: vi.fn() };
    epubService.streamMediaOverlayFile.mockResolvedValue({
      body: new PassThrough(),
      length: 10,
      contentType: 'audio/mpeg',
      size: 10,
      status: 200,
      contentRange: null,
    });

    await controller.getMediaOverlayFile(9, 'OPS/audio/ch1.mp3', '13', { id: 1 } as any, { headers: {} } as any, reply as any);

    expect(reply.code).toHaveBeenCalledWith(200);
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 10);
    expect(reply.header).toHaveBeenCalledWith('X-Content-Length-Full', 10);
    expect(reply.header).not.toHaveBeenCalledWith('Content-Range', expect.anything());
  });

  // The router has decoded the wildcard: `%25` arrived as a literal `%`, which a second pass rejected.
  it.each(['OPS/audio/50% off.mp3', 'OPS/audio/track%201.mp3', 'OPS/audio/日本語 1.mp3'])(
    'passes the media-overlay path %s on as the router decoded it',
    async (filePath) => {
      const reply = { code: vi.fn().mockReturnThis(), header: vi.fn(), send: vi.fn() };
      epubService.streamMediaOverlayFile.mockResolvedValue({
        body: Buffer.from('x'),
        length: 1,
        contentType: 'audio/mpeg',
        size: 1,
        status: 200,
        contentRange: null,
      });

      await controller.getMediaOverlayFile(9, filePath, '13', { id: 1 } as any, { headers: {} } as any, reply as any);

      expect(epubService.streamMediaOverlayFile).toHaveBeenCalledWith(9, filePath, 13, undefined, { id: 1 });
    },
  );

  it('does not set content-length when size is zero', async () => {
    const user = { id: 1, isSuperuser: false, permissions: [] } as any;
    const stream = new PassThrough();
    const reply = {
      header: vi.fn(),
      send: vi.fn(),
    };
    epubService.streamFile.mockResolvedValue({
      stream,
      contentType: 'application/xml',
      size: 0,
    });

    await controller.getFile(9, 'META-INF/container.xml', undefined, user, nativeClient, reply as any);

    expect(reply.header).toHaveBeenCalledWith('Content-Type', 'application/xml');
    expect(reply.header).not.toHaveBeenCalledWith('Content-Length', expect.anything());
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'private, max-age=3600');
  });

  it('rejects malformed encoded file paths', async () => {
    await expect(
      controller.getFile(9, 'OPS/text/%E0%A4%A', undefined, { id: 1, isSuperuser: false, permissions: [] } as any, nativeClient, {} as any),
    ).rejects.toThrow(new BadRequestException('Invalid file path'));
  });
});
