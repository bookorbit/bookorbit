import { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AiUnitSkipped, type AiStep, type AiStepRequest } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { aiErrorCode } from '../../ai-jobs/ai-jobs.ports';
import { askForJson } from './json-reply';
import { entityKind } from './merge-step';
import { callingWords, isNumberOnly, mostCommon, nameKey, namePattern, nameSearchText, namesConflict, ownWords, splitWords } from './name-text';
import { ENGLISH_STORY_LEXICON, storyLexicon, type StoryLexicon } from './story-lexicon';
import { mergeResult, passageOrder, textResult } from './step-context';
import type { StoryGuideSubject } from './story-guide-subject';
import type {
  PassageSpan,
  StoryCastEntity,
  StoryJoin,
  StoryMergedEntity,
  StoryMergeResult,
  StoryReviewBlockReason,
  StoryReviewGroup,
  StoryReviewResult,
} from './story-guide.types';
import type { TextStepResult } from './text-step';

export const REVIEW_SYSTEM =
  'Below is the cast of one novel, found chapter by chapter, so the same person or thing can appear as several entries. Each line is: ' +
  'id | name | other names | kind | chapters it appears in | what it is where it first appears.\n' +
  'Group the entries that are the same person or thing. Join two entries only when their names or descriptions show it: a first name and ' +
  'a full name, a title and a surname, a nickname the descriptions tie to someone. A title and surname ("Lady Kaltar") can be the person a ' +
  'later chapter names with a title and first name ("Lady Porthia") when the descriptions agree, for example the same husband, house or ' +
  'role. A title and surname can also be the father, mother or spouse of someone with that surname; never join a parent with a son or ' +
  'daughter. A common noun, honorific or bare title used as a name ("House", "Fair", "Gift", "Ladyship", "Guildmaster", "the Watch") can ' +
  'mean different things in different chapters: never join it with a named entry, and never join two different groups or offices that ' +
  'share a word. Relatives are different people. A family and its members are different entries. A person is never the same entry as a ' +
  'house, family, group, office, title or idea, even when the person leads it or is called by it. Two people who share a first name or a ' +
  'surname are different people (a father and son, a grandfather and grandson, two cousins) unless the descriptions say they are one. Do ' +
  'not use what you know about the book from elsewhere; use only these lines.\n' +
  'For each group give its ids and "from": the chapter in which the book first shows they are the same, never earlier than the chapter ' +
  'where the later entry first appears. When the book reveals that someone was known by another name or was someone else all along, ' +
  '"from" is the chapter of the reveal.\n' +
  'A line that ends with "narrator" names someone the book shows telling a passage as "I". One narrator can appear as several entries ' +
  '(a full name, a nickname, a pet name): join the marked lines whose names or descriptions fit one person, and keep apart narrators who ' +
  'are different people. The mark alone never joins two lines.\n' +
  'List only matches. Each group must contain at least two different ids from the list. Use each id at most once in the entire answer. ' +
  'Most entries have no match. Leave them out. If nothing matches, return {"groups": []}. Close the JSON after the last group and stop.\n' +
  'Answer with JSON only, in this shape: {"groups": [{"ids": [1, 2], "from": 3}]}';

export const REVIEW_MAX_OUTPUT_TOKENS = 16000;
/** The Careful model's context when the model list does not say; the step cannot see the list. */
export const REVIEW_CONTEXT_TOKENS = 100_000;
/** A cautious estimate, so a batch never overflows the context. */
const CHARS_PER_TOKEN = 3;
/** A reveal's quote, like any anchor's, is at most this many words. */
export const QUOTE_WORDS = 12;

/** One line of the cast list: id | name | other names | kind | chapters | what it is where it first appears, then "narrator" for who tells passages as "I". */
export function reviewLine(entity: StoryMergedEntity, chapterOf: ReadonlyMap<string, number>): string {
  const others = entity.names.filter((name) => name.key !== nameKey(entity.name)).map((name) => name.text);
  const chapters = [...new Set(entity.passages.map((passage) => chapterOf.get(passage)!))].sort((a, b) => a - b);
  const fields = [entity.id, entity.name, others.slice(0, 6).join(', '), entityKind(entity), chapters.join(','), entity.what[0]?.text ?? ''];
  return (entity.narrated ? [...fields, 'narrator'] : fields).join(' | ');
}

/**
 * The cast in batches that each fit the context, or one batch when the whole cast does. Entities
 * that share a name word go in one batch where they can; an entity with two such words can land in
 * two batches, and a word shared by more than a batch holds is cut with an overlap, so a join across
 * batches is still seen together somewhere.
 */
export function reviewBatches(
  entities: readonly StoryMergedEntity[],
  lines: readonly string[],
  budgetChars: number,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): number[][] {
  const size = (id: number) => lines[id].length + 1;
  if (entities.reduce((sum, entity) => sum + size(entity.id), 0) <= budgetChars) return [entities.map((entity) => entity.id)];

  const buckets = new Map<string, number[]>();
  for (const entity of entities) {
    for (const word of new Set(entity.names.flatMap((name) => ownWords(name.text, lexicon)).filter((word) => word.length >= 3))) {
      const bucket = buckets.get(word);
      if (bucket) bucket.push(entity.id);
      else buckets.set(word, [entity.id]);
    }
  }
  const sharedBuckets = [...buckets.values()].filter((ids) => ids.length >= 2).sort((a, b) => b.length - a.length || a[0] - b[0]);
  const batches: number[][] = [];
  let current = new Set<number>();
  let used = 0;
  const flush = () => {
    if (current.size > 0) batches.push([...current].sort((a, b) => a - b));
    current = new Set();
    used = 0;
  };
  const place = (ids: readonly number[]) => {
    const fresh = ids.filter((id) => !current.has(id));
    const needed = fresh.reduce((sum, id) => sum + size(id), 0);
    if (used + needed > budgetChars) flush();
    for (const id of ids) {
      if (current.has(id)) continue;
      current.add(id);
      used += size(id);
    }
  };
  const placed = new Set<number>();
  for (const ids of sharedBuckets) {
    for (const chunk of overlappingChunks(ids, size, budgetChars)) {
      place(chunk);
      chunk.forEach((id) => placed.add(id));
    }
  }
  for (const entity of entities) if (!placed.has(entity.id)) place([entity.id]);
  flush();
  return batches;
}

/** A word's entities in pieces of at most half a batch, each repeating the last quarter of the one before. */
function overlappingChunks(ids: readonly number[], size: (id: number) => number, budgetChars: number): number[][] {
  const total = ids.reduce((sum, id) => sum + size(id), 0);
  if (total <= budgetChars / 2) return [[...ids]];
  const chunks: number[][] = [];
  let start = 0;
  while (start < ids.length) {
    let end = start;
    let used = 0;
    while (end < ids.length && (end === start || used + size(ids[end]) <= budgetChars / 2)) used += size(ids[end++]);
    chunks.push(ids.slice(start, end));
    if (end >= ids.length) break;
    start = Math.max(start + 1, end - Math.max(1, Math.floor((end - start) / 4)));
  }
  return chunks;
}

/** The requests that review the cast, one per batch. */
export function reviewRequests(
  merge: StoryMergeResult,
  text: Pick<TextStepResult, 'passages'>,
  contextTokens = REVIEW_CONTEXT_TOKENS,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): AiStepRequest[] {
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  const lines = merge.entities.map((entity) => reviewLine(entity, chapterOf));
  const budget = (contextTokens - REVIEW_MAX_OUTPUT_TOKENS) * CHARS_PER_TOKEN - REVIEW_SYSTEM.length;
  return reviewBatches(merge.entities, lines, budget, lexicon).map((ids) => ({
    system: REVIEW_SYSTEM,
    user: ids.map((id) => lines[id]).join('\n'),
    maxOutputTokens: REVIEW_MAX_OUTPUT_TOKENS,
    effort: 'medium',
  }));
}

/** The answer's groups, or null when it has no list of them. An empty list is an answer. */
export function readReviewAnswer(answer: Record<string, unknown>): unknown[] | null {
  return Array.isArray(answer.groups) ? answer.groups : null;
}

/** The answered groups with ids that exist, at least two each, dated no earlier than the later member's first chapter. */
export function reviewGroups(answered: readonly unknown[], merge: StoryMergeResult, text: Pick<TextStepResult, 'passages'>): StoryReviewGroup[] {
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  const firstChapter = (id: number) => chapterOf.get(merge.entities[id].first)!;
  return answered.flatMap((item): StoryReviewGroup[] => {
    if (item === null || typeof item !== 'object') return [];
    const group = item as Record<string, unknown>;
    const raw = Array.isArray(group.ids) ? group.ids : [];
    const ids = [...new Set(raw.filter((id): id is number => Number.isInteger(id) && id >= 0 && id < merge.entities.length))];
    if (ids.length < 2) return [];
    const earliest = Math.max(...ids.map(firstChapter));
    const modelFrom = chapterNumber(group.from);
    return [{ ids, from: Math.max(modelFrom || earliest, earliest), modelFrom }];
  });
}

function chapterNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.trunc(number) : null;
}

interface Link {
  members: number[];
  at: PassageSpan;
  chapter: number;
  reveal: boolean;
}

/** Particles inside a family name that two different families share. */
const NAME_PARTICLES: ReadonlySet<string> = new Set([
  'de',
  'del',
  'la',
  'le',
  'du',
  'von',
  'van',
  'der',
  'den',
  'di',
  'da',
  'bin',
  'ibn',
  'mac',
  'the',
  'and',
  'of',
]);

/** Two names' own words share a word, or a first name and its short form ("Pat", "Patrick"). */
function shareName(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const real = (word: string) => word.length >= 3 && !NAME_PARTICLES.has(word);
  for (const word of a) {
    if (!real(word)) continue;
    if (b.has(word)) return true;
    for (const other of b) if (real(other) && (word.startsWith(other) || other.startsWith(word))) return true;
  }
  return false;
}

/**
 * Applies the review's groups. Code keeps out of a group: names made only of titles, honorifics,
 * role words or numbers; a one-word surname two or more people carry; members of another kind than
 * most; and a full name that conflicts with every kept one, with the bare names of who left.
 *
 * A group that is not a reveal needs more evidence of one person. Two full names with the same first
 * name and different family names are two people, and so are two characters who share only a name
 * several people carry ("Mr. Bennet" and "Jane Bennet") when the chapters list them as separate
 * entries together. A character who shares no name with another kept one stays apart unless the text
 * says in words that they are one ("known as", "née") with both names within a quote's length.
 *
 * The review sees no text, so code dates each join. A group whose members all appeared before the
 * chapter the review gave is a reveal: each member joins at the first quote of at most 12 words, from
 * that chapter on, naming it and another member, and stays apart when there is none. Any other group
 * joins at the first appearance of its later member. A member joins its entity, the member with the
 * most passages, once a chain of joins reaches it; before that it is its own entry.
 */
export function applyReview(
  groups: readonly StoryReviewGroup[],
  merge: StoryMergeResult,
  text: TextStepResult,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): StoryReviewResult {
  const { titles, namePrefixWords, honorificOnly, nameFold, eitherNameOrder: either } = lexicon;
  const entities = merge.entities;
  const order = passageOrder(text);
  const chapterOf = new Map(text.passages.map((passage) => [passage.id, passage.chapter]));
  const firstChapter = (id: number) => chapterOf.get(entities[id].first)!;
  const kind = (id: number) => entityKind(entities[id]);
  const canonical = !!lexicon.canonicalNameMatches;
  const comparison = (word: string) => (canonical ? word.normalize('NFC') : word);
  const fullName = (id: number) => {
    const words = bareWords(id);
    return kind(id) === 'character' && words.length >= 2 ? words : null;
  };
  const bareWords = (id: number) =>
    nameKey(entities[id].name)
      .split(' ')
      .map(comparison)
      .filter((word) => word && !titles.has(word) && !namePrefixWords.has(word))
      .map(nameFold);

  // A one-word name that is the surname of two or more people ("Drebber") never joins anyone. People
  // are counted by review group, and only names with a personal name before the surname count. Where
  // names come in either order, either end of a name may be its surname.
  const untitled = (entity: StoryMergedEntity) =>
    splitWords(entity.name)
      .map((word) => word.toLowerCase())
      .map(comparison)
      .filter((word) => !titles.has(word.replace(/^\.+|\.+$/g, '')))
      .map(nameFold);
  const personal = (entity: StoryMergedEntity) =>
    either
      ? untitled(entity).length >= 2
      : splitWords(entity.name)
          .slice(0, -1)
          .some((word) => !titles.has(comparison(word.replace(/^\.+|\.+$/g, '').toLowerCase())));
  const groupOf = new Map<number, number>();
  groups.forEach((group, index) => group.ids.forEach((id) => groupOf.has(id) || groupOf.set(id, index)));
  const surnamePeople = new Map<string, Set<string>>();
  for (const entity of entities) {
    if (kind(entity.id) !== 'character' || splitWords(entity.name).length <= 1 || !personal(entity)) continue;
    const surnames = either ? callingWords(untitled(entity), true) : [comparison(splitWords(entity.name).at(-1)!.toLowerCase())];
    for (const surname of surnames) {
      const people = surnamePeople.get(surname) ?? new Set<string>();
      people.add(groupOf.has(entity.id) ? `group ${groupOf.get(entity.id)}` : `alone ${entity.id}`);
      surnamePeople.set(surname, people);
    }
  }
  const shared = (id: number) => {
    const entity = entities[id];
    const word = comparison(entity.name.toLowerCase());
    const surname = either ? nameFold(word) : word;
    if (splitWords(entity.name).length !== 1 || (surnamePeople.get(surname)?.size ?? 0) < 2) return false;
    return entity.names.every((name) => {
      const words = nameKey(name.key).split(' ').map(comparison);
      if (either) return words.some((word) => nameFold(word) === surname) && words.every((word) => nameFold(word) === surname || titles.has(word));
      return words.at(-1) === surname && words.slice(0, -1).every((word) => titles.has(word));
    });
  };
  const honorific = (id: number) =>
    splitWords(entities[id].name).every((word) => {
      const plain = comparison(word.replace(/^\.+|\.+$/g, '').toLowerCase());
      return titles.has(plain) || honorificOnly.has(plain) || namePrefixWords.has(plain);
    }) || isNumberOnly(entities[id].name, lexicon.numberOnly);

  // A name word that two or more people carry (by review group), over the full names of characters.
  const wordPeople = new Map<string, Set<string>>();
  for (const entity of entities) {
    for (const word of fullName(entity.id) ?? []) {
      const people = wordPeople.get(word) ?? new Set<string>();
      people.add(groupOf.has(entity.id) ? `group ${groupOf.get(entity.id)}` : `alone ${entity.id}`);
      wordPeople.set(word, people);
    }
  }
  const allWords = new Map<number, Set<string>>();
  const wordsOf = (id: number) => {
    let words = allWords.get(id);
    if (!words) allWords.set(id, (words = new Set(entities[id].names.flatMap((name) => ownWords(name.text, lexicon)))));
    return words;
  };
  const together = (a: number, b: number) => entities[a].passages.some((passage) => entities[b].passages.includes(passage));
  // Not a reveal: the chapters, not a later reveal, are where the review says the names are one.
  const strictClash = (id: number, other: number) => {
    const mine = fullName(id);
    const theirs = fullName(other);
    if (!either && mine && theirs && mine[0] === theirs[0] && mine.at(-1) !== theirs.at(-1)) {
      if (!mine.every((word) => theirs.includes(word)) && !theirs.every((word) => mine.includes(word))) return true;
    }
    if (kind(id) !== 'character' || kind(other) !== 'character' || !together(id, other)) return false;
    const particles = lexicon.surnameParticles;
    if (particles && mine && theirs && mine[0] === theirs[0] && mine.at(-1) === theirs.at(-1)) {
      const inSurname = (words: readonly string[]) =>
        words
          .slice(1, -1)
          .filter((word) => particles.has(word))
          .join(' ');
      if (inSurname(mine) !== inSurname(theirs)) return true;
    }
    return bareWords(id).some((word) => bareWords(other).includes(word) && (wordPeople.get(word)?.size ?? 0) >= 2);
  };

  const blocked = new Map<string, { id: number; reason: StoryReviewBlockReason }>();
  const block = (id: number, reason: StoryReviewBlockReason) => blocked.set(`${id} ${reason}`, { id, reason });
  // The names of people split off a group, which a one-word member then no longer stands for: their
  // first names, and surnames no kept member has. Where names come in either order, every word of theirs
  // no kept member has.
  const leftNames = (left: readonly number[], kept: readonly number[]) => {
    const staySurnames = new Set(kept.flatMap((id) => fullName(id)?.slice(-1) ?? []));
    return new Set([
      ...left.map((id) => fullName(id)![0]),
      ...left.map((id) => fullName(id)!.at(-1)!).filter((surname) => !staySurnames.has(surname)),
    ]);
  };
  const leftWords = (left: readonly number[], kept: readonly number[]) => {
    const stay = new Set(kept.flatMap((id) => fullName(id) ?? []));
    return new Set(left.flatMap((id) => fullName(id)!).filter((word) => !stay.has(word)));
  };

  // Where names come in either order, no word is known to be the first name, so two names that share a
  // word are left to the review: a nickname ("Kőrössy Tyutyu") or a married surname ("Erőss Márta" for
  // "Harmat Márta") differs from the full name in its other word just as a relative does.
  const anotherPerson = (mine: readonly string[], theirs: readonly string[]) =>
    either ? !mine.some((word) => theirs.includes(word)) && namesConflict(mine, theirs, true) : namesConflict(mine, theirs);

  const links: Link[] = [];

  for (const group of groups) {
    group.ids.filter(honorific).forEach((id) => block(id, 'honorific'));
    const ids = group.ids.filter((id) => !honorific(id));
    if (ids.length < 2) continue;
    const mainKind = mostCommon(ids.map(kind));
    ids.filter(shared).forEach((id) => block(id, 'shared-surname'));
    const candidates = ids.filter((id) => kind(id) === mainKind && !shared(id));
    const revealed = group.modelFrom !== null && candidates.length > 0 && group.modelFrom > Math.max(...candidates.map(firstChapter));

    let kept: number[] = [];
    const left: number[] = [];
    const apart: number[] = [];
    for (const id of [...candidates].sort((a, b) => entities[b].passages.length - entities[a].passages.length)) {
      const mine = fullName(id);
      const theirs = kept.map(fullName).filter((name): name is string[] => name !== null);
      if (mine && theirs.length > 0 && theirs.every((name) => anotherPerson(mine, name))) left.push(id);
      else if (!revealed && kept.length > 0 && kept.every((other) => strictClash(id, other))) apart.push(id);
      else kept.push(id);
    }
    const gone = either ? leftWords(left, kept) : leftNames(left, kept);
    left.push(...kept.filter((id) => bareWords(id).length === 1 && gone.has(bareWords(id)[0])));
    kept = kept.filter((id) => !left.includes(id));
    [...left, ...apart].forEach((id) => block(id, 'another-person'));
    if (kept.length < 2) continue;
    ids.filter((id) => kind(id) !== mainKind).forEach((id) => block(id, 'other-kind'));
    if (!revealed && canonical && mainKind === 'character') {
      const connected = new Set<number>();
      for (const [index, a] of kept.entries()) {
        for (const b of kept.slice(index + 1)) {
          const latest = order.get(entities[a].first)! > order.get(entities[b].first)! ? a : b;
          const first = firstChapter(latest);
          const sharesName = shareName(wordsOf(a), wordsOf(b));
          const cue = sharesName ? null : revealQuote(entities, a, [b], text, first, lexicon);
          if (!sharesName && !cue) continue;
          connected.add(a);
          connected.add(b);
          links.push({
            members: [a, b],
            at: cue?.at ?? firstSighting(entities[latest], order),
            chapter: cue ? chapterOf.get(cue.at.passage)! : first,
            reveal: !!cue,
          });
        }
      }
      kept.filter((id) => !connected.has(id)).forEach((id) => block(id, 'no-name-link'));
      continue;
    }

    if (!revealed && mainKind === 'character') {
      const linked = kept.filter((id) =>
        kept.some((other) => other !== id && (shareName(wordsOf(id), wordsOf(other)) || aliasCue(entities, id, other, text, lexicon))),
      );
      kept.filter((id) => !linked.includes(id)).forEach((id) => block(id, 'no-name-link'));
      kept = linked;
      if (kept.length < 2) continue;
    }

    const members = [...kept].sort((a, b) => order.get(entities[a].first)! - order.get(entities[b].first)! || a - b);
    const latest = members[members.length - 1];
    if (group.modelFrom !== null && group.modelFrom > firstChapter(latest)) {
      for (const id of members) {
        const quote = revealQuote(
          entities,
          id,
          members.filter((other) => other !== id),
          text,
          group.modelFrom,
          lexicon,
        );
        if (quote) links.push({ members: [id, quote.partner], at: quote.at, chapter: chapterOf.get(quote.at.passage)!, reveal: true });
        else block(id, 'reveal-without-quote');
      }
    } else {
      links.push({ members, at: firstSighting(entities[latest], order), chapter: firstChapter(latest), reveal: false });
    }
  }

  const dated = canonical ? preserveNamesakes(entities, links, order, (id) => block(id, 'another-person')) : links;
  const { cast, joins } = castFromLinks(entities, dated, order);
  return { groups: [...groups], joins, blocked: [...blocked.values()], cast };
}

/** A review can link the same members through several groups. Check namesakes as the groups connect. */
function preserveNamesakes(
  entities: readonly StoryMergedEntity[],
  links: readonly Link[],
  order: ReadonlyMap<string, number>,
  block: (id: number) => void,
): Link[] {
  const keys = entities.map((entity) => nameKey(entity.name).normalize('NFC'));
  const shared = new Set<string>();
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) shared.add(key);
    seen.add(key);
  }
  if (shared.size === 0) return [...links];

  const components = unionFind(entities.length);
  const names = keys.map((key) => new Set(shared.has(key) ? [key] : []));
  const sorted = [...links].sort((a, b) => order.get(a.at.passage)! - order.get(b.at.passage)! || a.at.offset - b.at.offset);
  const kept: Link[] = [];
  for (const link of sorted) {
    const [first, ...others] = link.members;
    const members = [first];
    for (const member of others) {
      const head = components.find(first);
      const root = components.find(member);
      if (head !== root) {
        if ([...names[root]].some((key) => names[head].has(key))) {
          block(member);
          continue;
        }
        components.union(head, root);
        const merged = components.find(head);
        const other = merged === head ? root : head;
        for (const key of names[other]) names[merged].add(key);
      }
      members.push(member);
    }
    if (members.length > 1) kept.push({ ...link, members });
  }
  return kept;
}

/** Where an entity's first name occurs. */
export function firstSighting(entity: StoryMergedEntity, order: ReadonlyMap<string, number>): PassageSpan {
  return entity.names.reduce((best, name) =>
    order.get(name.at.passage)! < order.get(best.at.passage)! || (name.at.passage === best.at.passage && name.at.offset < best.at.offset)
      ? name
      : best,
  ).at;
}

/** The first quote, in a chapter from `fromChapter` on, that names `id` and one of `partners`. */
function revealQuote(
  entities: readonly StoryMergedEntity[],
  id: number,
  partners: readonly number[],
  text: TextStepResult,
  fromChapter: number,
  lexicon: StoryLexicon,
): { at: PassageSpan; partner: number } | null {
  const mine = entities[id].names.map((name) => name.text);
  const theirs = partners.flatMap((partner) => entities[partner].names.map((name) => ({ text: name.text, partner })));
  for (const passage of text.passages) {
    if (passage.chapter < fromChapter) continue;
    let best: { start: number; end: number; partner: number } | null = null;
    let lineStart = 0;
    for (const line of passage.text.split('\n')) {
      const search = nameSearchText(line, !!lexicon.canonicalNameMatches);
      const own = occurrences(search, mine, lexicon);
      if (own.length === 0) {
        lineStart += line.length + 1;
        continue;
      }
      const other = theirs.flatMap(({ text: name, partner }) => occurrences(search, [name], lexicon).map((found) => ({ ...found, partner })));
      for (const a of own) {
        for (const b of other) {
          if (a.start < b.end && b.start < a.end) continue;
          const start = Math.min(a.start, b.start);
          const end = Math.max(a.end, b.end);
          if (splitWords(line.slice(start, end)).length > QUOTE_WORDS) continue;
          if (lexicon.canonicalNameMatches) {
            const connector = line.slice(Math.min(a.end, b.end), Math.max(a.start, b.start)).normalize('NFC');
            if (!lexicon.aliasCue.test(connector)) continue;
          }
          if (!best || lineStart + start < best.start || (lineStart + start === best.start && lineStart + end < best.end)) {
            best = { start: lineStart + start, end: lineStart + end, partner: b.partner };
          }
        }
      }
      lineStart += line.length + 1;
    }
    if (best) {
      return { at: { passage: passage.id, offset: best.start, text: passage.text.slice(best.start, best.end) }, partner: best.partner };
    }
  }
  return null;
}

/** Whether a line of the text names both entities within a quote's length and says in words that they are one. */
function aliasCue(
  entities: readonly StoryMergedEntity[],
  a: number,
  b: number,
  text: Pick<TextStepResult, 'passages'>,
  lexicon: StoryLexicon,
): boolean {
  const mine = entities[a].names.map((name) => name.text);
  const theirs = entities[b].names.map((name) => name.text);
  for (const passage of text.passages) {
    for (const line of passage.text.split('\n')) {
      const search = nameSearchText(line, false);
      const own = occurrences(search, mine, lexicon);
      if (own.length === 0) continue;
      const other = occurrences(search, theirs, lexicon);
      for (const x of own) {
        for (const y of other) {
          if (x.start < y.end && y.start < x.end) continue;
          const between = line.slice(Math.min(x.start, y.start), Math.max(x.end, y.end));
          if (splitWords(between).length <= QUOTE_WORDS && lexicon.aliasCue.test(between)) return true;
        }
      }
    }
  }
  return false;
}

/** Whole-word occurrences of any of the names, comparing apostrophes as one, with their case endings where names inflect. */
function occurrences(search: ReturnType<typeof nameSearchText>, names: readonly string[], lexicon: StoryLexicon): { start: number; end: number }[] {
  return names.flatMap((name) => {
    if (!name) return [];
    return [...search.text.matchAll(namePattern(name, lexicon.nameInflection, 'gu', lexicon.canonicalNameMatches))].map((match) => {
      const [start, end] = search.rawSpan(match.index, match.index + match[0].length);
      return { start, end };
    });
  });
}

/**
 * The cast from the links: each connected set of entities is one cast entity, named by its member
 * with the most passages. A member joins it at the first link that connects the two.
 */
function castFromLinks(
  entities: readonly StoryMergedEntity[],
  links: readonly Link[],
  order: ReadonlyMap<string, number>,
): { cast: StoryCastEntity[]; joins: StoryJoin[] } {
  const all = unionFind(entities.length);
  for (const link of links) for (const id of link.members.slice(1)) all.union(link.members[0], id);
  const components = new Map<number, number[]>();
  for (const entity of entities) {
    const root = all.find(entity.id);
    const members = components.get(root) ?? [];
    members.push(entity.id);
    components.set(root, members);
  }
  const head = new Map<number, number>();
  for (const members of components.values()) {
    const canonical = members.reduce((best, id) => (entities[id].passages.length > entities[best].passages.length ? id : best));
    for (const id of members) head.set(id, canonical);
  }

  const sorted = [...links].sort((a, b) => order.get(a.at.passage)! - order.get(b.at.passage)! || a.at.offset - b.at.offset);
  const sofar = unionFind(entities.length);
  const joins = new Map<number, StoryJoin>();
  for (const link of sorted) {
    for (const id of link.members.slice(1)) sofar.union(link.members[0], id);
    const canonical = head.get(link.members[0])!;
    for (const id of components.get(all.find(canonical))!) {
      if (id === canonical || joins.has(id) || sofar.find(id) !== sofar.find(canonical)) continue;
      joins.set(id, { member: id, into: canonical, chapter: link.chapter, at: link.at, reveal: link.reveal });
    }
  }

  const firstOrder = (id: number) => order.get(entities[id].first)!;
  const cast = [...components.values()]
    .map((members): StoryCastEntity => {
      const canonical = head.get(members[0])!;
      const others = members.filter((id) => id !== canonical).sort((a, b) => firstOrder(a) - firstOrder(b) || a - b);
      return { id: canonical, name: entities[canonical].name, kind: entityKind(entities[canonical]), members: [canonical, ...others] };
    })
    .sort((a, b) => Math.min(...a.members.map(firstOrder)) - Math.min(...b.members.map(firstOrder)) || a.id - b.id);
  const joinList = [...joins.values()].sort(
    (a, b) => order.get(a.at.passage)! - order.get(b.at.passage)! || a.at.offset - b.at.offset || a.member - b.member,
  );
  return { cast, joins: joinList };
}

function unionFind(size: number): { find(id: number): number; union(a: number, b: number): void } {
  const parent = Array.from({ length: size }, (_, index) => index);
  const find = (id: number): number => {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  };
  return {
    find,
    union(a, b) {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
    },
  };
}

/** `review`: one call over the cast list (in batches when it is too large), on the careful slot. */
export function reviewAiStep(): AiStep<StoryGuideSubject> {
  const logger = new Logger('StoryGuidePipeline');
  return {
    id: 'review',
    version: 4,
    slot: 'careful',
    dependsOn: ['text', 'merge'],
    units: () => [{ id: 'cast' }],
    fingerprint: (ctx) => {
      const lexicon = storyLexicon(ctx.subject.text.language);
      const requests = reviewRequests(mergeResult(ctx), textResult(ctx), REVIEW_CONTEXT_TOKENS, lexicon).map((request) => [
        request.system,
        request.user,
      ]);
      return lexicon.language === 'fr' ? hashOf('review', requests, 'fr-validation-3') : hashOf('review', requests);
    },
    async run(ctx) {
      const merge = mergeResult(ctx);
      const text = textResult(ctx);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const requests = reviewRequests(merge, text, REVIEW_CONTEXT_TOKENS, lexicon);
      const answers: unknown[][] = [];
      for (const [index, request] of requests.entries()) {
        const startedAt = Date.now();
        try {
          answers.push(await askForJson(ctx, request, readReviewAnswer));
        } catch (error) {
          const reason = error instanceof AiUnitSkipped ? error.reason : aiErrorCode(error);
          if (ctx.signal.aborted || (reason !== 'too-long' && reason !== 'invalid-json')) throw error;
          if (answers.length === 0 && index === requests.length - 1) throw error;
          const errorClass = error instanceof AiUnitSkipped ? 'AiUnitSkipped' : 'AiError';
          logger.warn(
            `[story_guide.review] [fail] jobId=${ctx.job.id} batch=${index + 1} batches=${requests.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(reason)}" - review batch skipped`,
          );
        }
      }
      return applyReview(reviewGroups(answers.flat(), merge, text), merge, text, lexicon);
    },
  };
}
