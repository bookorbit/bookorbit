import type { MockedFunction } from 'vitest';

const { runCommand } = vi.hoisted(() => ({ runCommand: vi.fn() }));

vi.mock('fs/promises', () => ({
  mkdtemp: vi.fn(),
  readFile: vi.fn(),
  rm: vi.fn(),
}));

vi.mock('child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: runCommand }),
}));

import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { extractPdfCover } from './pdf-cover';

const mockMkdtemp = mkdtemp as MockedFunction<typeof mkdtemp>;
const mockReadFile = readFile as MockedFunction<typeof readFile>;
const mockRm = rm as MockedFunction<typeof rm>;
const renderDir = join(tmpdir(), 'pdf-cover-test');
const inputPath = join(tmpdir(), 'test-issue.pdf');

describe('extractPdfCover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMkdtemp.mockResolvedValue(renderDir);
    runCommand.mockReset().mockResolvedValue({ stdout: '', stderr: '' });
  });

  it.each([
    ['normal portrait', '612 x 792', '1650'],
    ['normal landscape', '792 x 612', '1650'],
    ['oversized portrait', '2976.38 x 3897.64', '2400'],
    ['oversized landscape', '3897.64 x 2976.38', '2400'],
  ])('renders the first-page crop box of a %s PDF within the pixel budget', async (_case, points, edge) => {
    const coverBytes = Buffer.from('cover-bytes');
    runCommand.mockResolvedValueOnce({ stdout: `Page    1 size:  ${points} pts\n`, stderr: '' });
    mockReadFile.mockResolvedValue(coverBytes);

    await expect(extractPdfCover(inputPath)).resolves.toEqual(coverBytes);
    expect(runCommand).toHaveBeenNthCalledWith(1, 'pdfinfo', ['-f', '1', '-l', '1', inputPath], expect.objectContaining({ timeout: 5000 }));
    expect(runCommand).toHaveBeenNthCalledWith(2, 'pdftoppm', [
      '-jpeg',
      '-singlefile',
      '-cropbox',
      '-scale-to',
      edge,
      '-f',
      '1',
      '-l',
      '1',
      inputPath,
      join(renderDir, 'cover'),
    ]);
    expect(mockReadFile).toHaveBeenCalledWith(join(renderDir, 'cover.jpg'));
    expect(mockRm).toHaveBeenCalledWith(renderDir, { recursive: true, force: true });
  });

  it('renders with the cap if page dimensions cannot be read', async () => {
    runCommand.mockRejectedValueOnce(new Error('pdfinfo missing'));
    mockReadFile.mockResolvedValueOnce(Buffer.from('cover-bytes'));

    await extractPdfCover(inputPath);

    expect(runCommand).toHaveBeenNthCalledWith(2, 'pdftoppm', expect.arrayContaining(['-scale-to', '2400']));
  });

  it('cleans up temp directory even when pdftoppm fails', async () => {
    runCommand.mockResolvedValueOnce({ stdout: '', stderr: '' }).mockRejectedValueOnce(new Error('pdftoppm missing'));

    await expect(extractPdfCover(inputPath)).rejects.toThrow('pdftoppm missing');
    expect(mockRm).toHaveBeenCalledWith(renderDir, { recursive: true, force: true });
  });
});
