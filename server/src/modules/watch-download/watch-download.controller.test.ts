import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { fileValidators } from '../../common/utils/file-range.utils';
import { WatchDownloadController } from './watch-download.controller';

describe('WatchDownloadController.downloadFile', () => {
  const watchDownloads = { authorize: vi.fn() };
  const bookService = { getFileInfo: vi.fn() };
  const controller = new WatchDownloadController(watchDownloads as any, bookService as any, {} as any);

  let directory: string;
  let path: string;
  const size = 10;
  const mtimeMs = 1_700_000_000_000;
  const validators = fileValidators({ id: 41, size, mtimeMs });

  function makeReply() {
    const reply = { header: vi.fn(), type: vi.fn(), status: vi.fn(), send: vi.fn() };
    reply.header.mockReturnValue(reply);
    reply.status.mockReturnValue(reply);
    return reply;
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    directory = await mkdtemp(join(tmpdir(), 'watch-download-'));
    path = join(directory, 'book.m4b');
    await writeFile(path, '0123456789');
    watchDownloads.authorize.mockResolvedValue({ id: 7 });
    bookService.getFileInfo.mockResolvedValue({ path, size, mtimeMs, format: 'M4B' });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('sends validators so an interrupted download can resume', async () => {
    const reply = makeReply();

    await controller.downloadFile(41, 'Bearer ticket', undefined, reply as any);

    expect(reply.header).toHaveBeenCalledWith('Accept-Ranges', 'bytes');
    expect(reply.header).toHaveBeenCalledWith('ETag', validators.etag);
    expect(reply.header).toHaveBeenCalledWith('Last-Modified', validators.lastModified);
    expect(reply.header).toHaveBeenCalledWith('Content-Length', size);
    expect(reply.type).toHaveBeenCalledWith('audio/mp4');
    expect(reply.status).not.toHaveBeenCalled();
  });

  it('resumes from the offset when If-Range matches the file', async () => {
    const reply = makeReply();

    await controller.downloadFile(41, 'Bearer ticket', 'bytes=4-', reply as any, validators.etag);

    expect(reply.status).toHaveBeenCalledWith(206);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes 4-9/10');
    expect(reply.header).toHaveBeenCalledWith('Content-Length', 6);
  });

  it('sends the whole file when If-Range names an older copy', async () => {
    const reply = makeReply();

    await controller.downloadFile(41, 'Bearer ticket', 'bytes=4-', reply as any, '"an-older-file"');

    expect(reply.status).not.toHaveBeenCalled();
    expect(reply.header).toHaveBeenCalledWith('Content-Length', size);
    expect(reply.header).not.toHaveBeenCalledWith('Content-Range', expect.anything());
  });

  it('still serves a plain Range request from a client that sends no If-Range', async () => {
    const reply = makeReply();

    await controller.downloadFile(41, 'Bearer ticket', 'bytes=0-3', reply as any);

    expect(reply.status).toHaveBeenCalledWith(206);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes 0-3/10');
  });

  it('refuses a range past the end of the file', async () => {
    const reply = makeReply();

    await controller.downloadFile(41, 'Bearer ticket', 'bytes=10-', reply as any);

    expect(reply.status).toHaveBeenCalledWith(416);
    expect(reply.header).toHaveBeenCalledWith('Content-Range', 'bytes */10');
  });
});
