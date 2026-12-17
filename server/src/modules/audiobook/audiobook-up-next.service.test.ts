import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { AUDIOBOOK_UP_NEXT_MAX, EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { BookService } from '../book/book.service';
import { AudiobookUpNextRepository, type UpNextRow, type UpNextTrackRow } from './audiobook-up-next.repository';
import { AUDIOBOOK_NO_AUDIO_ERROR_CODE, AUDIOBOOK_UP_NEXT_FULL_ERROR_CODE, AudiobookUpNextService } from './audiobook-up-next.service';

const SCOPE = sql`visible`;
const ADDED_AT = new Date('2026-03-01T00:00:00.000Z');

function makeUser(): RequestUser {
  return {
    id: 7,
    username: 'listener',
    name: 'Listener',
    email: null,
    active: true,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    isSuperuser: false,
    permissions: [],
    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

function track(absolutePath: string, durationSeconds: number | null, sortOrder: number | null = null): UpNextTrackRow {
  return { absolutePath, format: absolutePath.slice(absolutePath.lastIndexOf('.') + 1), durationSeconds, sortOrder };
}

function row(bookId: number, overrides: Partial<UpNextRow> = {}): UpNextRow {
  return {
    bookId,
    addedAt: ADDED_AT,
    title: `Book ${bookId}`,
    folderPath: `/library/Book ${bookId}`,
    author: 'An Author',
    coverSource: 'embedded',
    coverUpdatedAt: null,
    bookUpdatedAt: new Date('2026-02-01T00:00:00.000Z'),
    bookAddedAt: new Date('2026-01-01T00:00:00.000Z'),
    storedDurationSeconds: null,
    audio: { count: 1, measuredSeconds: 60, everyTrackMeasured: true, files: [track(`/library/Book ${bookId}/book.m4b`, 60)] },
    ...overrides,
  };
}

async function makeFixture(options: { queued?: number[]; queueable?: number[] } = {}) {
  const state = { stored: [...(options.queued ?? [])] };
  const queueable = new Set(options.queueable ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const repo = {
    findItems: vi.fn().mockImplementation(() => Promise.resolve(state.stored.map((bookId) => row(bookId)))),
    findQueueableBookIds: vi.fn().mockImplementation((ids: number[]) => Promise.resolve(new Set(ids.filter((bookId) => queueable.has(bookId))))),
    rewrite: vi.fn().mockImplementation((_userId: number, _scope: unknown, change: (current: number[]) => number[]) => {
      state.stored = change([...state.stored]);
      return Promise.resolve();
    }),
  };
  const bookService = {
    accessibleBooksWhere: vi.fn().mockResolvedValue(SCOPE),
    verifyBookAccess: vi.fn().mockResolvedValue(undefined),
  };
  const coverStore = {
    versionsFor: vi.fn().mockImplementation((ids: number[]) => Promise.resolve(new Map(ids.map((bookId) => [bookId, `audio:v${bookId}`])))),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      AudiobookUpNextService,
      { provide: AudiobookUpNextRepository, useValue: repo },
      { provide: BookService, useValue: bookService },
      { provide: BookCoverStore, useValue: coverStore },
    ],
  }).compile();
  return { service: moduleRef.get(AudiobookUpNextService), repo, bookService, coverStore, state };
}

describe('AudiobookUpNextService', () => {
  describe('reading the queue', () => {
    it('lists the visible queue in play order with what each row shows', async () => {
      const { service, repo, coverStore } = await makeFixture({ queued: [3, 1] });

      const queue = await service.getQueue(makeUser());

      expect(repo.findItems).toHaveBeenCalledWith(7, SCOPE);
      expect(queue.items).toEqual([
        {
          bookId: 3,
          title: 'Book 3',
          author: 'An Author',
          hasCover: true,
          coverVersion: 'audio:v3',
          durationMs: 60_000,
          addedAt: ADDED_AT.toISOString(),
        },
        expect.objectContaining({ bookId: 1, coverVersion: 'audio:v1' }),
      ]);
      expect(coverStore.versionsFor).toHaveBeenCalledWith([3, 1], expect.any(Map));
    });

    it('stamps a cover not yet in a slot as the book page does: metadata time, then book update, then added', async () => {
      const { service, repo, coverStore } = await makeFixture();
      const coverUpdatedAt = new Date('2026-04-01T00:00:00.000Z');
      const bookAddedAt = new Date('2026-01-05T00:00:00.000Z');
      repo.findItems.mockResolvedValue([row(1, { coverUpdatedAt }), row(2), row(3, { bookUpdatedAt: null, bookAddedAt })]);

      await service.getQueue(makeUser());

      const legacy = coverStore.versionsFor.mock.calls[0]![1] as Map<number, string>;
      expect([...legacy]).toEqual([
        [1, coverUpdatedAt.toISOString()],
        [2, '2026-02-01T00:00:00.000Z'],
        [3, bookAddedAt.toISOString()],
      ]);
    });

    it('falls back to the folder name, an empty author and no cover the way the manifest does', async () => {
      const { service, repo, coverStore } = await makeFixture();
      repo.findItems.mockResolvedValue([row(4, { title: null, author: '', coverSource: null })]);
      coverStore.versionsFor.mockResolvedValue(new Map());

      const [item] = (await service.getQueue(makeUser())).items;

      expect(item).toMatchObject({ title: 'Book 4', author: '', hasCover: false, coverVersion: null });
    });

    it('works out the length as the manifest total does', async () => {
      const { service, repo } = await makeFixture();
      repo.findItems.mockResolvedValue([
        // Every track measured: their sum, whatever the book's stored length says.
        row(1, {
          storedDurationSeconds: 999,
          audio: { count: 2, measuredSeconds: 30, everyTrackMeasured: true, files: [track('/b/1/a.mp3', 10, 0), track('/b/1/b.mp3', 20, 1)] },
        }),
        // Two encodings of one recording: the manifest plays one of them.
        row(2, {
          audio: { count: 2, measuredSeconds: 120, everyTrackMeasured: true, files: [track('/b/2/Book.m4b', 60), track('/b/2/Book.mp3', 60)] },
        }),
        // A track not measured: the book's stored length stands in.
        row(3, {
          storedDurationSeconds: 45,
          audio: { count: 2, measuredSeconds: 10, everyTrackMeasured: false, files: [track('/b/3/a.mp3', 10, 0), track('/b/3/b.mp3', null, 1)] },
        }),
        // Neither: what the measured tracks add up to.
        row(4, {
          audio: { count: 2, measuredSeconds: 10, everyTrackMeasured: false, files: [track('/b/4/a.mp3', 10, 0), track('/b/4/b.mp3', null, 1)] },
        }),
        // Nothing known about its length.
        row(5, { audio: { count: 1, measuredSeconds: 0, everyTrackMeasured: false, files: [track('/b/5/a.mp3', null)] } }),
        // Too many tracks to be encodings of one recording: summed in the query.
        row(6, { audio: { count: 40, measuredSeconds: 36_000, everyTrackMeasured: true, files: null } }),
      ]);

      const durations = (await service.getQueue(makeUser())).items.map((item) => [item.bookId, item.durationMs]);

      expect(durations).toEqual([
        [1, 30_000],
        [2, 60_000],
        [3, 45_000],
        [4, 10_000],
        [5, null],
        [6, 36_000_000],
      ]);
    });

    it('answers an empty queue without asking for cover versions', async () => {
      const { service, coverStore } = await makeFixture();

      expect(await service.getQueue(makeUser())).toEqual({ items: [] });
      expect(coverStore.versionsFor).not.toHaveBeenCalled();
    });
  });

  describe('replacing the queue', () => {
    it('keeps the order given, collapses repeats to their first place and drops books it cannot queue', async () => {
      const { service, repo, state } = await makeFixture({ queued: [9], queueable: [1, 2, 3] });

      const queue = await service.replace(makeUser(), [3, 1, 404, 3, 2, 1]);

      expect(repo.findQueueableBookIds).toHaveBeenCalledWith([3, 1, 404, 2], SCOPE);
      expect(repo.rewrite).toHaveBeenCalledWith(7, SCOPE, expect.any(Function));
      expect(state.stored).toEqual([3, 1, 2]);
      expect(queue.items.map((item) => item.bookId)).toEqual([3, 1, 2]);
    });

    it('clears the queue for an empty list', async () => {
      const { service, state } = await makeFixture({ queued: [1, 2] });

      expect(await service.replace(makeUser(), [])).toEqual({ items: [] });
      expect(state.stored).toEqual([]);
    });
  });

  describe('adding a book', () => {
    it('appends by default and puts a book first when asked for next', async () => {
      const { service, state } = await makeFixture({ queued: [1, 2] });

      await service.add(makeUser(), 3);
      expect(state.stored).toEqual([1, 2, 3]);

      const queue = await service.add(makeUser(), 4, 'next');
      expect(state.stored).toEqual([4, 1, 2, 3]);
      expect(queue.items.map((item) => item.bookId)).toEqual([4, 1, 2, 3]);
    });

    it('moves a book that is already queued instead of listing it twice', async () => {
      const { service, state } = await makeFixture({ queued: [1, 2, 3] });

      await service.add(makeUser(), 3, 'next');
      expect(state.stored).toEqual([3, 1, 2]);

      await service.add(makeUser(), 3, 'last');
      expect(state.stored).toEqual([1, 2, 3]);
    });

    it('refuses a new book once the queue is full but still moves one already in it', async () => {
      const full = Array.from({ length: AUDIOBOOK_UP_NEXT_MAX }, (_, index) => index + 1);
      const { service, state } = await makeFixture({ queued: full, queueable: [...full, 999] });

      const refusal = service.add(makeUser(), 999);
      await expect(refusal).rejects.toThrow(BadRequestException);
      await expect(refusal).rejects.toMatchObject({ response: expect.objectContaining({ errorCode: AUDIOBOOK_UP_NEXT_FULL_ERROR_CODE }) });
      expect(state.stored).toEqual(full);

      await service.add(makeUser(), 200, 'next');
      expect(state.stored[0]).toBe(200);
      expect(state.stored).toHaveLength(AUDIOBOOK_UP_NEXT_MAX);
    });

    it('answers 404 for a book the reader cannot open, before touching the queue', async () => {
      const { service, repo, bookService } = await makeFixture();
      bookService.verifyBookAccess.mockRejectedValue(new NotFoundException('Book 5 not found'));

      await expect(service.add(makeUser(), 5)).rejects.toThrow(NotFoundException);
      expect(bookService.verifyBookAccess).toHaveBeenCalledWith(5, expect.objectContaining({ id: 7 }));
      expect(repo.rewrite).not.toHaveBeenCalled();
    });

    it('answers 400 for a book with no audio files', async () => {
      const { service, repo } = await makeFixture({ queueable: [1] });

      const refusal = service.add(makeUser(), 2);
      await expect(refusal).rejects.toThrow(BadRequestException);
      await expect(refusal).rejects.toMatchObject({ response: expect.objectContaining({ errorCode: AUDIOBOOK_NO_AUDIO_ERROR_CODE }) });
      expect(repo.findQueueableBookIds).toHaveBeenCalledWith([2]);
      expect(repo.rewrite).not.toHaveBeenCalled();
    });
  });

  describe('removing a book', () => {
    it('takes the book out and keeps the rest in order', async () => {
      const { service, state } = await makeFixture({ queued: [1, 2, 3] });

      const queue = await service.remove(makeUser(), 2);

      expect(state.stored).toEqual([1, 3]);
      expect(queue.items.map((item) => item.bookId)).toEqual([1, 3]);
    });

    it('returns the queue unchanged for a book that is not queued', async () => {
      const { service, state } = await makeFixture({ queued: [1, 2] });

      const queue = await service.remove(makeUser(), 42);

      expect(state.stored).toEqual([1, 2]);
      expect(queue.items.map((item) => item.bookId)).toEqual([1, 2]);
    });
  });
});
