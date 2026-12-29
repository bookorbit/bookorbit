import { describe, expect, it, vi } from 'vitest';
import type { RequestUser } from '../../common/types/request-user';
import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import { ReadingAttemptController } from './reading-attempt.controller';

const user = { id: 7 } as RequestUser;

function makeController() {
  const attempts = {
    list: vi.fn().mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 }),
    createHistorical: vi.fn().mockResolvedValue({ id: 1 }),
    update: vi.fn().mockResolvedValue({ id: 1 }),
    delete: vi.fn().mockResolvedValue(undefined),
    mergeWithPrevious: vi.fn().mockResolvedValue(null),
  };
  const books = {
    verifyBookAccess: vi.fn().mockResolvedValue(undefined),
    clearBookProgressForReread: vi.fn().mockResolvedValue(undefined),
    setReadStatus: vi.fn().mockResolvedValue({ status: 'rereading' }),
    bulkSetRating: vi.fn().mockResolvedValue(undefined),
  };
  return { controller: new ReadingAttemptController(attempts as never, books as never), attempts, books };
}

describe('ReadingAttemptController', () => {
  it('verifies access before listing user-scoped attempts', async () => {
    const { controller, attempts, books } = makeController();
    await controller.list(10, { page: 2, pageSize: 25 }, user);
    expect(books.verifyBookAccess).toHaveBeenCalledWith(10, user);
    expect(attempts.list).toHaveBeenCalledWith(7, 10, 2, 25);
  });

  it('resets progress before starting a reread by default', async () => {
    const { controller, books } = makeController();
    await controller.startReread(10, {}, user);
    expect(books.clearBookProgressForReread).toHaveBeenCalledWith(7, 10, user);
    expect(books.setReadStatus).toHaveBeenCalledWith(10, { status: 'rereading' }, user);
    expect(books.clearBookProgressForReread.mock.invocationCallOrder[0]).toBeLessThan(books.setReadStatus.mock.invocationCallOrder[0]!);
  });

  it('does not reset progress when explicitly disabled', async () => {
    const { controller, books } = makeController();
    await controller.startReread(10, { resetProgress: false }, user);
    expect(books.clearBookProgressForReread).not.toHaveBeenCalled();
  });

  it('passes user and book ownership to deletion', async () => {
    const { controller, attempts } = makeController();
    await controller.delete(10, 4, user);
    expect(attempts.delete).toHaveBeenCalledWith(7, 10, 4);
  });

  it('merges only after checking access, and leaves the book rating alone when nothing was taken over', async () => {
    const { controller, attempts, books } = makeController();
    await controller.merge(10, 4, { previousAttemptId: 3 }, user);
    expect(attempts.mergeWithPrevious).toHaveBeenCalledWith(7, 10, 4, 3);
    expect(books.verifyBookAccess.mock.invocationCallOrder[0]).toBeLessThan(attempts.mergeWithPrevious.mock.invocationCallOrder[0]!);
    expect(books.bulkSetRating).not.toHaveBeenCalled();
  });

  it('rates the book with the stars its latest read took over', async () => {
    const { controller, attempts, books } = makeController();
    const cawpile = { variant: 'fiction', scores: {} };
    attempts.mergeWithPrevious.mockResolvedValueOnce({ rating: 4.5, cawpile });
    await controller.merge(10, 4, { previousAttemptId: 3 }, user);
    expect(books.bulkSetRating).toHaveBeenCalledWith([10], 4.5, user, cawpile);
  });

  // Every route here is scoped by user.id, so none takes a permission. Gating only start-reread and
  // delete left the controller contradicting itself: an attempt could be created and edited without
  // library_edit_metadata, but neither started nor removed.
  it('requires no permission on any route, since all of them touch only the caller data', () => {
    const routes = [
      ReadingAttemptController.prototype.list,
      ReadingAttemptController.prototype.create,
      ReadingAttemptController.prototype.startReread,
      ReadingAttemptController.prototype.update,
      ReadingAttemptController.prototype.merge,
      ReadingAttemptController.prototype.delete,
    ];

    for (const route of routes) {
      expect(Reflect.getMetadata(PERMISSION_KEY, route)).toBeUndefined();
    }
  });
});
