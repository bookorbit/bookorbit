import { Injectable, Logger } from '@nestjs/common';
import { STORY_GUIDE_FIXES_PER_TEXT_MAX } from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import type { StoryGuideFixRow } from '../../../db/schema';
import { asAnchor } from '../fixes/apply-fixes';
import { StoryGuideFixesRepository, type StoryGuideFixCopy } from '../fixes/story-guide-fixes.repository';
import { PlaceTranslator, unpackPlaces } from './carried-guide';
import { StoryGuideCopiesRepository } from './story-guide-copies.repository';

/**
 * A fix for the places of another text, or null when it cannot hold there. Only a line knows its
 * exact place; every other fix works by the keys and names both texts share.
 */
export function translateFix(row: StoryGuideFixRow, translator: PlaceTranslator): StoryGuideFixCopy | null {
  const { id, kind, target, clientUpdatedAt, madeAt, deleted, updatedBy } = row;
  const from = row.fromSection === null || row.fromOffset === null ? null : translator.position({ s: row.fromSection, o: row.fromOffset });
  let data = row.data;
  const through = asAnchor(row.data.through);
  if (through) {
    const there = translator.anchor(through);
    if (!there && !deleted) return null;
    data = { ...row.data, through: there ?? through };
  }
  return { id, kind, target, data, fromSection: from?.s ?? null, fromOffset: from?.o ?? null, clientUpdatedAt, madeAt, deleted, updatedBy };
}

/**
 * Keeps the fixes for everyone the same on every copy a guide is on. Each text keeps its own rows,
 * because phones read and write them by file; a newer version of a fix goes to the other texts with
 * its places translated. Both directions are the same step, and doing it again changes nothing.
 */
@Injectable()
export class StoryGuideFixCopies {
  private readonly logger = new Logger(StoryGuideFixCopies.name);

  constructor(
    private readonly fixes: StoryGuideFixesRepository,
    private readonly copies: StoryGuideCopiesRepository,
  ) {}

  /** After a write to one text: takes it to every other text its guide is on. Never fails the write. */
  async spread(textKey: string): Promise<void> {
    try {
      const family = await this.copies.family(textKey);
      if (!family || family.copies.length === 0) return;
      const others = family.copies.filter((key) => key !== textKey);
      if (textKey !== family.sourceKey) await this.sync(family.sourceKey, textKey);
      for (const copy of others) await this.sync(family.sourceKey, copy);
    } catch (error) {
      this.logger.warn(
        `[story_guide_fixes.spread] [fail] textKey=${textKey} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - fixes not taken to every copy, tried again daily`,
      );
    }
  }

  /** Brings a guide's fixes and its copy's level, the newer version of each winning. `first` when the guide has just arrived. */
  async sync(sourceKey: string, copyKey: string, first = false): Promise<void> {
    const match = await this.copies.findMatch(copyKey, sourceKey);
    if (!match?.places) return;
    const [source, copy] = await Promise.all([this.fixes.listAll(sourceKey), this.fixes.listAll(copyKey)]);
    if (source.length === 0 && copy.length === 0) return;
    const places = unpackPlaces(match.places);
    await this.take(source, copy, copyKey, new PlaceTranslator(places, 'to-copy'), first);
    await this.take(copy, source, sourceKey, new PlaceTranslator(places, 'to-source'), false);
  }

  private async take(
    from: readonly StoryGuideFixRow[],
    there: readonly StoryGuideFixRow[],
    toKey: string,
    translator: PlaceTranslator,
    revive: boolean,
  ): Promise<void> {
    const own = new Map(there.map((row) => [row.id, row]));
    const newer = from.filter((row) => {
      const existing = own.get(row.id);
      // A delete of something this text never had says nothing here.
      if (!existing) return !row.deleted;
      const difference = row.clientUpdatedAt.getTime() - existing.clientUpdatedAt.getTime();
      return difference > 0 || (revive && difference === 0 && existing.deleted && !row.deleted);
    });
    const rows = newer.flatMap((row) => translateFix(row, translator) ?? []);
    if (rows.length > 0) await this.fixes.copyIn(toKey, rows, STORY_GUIDE_FIXES_PER_TEXT_MAX, revive);
  }
}
