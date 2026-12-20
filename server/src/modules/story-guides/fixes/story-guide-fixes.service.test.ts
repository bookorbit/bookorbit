import type { RequestUser } from '../../../common/types/request-user';
import type { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import type { BookService } from '../../book/book.service';
import type { StoryGuideFixCopies } from '../copies/story-guide-fix-copies.service';
import type { PutStoryGuideFixDto } from '../dto/story-guide-fix.dto';
import type { StoryTextService } from '../story-text.service';
import { StoryGuideFixesService } from './story-guide-fixes.service';
import type { StoryGuideFixesRepository } from './story-guide-fixes.repository';

const key = {
  id: 7,
  isSuperuser: true,
  permissions: [],
  credential: { kind: 'api_key', keyId: 5, keyName: 'k', audience: 'api', access: 'write', libraryIds: null, ownerIsSuperuser: true },
} as unknown as RequestUser;

describe('StoryGuideFixesService with an API key', () => {
  it('refuses to list, write or delete fixes before touching a file or a row', async () => {
    const repository = { listSince: vi.fn(), write: vi.fn(), removeForText: vi.fn(), textsWithLiveFixes: vi.fn() };
    const texts = { file: vi.fn(), cached: vi.fn() };
    const books = { verifyBookAccess: vi.fn() };
    const service = new StoryGuideFixesService(
      repository as unknown as StoryGuideFixesRepository,
      texts as unknown as StoryTextService,
      books as unknown as BookService,
      {} as AiJobsService,
      {} as StoryGuideFixCopies,
    );
    const dto = {
      kind: 'hide',
      target: { key: 'tom', names: [] },
      data: {},
      updatedAt: '2026-11-10T10:00:00.000Z',
    } as unknown as PutStoryGuideFixDto;
    const calls = [
      () => service.list(1, key, {}),
      () => service.put(1, '4f9c7a52-3d1e-4b6a-9a51-0c2f6e8d7b13', key, dto),
      () => service.removeForText('a'.repeat(64), key),
      () => service.removeAll(key),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject({ response: { errorCode: 'API_KEY_ROUTE_FORBIDDEN' } });
    expect(texts.file).not.toHaveBeenCalled();
    expect(books.verifyBookAccess).not.toHaveBeenCalled();
    expect(repository.listSince).not.toHaveBeenCalled();
    expect(repository.write).not.toHaveBeenCalled();
    expect(repository.removeForText).not.toHaveBeenCalled();
    expect(repository.textsWithLiveFixes).not.toHaveBeenCalled();
  });
});
