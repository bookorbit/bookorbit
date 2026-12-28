import { audiobookLayout } from '../../common/utils/audiobook-chapters.utils';
import { alignedAudioIndex, alignedAudioOffsetsMs, trackIndexOfAligned } from './aligned-audio';

const file = (id: number, name: string, durationSeconds: number | null = 100, sortOrder = 0) => ({
  id,
  absolutePath: `/books/${name}`,
  format: name.split('.').pop()!,
  durationSeconds,
  sortOrder,
});
const alignment = (...ids: number[]) => ({
  audio: ids.map((audioFileId, position) => ({ position, audioFileId, fileHash: 'hash', durationSeconds: 100 })),
});

describe('aligned audio', () => {
  const discs = audiobookLayout([file(1, 'disc 1.mp3', 100, 0), file(2, 'disc 2.mp3', 200.4, 1), file(3, 'disc 3.mp3', 50, 2)]);
  const encodings = audiobookLayout([file(1, 'book.mp3'), file(2, 'book.m4b')]);

  it('finds each file by itself in a book of several', () => {
    expect(alignedAudioIndex(alignment(1, 3), discs, 3)).toBe(1);
    expect(alignedAudioIndex(alignment(1, 3), discs, 2)).toBe(-1);
    expect(trackIndexOfAligned(alignment(1, 3), discs, 1)).toBe(2);
    expect(alignedAudioOffsetsMs(alignment(1, 3), discs)).toEqual([0, 300_400]);
  });

  it('treats two encodings of one recording as one', () => {
    const other = encodings.preferred!.id === 1 ? 2 : 1;
    expect(alignedAudioIndex(alignment(other), encodings, encodings.preferred!.id)).toBe(0);
    expect(trackIndexOfAligned(alignment(other), encodings, 0)).toBe(0);
    expect(alignedAudioOffsetsMs(alignment(other), encodings)).toEqual([0]);
  });

  it('has no place for a file the book no longer plays', () => {
    expect(alignedAudioOffsetsMs(alignment(1, 9), discs)).toEqual([0, null]);
  });
});
