import type { StoryGuideCounts } from '@bookorbit/types';

import type { GuideBody } from './print/guide-body';

type ModelNames = Partial<Record<'fast' | 'careful', string>>;

/** The models that built a guide, the careful one first, each once. */
export function modelNamesOf(models: ModelNames): string[] {
  return [...new Set([models.careful, models.fast].filter((name): name is string => !!name))];
}

/** How much of each kind a guide holds, from the guide as built: shared fixes are not applied. */
export function guideCounts(body: GuideBody<unknown>): StoryGuideCounts {
  const ofKind = (...kinds: string[]) => body.entities.filter((entity) => kinds.includes(entity.kind)).length;
  const people = ofKind('character');
  const places = ofKind('place');
  return {
    people,
    places,
    terms: body.entities.length - people - places - ofKind('group'),
    ties: body.ties.length,
    summaries: body.summaries?.length ?? 0,
  };
}

/** Guides remembered at once. A count is a handful of numbers, so this only bounds a server with very many guides. */
export const STORY_GUIDE_COUNTS_REMEMBERED = 1000;

/**
 * Counts of what a guide holds, remembered by the hash of the artifact they were counted from. A guide
 * that is rebuilt, imported or replaced has a new hash, so a count never outlives the guide it is of,
 * and nothing is stored: the first ask after a restart counts again, once. Asks that arrive while a
 * count is on its way share it. A guide that could not be counted is not remembered.
 */
export class StoryGuideCountsMemo {
  private readonly counted = new Map<string, Promise<StoryGuideCounts | null>>();

  constructor(
    private readonly count: (key: string) => Promise<StoryGuideCounts | null>,
    private readonly limit = STORY_GUIDE_COUNTS_REMEMBERED,
  ) {}

  async get(sha256: string, key: string): Promise<StoryGuideCounts | null> {
    const known = this.counted.get(sha256);
    if (known) {
      // Reinserted, so the one asked for least recently is the one to go.
      this.counted.delete(sha256);
      this.counted.set(sha256, known);
      return await known;
    }
    const pending = this.count(key).catch((): null => null);
    this.counted.set(sha256, pending);
    while (this.counted.size > this.limit) this.counted.delete(this.counted.keys().next().value!);
    const counts = await pending;
    if (counts === null && this.counted.get(sha256) === pending) this.counted.delete(sha256);
    return counts;
  }
}
