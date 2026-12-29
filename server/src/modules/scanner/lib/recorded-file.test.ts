import { isRecordedFile } from './recorded-file';

const mtime = new Date('2024-01-01');
const later = new Date('2025-06-01');
const recorded = { sizeBytes: 100, mtime, fileHash: 'content' };
const found = { absolutePath: '/library/book.epub', sizeBytes: 100, mtime };

describe('isRecordedFile', () => {
  it('accepts an unchanged size and time without reading the file', async () => {
    const hashFile = vi.fn();

    await expect(isRecordedFile(recorded, found, hashFile)).resolves.toBe(true);
    expect(hashFile).not.toHaveBeenCalled();
  });

  it('rejects another size without reading the file', async () => {
    const hashFile = vi.fn();

    await expect(isRecordedFile(recorded, { ...found, sizeBytes: 101 }, hashFile)).resolves.toBe(false);
    expect(hashFile).not.toHaveBeenCalled();
  });

  it.each([
    ['content', true],
    ['other', false],
  ])('lets the content decide when only the time differs: %s', async (hash, expected) => {
    await expect(isRecordedFile(recorded, { ...found, mtime: later }, vi.fn().mockResolvedValue(hash))).resolves.toBe(expected);
  });

  it('rejects a file it cannot read, and passes other failures on', async () => {
    const failing = (code: string) => vi.fn().mockRejectedValue(Object.assign(new Error(code), { code }));

    await expect(isRecordedFile(recorded, { ...found, mtime: later }, failing('ENOENT'))).resolves.toBe(false);
    await expect(isRecordedFile(recorded, { ...found, mtime: later }, failing('EIO'))).rejects.toThrow('EIO');
  });
});
