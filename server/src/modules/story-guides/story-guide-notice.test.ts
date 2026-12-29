import { NotificationType } from '@bookorbit/types';

import type { AiJobInfo } from '../ai-jobs/ai-feature';
import { StoryGuideFeature } from './story-guide.feature';

function makeFeature(title: string | null) {
  const repository = { titles: vi.fn().mockResolvedValue(new Map([[12, title]])) };
  return new StoryGuideFeature({} as never, repository as never, {} as never, {} as never, {} as never, { steps: [], checks: [] } as never);
}

const job = { subjectRef: { bookId: 12, fileId: 34 }, kind: 'build' } as unknown as AiJobInfo;

describe('StoryGuideFeature.notice', () => {
  it.each([
    ['completed', NotificationType.StoryGuideReady],
    ['failed', NotificationType.StoryGuideFailed],
  ] as const)('names the book and its cover for channels when a guide has %s', async (outcome, type) => {
    await expect(makeFeature('Dune').notice(job, outcome, null)).resolves.toMatchObject({
      type,
      facts: { book: { id: 12, title: 'Dune' }, cover: { bookId: 12 } },
    });
  });

  it('leaves the words for a missing title to the channel, which knows its language', async () => {
    await expect(makeFeature(null).notice(job, 'completed', null)).resolves.toMatchObject({
      title: 'Story guide ready: Untitled book',
      facts: { book: { id: 12, title: null } },
    });
  });
});
