import { Injectable } from '@nestjs/common';
import { STORY_GUIDE_FEATURE, STORY_GUIDE_FIXES_PER_TEXT_MAX, type StoryGuidePayloadV1 } from '@bookorbit/types';

import type { AiArtifactTx } from '../../ai-jobs/ai-artifact.repository';
import { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import { StoryGuideCopiesService } from '../copies/story-guide-copies.service';
import { StoryGuideFixesRepository, type StoryGuideFixCopy } from '../fixes/story-guide-fixes.repository';
import type { StoryGuideImportOrigin } from './imported-guide';
import { StoryGuideSharingRepository } from './story-guide-sharing.repository';

/** Thrown inside a transaction to undo it: what it was for is settled already. */
export class AlreadySettled extends Error {}

export interface GuideAttachment {
  textKey: string;
  payload: StoryGuidePayloadV1;
  origin: Omit<StoryGuideImportOrigin, 'fixIds'>;
  fixes: readonly StoryGuideFixCopy[];
  /** The guide it takes the place of, null for none. */
  expected: string | null;
  userId: number;
  /** Runs in the same transaction, with the number of fixes added. False undoes everything. */
  settle: (tx: AiArtifactTx, fixesAdded: number) => Promise<boolean>;
}

export type GuideAttachResult = 'attached' | 'changed' | 'building' | 'settled';
export type GuideRestoreResult = 'restored' | 'building' | 'gone';

/** What an imported guide's artifact says of itself; null for any other. */
export function importOriginOf(artifact: { origin: Record<string, unknown> | null } | null): StoryGuideImportOrigin | null {
  return artifact?.origin?.kind === 'import' ? (artifact.origin as unknown as StoryGuideImportOrigin) : null;
}

/**
 * Puts an imported guide in the place of another, and back. The guide, the fixes that come and go
 * with it and the guide it replaced change in one transaction: there is always one whole guide.
 */
@Injectable()
export class StoryGuideSwaps {
  constructor(
    private readonly jobs: AiJobsService,
    private readonly fixes: StoryGuideFixesRepository,
    private readonly repository: StoryGuideSharingRepository,
    private readonly copies: StoryGuideCopiesService,
  ) {}

  async attach({ textKey, payload, origin, fixes, expected, userId, settle }: GuideAttachment): Promise<GuideAttachResult> {
    const ids = new Set(fixes.map((fix) => fix.id));
    const [known, current] = await Promise.all([this.fixes.listAll(textKey), this.jobs.artifactInfo(STORY_GUIDE_FEATURE, textKey)]);
    const had = new Set(known.map((fix) => fix.id));
    const stays = (importOriginOf(current)?.fixIds ?? []).filter((id) => ids.has(id));
    const brings = [...ids].filter((id) => !had.has(id));
    try {
      const { result } = await this.jobs.replaceArtifact({
        feature: STORY_GUIDE_FEATURE,
        subjectKey: textKey,
        artifact: {
          format: 1,
          pipeline: payload.pipeline,
          coverage: payload.coverage,
          output: payload,
          origin: { ...origin, fixIds: [...stays, ...brings] },
        },
        expected,
        within: async (tx, replaced, sha256) => {
          const before = importOriginOf(replaced);
          const taken = await this.fixes.setDeleted(tx, textKey, before?.fixIds.filter((id) => !ids.has(id)) ?? [], true, userId);
          const added = await this.fixes.addNew(tx, textKey, fixes, STORY_GUIDE_FIXES_PER_TEXT_MAX);
          const previous = await this.repository.previousInfo(textKey, tx);
          // A guide that was only tried out is not worth more than the one it took the place of.
          if (previous && (!replaced || (before && previous.replacedBy === replaced.sha256))) await this.repository.keepFor(tx, textKey, sha256);
          else if (replaced) await this.repository.keep(tx, replaced, sha256, taken);
          if (!(await settle(tx, added.length))) throw new AlreadySettled();
        },
      });
      if (result !== 'replaced') return result === 'changed' ? 'changed' : 'building';
    } catch (error) {
      if (error instanceof AlreadySettled) return 'settled';
      throw error;
    }
    await this.announce(textKey);
    return 'attached';
  }

  /** Puts back the guide an import replaced. `tag` names it, so a second request does not swap them again. */
  async restore(textKey: string, tag: string, userId: number): Promise<GuideRestoreResult> {
    const [kept, current] = await Promise.all([this.repository.findPrevious(textKey), this.jobs.artifactInfo(STORY_GUIDE_FEATURE, textKey)]);
    if (!kept || kept.artifact.sha256 !== tag || (current && current.sha256 !== kept.replacedBy)) return 'gone';
    const { artifact, fixIds } = kept;
    try {
      const result = await this.jobs.restoreArtifact(
        { ...artifact, feature: STORY_GUIDE_FEATURE, subjectKey: textKey, copyOf: await this.sourceStillThere(artifact.copyOf) },
        current?.sha256 ?? null,
        async (tx, replaced, sha256) => {
          if (!(await this.repository.takePrevious(tx, textKey, tag))) throw new AlreadySettled();
          const taken = await this.fixes.setDeleted(tx, textKey, importOriginOf(replaced)?.fixIds ?? [], true, userId);
          await this.fixes.setDeleted(tx, textKey, fixIds, false, userId);
          if (replaced) await this.repository.keep(tx, replaced, sha256, taken);
        },
      );
      if (result !== 'replaced') return result === 'changed' ? 'gone' : 'building';
    } catch (error) {
      if (error instanceof AlreadySettled) return 'gone';
      throw error;
    }
    await this.announce(textKey);
    return 'restored';
  }

  /** A copy whose source has no guide of its own any more stands alone. */
  private async sourceStillThere(copyOf: string | null): Promise<string | null> {
    const source = copyOf ? await this.jobs.artifactInfo(STORY_GUIDE_FEATURE, copyOf) : null;
    return source && source.copyOf === null ? copyOf : null;
  }

  /** Its other copies follow by themselves. */
  private async announce(textKey: string): Promise<void> {
    await this.copies.changed([textKey]);
    this.copies.wake();
  }
}
