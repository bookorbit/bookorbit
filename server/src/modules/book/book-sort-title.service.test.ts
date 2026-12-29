import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { BookSortTitleService } from './book-sort-title.service';

const actor: RequestUser = {
  id: 5,
  username: 'editor',
  name: 'Editor',
  email: null,
  active: true,
  isSuperuser: false,
  isDefaultPassword: false,
  tokenVersion: 1,
  settings: {},
  avatarUrl: null,
  provisioningMethod: 'local',
  permissions: [Permission.LibraryEditMetadata],
  contentFilters: EMPTY_CONTENT_FILTER_RULES,
};

function arrange() {
  const books = { bulkItemAccess: vi.fn() };
  const repository = { resetManual: vi.fn() };
  const service = new BookSortTitleService(books as never, repository as never);
  return { service, books, repository };
}

describe('BookSortTitleService', () => {
  it('resets a manual Sort Title after confirming editor access to the book', async () => {
    const { service, books, repository } = arrange();
    books.bulkItemAccess.mockResolvedValue('ok');
    repository.resetManual.mockResolvedValue(1);

    await expect(service.resetSortTitleBulkItem(7, actor)).resolves.toEqual({ status: 'reset' });

    expect(books.bulkItemAccess).toHaveBeenCalledWith(7, actor);
    expect(repository.resetManual).toHaveBeenCalledWith([7]);
  });

  it('leaves an automatic or imported Sort Title unchanged', async () => {
    const { service, books, repository } = arrange();
    books.bulkItemAccess.mockResolvedValue('ok');
    repository.resetManual.mockResolvedValue(0);

    await expect(service.resetSortTitleBulkItem(7, actor)).resolves.toEqual({ status: 'unchanged' });
  });

  it.each(['no-access', 'not-found'] as const)('writes nothing for a book that is %s', async (code) => {
    const { service, books, repository } = arrange();
    books.bulkItemAccess.mockResolvedValue(code);

    await expect(service.resetSortTitleBulkItem(7, actor)).resolves.toEqual({ status: 'skipped', code });

    expect(repository.resetManual).not.toHaveBeenCalled();
  });

  it('lets an unexpected access failure fail the item instead of hiding it', async () => {
    const { service, books, repository } = arrange();
    books.bulkItemAccess.mockRejectedValue(new Error('database down'));

    await expect(service.resetSortTitleBulkItem(7, actor)).rejects.toThrow('database down');

    expect(repository.resetManual).not.toHaveBeenCalled();
  });
});
