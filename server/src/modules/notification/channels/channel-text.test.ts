import { cutText, cutToBytes } from './channel-text';

describe('cutToBytes', () => {
  it('leaves a text that fits alone', () => {
    expect(cutToBytes('Dune', 4)).toBe('Dune');
  });

  it('counts bytes, not letters, and marks the cut', () => {
    const cut = cutToBytes('図書館戦争', 10);
    expect(cut).toBe('図書…');
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(10);
  });

  it('never cuts through a character made of several', () => {
    expect(cutToBytes('a👨‍👩‍👧b', 12)).toBe('a…');
  });
});

describe('cutText', () => {
  it('counts as it is told, and leaves room for the mark', () => {
    expect(cutText('Dune Messiah', 6)).toBe('Dune…');
    expect(cutText('_____', 5, (text) => text.length * 2)).toBe('_…');
  });

  it('is empty where not even the mark fits', () => {
    expect(cutText('Dune', 0)).toBe('');
  });
});
