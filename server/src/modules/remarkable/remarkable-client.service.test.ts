import { describe, expect, it, vi } from 'vitest';
import { RemarkableClientService, normalizeRemarkableFolderPath } from './remarkable-client.service';

class TestableRemarkableClientService extends RemarkableClientService {
  constructor(private readonly mockModule: unknown) {
    super();
  }

  protected override loadRmapi() {
    return Promise.resolve(this.mockModule as Awaited<ReturnType<RemarkableClientService['loadRmapi']>>);
  }
}

describe('normalizeRemarkableFolderPath', () => {
  it('normalizes slashes and whitespace', () => {
    expect(normalizeRemarkableFolderPath(' / Books / Sci-Fi / ')).toBe('Books/Sci-Fi');
    expect(normalizeRemarkableFolderPath('')).toBe('');
    expect(normalizeRemarkableFolderPath(null)).toBe('');
  });
});

describe('RemarkableClientService', () => {
  it('uses uploadEpub for root uploads', async () => {
    const api = {
      listItems: vi.fn(),
      putFolder: vi.fn(),
      putEpub: vi.fn(),
      putPdf: vi.fn(),
      uploadEpub: vi.fn().mockResolvedValue({ id: 'doc-1' }),
      uploadPdf: vi.fn(),
    };
    const service = new TestableRemarkableClientService({
      register: vi.fn(),
      remarkable: vi.fn().mockResolvedValue(api),
    });

    const result = await service.uploadBook({
      userId: 1,
      deviceToken: 'tok',
      visibleName: 'Dune',
      format: 'epub',
      buffer: Buffer.from('epub'),
      targetFolder: '',
    });

    expect(api.uploadEpub).toHaveBeenCalledWith('Dune', expect.any(Buffer));
    expect(api.putEpub).not.toHaveBeenCalled();
    expect(result).toEqual({ remoteId: 'doc-1', targetFolder: '' });
  });

  it('creates missing nested folders and uploads with putPdf when folder is set', async () => {
    class GenerationError extends Error {
      override name = 'GenerationError';
    }
    const api = {
      listItems: vi.fn().mockResolvedValue([]),
      putFolder: vi.fn().mockResolvedValueOnce({ id: 'folder-1' }).mockResolvedValueOnce({ id: 'folder-2' }),
      putEpub: vi.fn(),
      putPdf: vi.fn().mockRejectedValueOnce(new GenerationError('conflict')).mockResolvedValueOnce({ id: 'doc-2' }),
      uploadEpub: vi.fn(),
      uploadPdf: vi.fn(),
    };
    const service = new TestableRemarkableClientService({
      register: vi.fn(),
      remarkable: vi.fn().mockResolvedValue(api),
      GenerationError,
    });

    const result = await service.uploadBook({
      userId: 1,
      deviceToken: 'tok',
      visibleName: 'Foundation',
      format: 'pdf',
      buffer: Buffer.from('pdf'),
      targetFolder: '/Books/Sci-Fi/',
    });

    expect(api.putFolder).toHaveBeenNthCalledWith(1, 'Books', { parent: '' }, true);
    expect(api.putFolder).toHaveBeenNthCalledWith(2, 'Sci-Fi', { parent: 'folder-1' }, true);
    expect(api.putPdf).toHaveBeenCalledTimes(2);
    expect(api.putPdf).toHaveBeenLastCalledWith('Foundation', expect.any(Buffer), { parent: 'folder-2' });
    expect(result).toEqual({ remoteId: 'doc-2', targetFolder: 'Books/Sci-Fi' });
  });
});
