import { describe, expect, it } from 'vitest';
import { resumeChapterFileId } from '@bookorbit/types';

const at = (minute: number) => `2026-11-30T10:${String(minute).padStart(2, '0')}:00.000Z`;

describe('resumeChapterFileId', () => {
  it('starts an unread volume at its first chapter', () => {
    expect(
      resumeChapterFileId([
        { fileId: 1, percentage: 0, lastReadAt: null },
        { fileId: 2, percentage: 0, lastReadAt: null },
      ]),
    ).toBe(1);
  });

  it('returns to the chapter read last while it is unfinished', () => {
    expect(
      resumeChapterFileId([
        { fileId: 1, percentage: 100, lastReadAt: at(1) },
        { fileId: 2, percentage: 30, lastReadAt: at(5) },
        { fileId: 3, percentage: 10, lastReadAt: at(3) },
      ]),
    ).toBe(2);
  });

  it('moves on to the next chapter once the last one read is finished', () => {
    expect(
      resumeChapterFileId([
        { fileId: 1, percentage: 100, lastReadAt: at(1) },
        { fileId: 2, percentage: 100, lastReadAt: at(5) },
        { fileId: 3, percentage: 0, lastReadAt: null },
      ]),
    ).toBe(3);
  });

  it('goes back to an earlier unfinished chapter when everything after is read', () => {
    expect(
      resumeChapterFileId([
        { fileId: 1, percentage: 50, lastReadAt: at(1) },
        { fileId: 2, percentage: 100, lastReadAt: at(5) },
      ]),
    ).toBe(1);
  });

  it('starts over at the first chapter of a finished volume', () => {
    expect(
      resumeChapterFileId([
        { fileId: 1, percentage: 100, lastReadAt: at(1) },
        { fileId: 2, percentage: 100, lastReadAt: at(5) },
      ]),
    ).toBe(1);
  });

  it('moves past a chapter once any copy of it is finished, keeping to the group being read', () => {
    expect(
      resumeChapterFileId([
        { fileId: 1, percentage: 100, lastReadAt: at(1), slot: '1', group: 'B' },
        { fileId: 2, percentage: 0, lastReadAt: null, slot: '1', group: 'A' },
        { fileId: 3, percentage: 0, lastReadAt: null, slot: '2', group: 'A' },
        { fileId: 4, percentage: 0, lastReadAt: null, slot: '2', group: 'B' },
      ]),
    ).toBe(4);
  });

  it('moves on from a second copy opened after the chapter was finished in another', () => {
    expect(
      resumeChapterFileId([
        { fileId: 1, percentage: 100, lastReadAt: at(1), slot: '1', group: 'A' },
        { fileId: 2, percentage: 20, lastReadAt: at(5), slot: '1', group: 'B' },
        { fileId: 3, percentage: 0, lastReadAt: null, slot: '2' },
      ]),
    ).toBe(3);
  });

  it('stays with the group read last even where its chapter was held once', () => {
    expect(
      resumeChapterFileId([
        { fileId: 1, percentage: 100, lastReadAt: at(1), slot: '1', group: 'a' },
        { fileId: 2, percentage: 0, lastReadAt: null, slot: '2', group: 'b' },
        { fileId: 3, percentage: 0, lastReadAt: null, slot: '2', group: 'a' },
      ]),
    ).toBe(3);
  });

  it('has nothing to resume without chapters', () => {
    expect(resumeChapterFileId([])).toBeNull();
  });
});
