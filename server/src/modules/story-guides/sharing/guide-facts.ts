import type { StoryGuideAnchor, StoryGuideComparedPerson, StoryGuideCounts, StoryGuideFacts, StoryGuidePayloadV1 } from '@bookorbit/types';

import { storyGuideKey } from '../pipeline/assemble-step';
import type { GuideBody, GuideEntity, GuideLine } from '../print/guide-body';

/** People compared at most; the two guides of a long novel can share hundreds. */
export const COMPARED_PEOPLE_MAX = 12;
/** A reader who is this far has finished: what is left is notes and adverts. */
const FINISHED_PERCENT = 98;
/** A percentage counts the pages before and after the story too, so this much is not taken as read. */
const UNSURE_PERCENT = 5;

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

export function guideFacts(body: GuideBody<unknown>, facts: { builtAt: string; models: ModelNames; fixes: number }): StoryGuideFacts {
  return { builtAt: facts.builtAt, models: modelNamesOf(facts.models), ...guideCounts(body), fixes: facts.fixes };
}

/**
 * The last story section somebody has surely finished, from how much of the file they have read, or
 * -1 before the end of the first. Only whole sections count, as what a guide says of a person holds
 * from the end of one.
 */
export function sectionReached(percent: number, sections: readonly { s: number; chars: number }[]): number {
  const all = sections.at(-1)?.s ?? -1;
  if (percent >= FINISHED_PERCENT) return all;
  const total = sections.reduce((sum, section) => sum + section.chars, 0);
  let left = (total * (percent - UNSURE_PERCENT)) / 100;
  let reached = -1;
  for (const section of sections) {
    left -= section.chars;
    if (left < 0) break;
    reached = section.s;
  }
  return reached;
}

/** What a guide says about somebody once a section is finished: the profile, else the line. */
function saidBy(entity: GuideEntity<StoryGuideAnchor>, section: number): string | null {
  const last = (lines: readonly GuideLine<StoryGuideAnchor>[] | undefined) => lines?.filter((line) => line.through.s <= section).at(-1)?.text;
  return last(entity.profiles) ?? last(entity.lines) ?? null;
}

/** The name somebody goes by, unless the book only gives it later: then the last one it has given. Null before any. */
function nameAt(entity: GuideEntity<StoryGuideAnchor>, known: readonly string[]): string | null {
  const key = storyGuideKey(entity.name);
  return known.some((name) => storyGuideKey(name) === key) ? entity.name : (known.at(-1) ?? null);
}

/**
 * The people both guides describe, as far as a reader who has finished `section` may know, those with
 * the most to say first. Two are the same by a name the book has given both by then: one that comes
 * later can be the very thing it keeps back.
 */
export function comparePeople(current: StoryGuidePayloadV1, imported: GuideBody<StoryGuideAnchor>, section: number): StoryGuideComparedPerson[] {
  if (section < 0) return [];
  const met = (entities: readonly GuideEntity<StoryGuideAnchor>[]) =>
    entities.flatMap((entity) => {
      if (entity.kind !== 'character') return [];
      const names = entity.names.filter((name) => name.at.s <= section).map((name) => name.text);
      const name = nameAt(entity, names);
      const says = saidBy(entity, section);
      return name === null || says === null ? [] : [{ name, names, says, lines: entity.lines.length }];
    });
  const theirs = met(imported.entities);
  const byName = new Map(theirs.map((person) => [storyGuideKey(person.name), person]));
  for (const person of theirs) for (const name of person.names) if (!byName.has(storyGuideKey(name))) byName.set(storyGuideKey(name), person);
  const taken = new Set<(typeof theirs)[number]>();
  return met(current.entities)
    .flatMap((ours) => {
      const other = byName.get(storyGuideKey(ours.name));
      if (!other || taken.has(other)) return [];
      taken.add(other);
      return { person: { name: ours.name, current: ours.says, imported: other.says }, lines: ours.lines + other.lines };
    })
    .sort((a, b) => b.lines - a.lines)
    .slice(0, COMPARED_PEOPLE_MAX)
    .map(({ person }) => person);
}
