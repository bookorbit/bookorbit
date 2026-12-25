import type { StoryGuideEntityKind } from '@bookorbit/types';

import type { AiStep } from '../../ai-jobs/ai-feature';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { callingWords, familyPart, mostCommon, nameKey, namePattern, namesConflict as namesConflictIn, ownWords as ownWordsIn } from './name-text';
import { ENGLISH_STORY_LEXICON, storyLexicon, type StoryLexicon } from './story-lexicon';
import { namesResults, textResult } from './step-context';
import type { StoryGuideSubject } from './story-guide-subject';
import type { StoryMergedEntity, StoryMergeResult, StoryNameEntry, StoryNamesResult } from './story-guide.types';
import type { StoryPassage } from './text-step';

interface Building extends Omit<StoryMergedEntity, 'names'> {
  names: Map<string, StoryMergedEntity['names'][number]>;
}

/** The kind most of an entity's entries gave, ties going to the first. */
export function entityKind(entity: Pick<StoryMergedEntity, 'kinds'>): StoryGuideEntityKind {
  return mostCommon(entity.kinds.map((item) => item.kind)) ?? 'idea';
}

/**
 * Joins the passages' entries into entities, in reading order and never looking ahead. An entry
 * joins an entity when its name is that entity's name or one of its names, or one of its aliases is
 * that entity's name; aliases that merely overlap never join ("Potter"). "House X" and "X" join when
 * both are groups. A bare first name goes to the person its entry names in full, or, when several
 * people share it, to the one seen last in the chapter; a titled one ("Mr. Drake") only by its exact
 * name. A full name never joins a person whose name conflicts with it, and a person never collects
 * another person's name as an alias.
 */
export function mergeNames(
  passages: readonly StoryPassage[],
  names: ReadonlyMap<string, StoryNamesResult>,
  lexicon: StoryLexicon = ENGLISH_STORY_LEXICON,
): StoryMergeResult {
  const matchKey = (name: string) => (lexicon.canonicalNameMatches ? nameKey(name).normalize('NFC') : nameKey(name));
  const ownWords = (name: string) => ownWordsIn(name, lexicon);
  const bare = withBareNames(names, lexicon);
  // Where names come in either order a bare word may be a first name or a surname. Only those books get the stricter
  // rules below (a titled name, an alias found only inside a longer name, a one-word name another person goes by),
  // so English and Spanish guides merge as they always did.
  const either = lexicon.eitherNameOrder;
  const namesConflict = (a: readonly string[], b: readonly string[]) => namesConflictIn(a, b, either);
  const entities: Building[] = [];
  const byName = new Map<string, number>();
  const byAlias = new Map<string, Set<number>>();
  const firstNames = new Map<string, Set<number>>();
  const lastSeen = new Map<number, { chapter: number; index: number }>();
  const placement: Record<string, Record<string, number>> = {};
  const passageNamesakes = new Map<string, Set<string>>();
  const sharedNames = new Set<string>();
  if (lexicon.canonicalNameMatches) {
    for (const [id, result] of bare) {
      const seen = new Set<string>();
      const duplicates = new Set<string>();
      for (const entry of result.entries) {
        const key = matchKey(entry.name);
        if (seen.has(key)) {
          duplicates.add(key);
          sharedNames.add(key);
        }
        seen.add(key);
      }
      if (duplicates.size > 0) passageNamesakes.set(id, duplicates);
    }
  }
  const person = (id: number) => entities[id].kinds.filter((item) => item.kind === 'character').length * 2 > entities[id].kinds.length;
  const groupOnly = (id: number) => entityKind(entities[id]) === 'group';

  passages.forEach((passage, index) => {
    const result = bare.get(passage.id);
    if (!result) return;
    const placed: Record<string, number> = (placement[passage.id] = {});
    const cast = result.entries.flatMap((entry) => [entry.name, ...entry.aliases]);
    const identified = new Map<string, Set<number>>();
    for (const [at, entry] of result.entries.entries()) {
      // The name the model wrote ("Kunt"), which the passage's ties and narrator still use.
      const written = names.get(passage.id)!.entries[at].name;
      let all = [entry.name, ...entry.aliases];
      const primary = matchKey(entry.name);
      const shared = sharedNames.has(primary);
      const aliases = shared ? entry.aliases.map(matchKey).filter((key) => !sharedNames.has(key)) : [];
      const localOwners = identified.get(primary);
      let target = byName.get(primary);
      if (shared) {
        const matches = new Set(aliases.flatMap((key) => [...(byAlias.get(key) ?? [])]));
        if (matches.size === 1) {
          const [candidate] = matches;
          if (!localOwners?.has(candidate) && entityKind(entities[candidate]) === entry.kind) target = candidate;
        }
        // An unqualified mention between appearances of namesakes cannot identify one of them.
        if (target === undefined && !passageNamesakes.get(passage.id)?.has(primary) && (aliases.length === 0 || matches.size > 0)) continue;
      }
      const own = ownWords(entry.name);
      // A title before the one word ("Mr. Drake") marks a family name, which the namesake seen last does not settle.
      const titled = either && nameKey(entry.name).split(' ').length > own.length;
      if (!shared && own.length === 1 && entry.kind === 'character') {
        const specific = new Set(
          entry.aliases.flatMap((alias) => {
            const id = byName.get(matchKey(alias));
            return id !== undefined && ownWords(alias).length >= 2 && ownWords(alias).includes(own[0]) ? [id] : [];
          }),
        );
        const people = [...(firstNames.get(own[0]) ?? [])].sort((a, b) => a - b);
        const recent = people.filter((id) => lastSeen.get(id)?.chapter === passage.chapter);
        if (specific.size === 1) target = [...specific][0];
        else if (!titled && new Set(people.map((id) => familyPart(ownWords(entities[id].name), own[0], either))).size >= 2 && recent.length > 0) {
          target = recent.reduce((best, id) => (lastSeen.get(id)!.index > lastSeen.get(best)!.index ? id : best));
        }
      }
      if (!shared && target === undefined) {
        const hits = new Set(entry.aliases.flatMap((alias) => (byName.has(matchKey(alias)) ? [byName.get(matchKey(alias))!] : [])));
        for (const id of byAlias.get(matchKey(entry.name)) ?? []) hits.add(id);
        target = hits.size === 1 ? [...hits][0] : undefined;
        if (target !== undefined && entry.kind === 'character' && own.length >= 2) {
          const theirs = ownWords(entities[target].name);
          if (namesConflict(own, theirs.length > 0 ? theirs : own)) target = undefined;
        }
      }
      if (!shared && target === undefined && entry.kind === 'group')
        target = houseOf(matchKey(entry.name), byName, byAlias, groupOnly, lexicon.houseWords);
      if (target === undefined) {
        target = entities.length;
        entities.push({ id: target, name: entry.name, first: passage.id, names: new Map(), kinds: [], what: [], passages: [] });
        if (!shared) byName.set(primary, target);
      }
      if (shared) add(identified, primary, target);
      const entity = entities[target];
      // An alias written only inside a longer name ("Drake" in "Sir Francis Drake") gives no one another person's name.
      const joined = target;
      if (either) {
        all = all.filter(
          (name) =>
            name === entry.name ||
            ![...(byAlias.get(matchKey(name)) ?? [])].some((id) => id !== joined) ||
            !onlyInside(passage.text, name, cast, lexicon),
        );
      }
      const entityWords = ownWords(entity.name);
      if (entry.kind === 'character' && entityWords.length >= 2) for (const word of callingWords(entityWords, either)) add(firstNames, word, target);
      const mine = entry.kind === 'character' ? entityWords : [];
      for (const name of all) {
        const key = nameKey(name);
        const other = byName.get(matchKey(name));
        const theirs = ownWords(name);
        if (name !== entry.name && mine.length > 0) {
          const anotherPerson = other !== undefined && other !== target && person(other) && theirs.length >= 2 && namesConflict(mine, theirs);
          const sharers = [...(firstNames.get(theirs[0]) ?? [])].filter((id) => id !== target);
          const anotherFirstName =
            key.split(' ').length === 1 &&
            theirs.length > 0 &&
            !mine.includes(theirs[0]) &&
            sharers.length > 0 &&
            sharers.every((id) => namesConflict(mine, ownWords(entities[id].name)));
          // A one-word name a person already goes by alone ("Drake") stays theirs, even when it is also this entry's surname.
          const anotherPersonsWord =
            either && other !== undefined && other !== target && person(other) && theirs.length === 1 && ownWords(entities[other].name).length === 1;
          if (anotherPerson || anotherFirstName || anotherPersonsWord) continue;
        }
        const match = matchKey(name);
        if (!entity.names.has(match)) {
          const at = entry.at[name];
          // Found only with an ending that changes the name ("Boká" in "Bokát"): show the name, not the printed stem.
          const shown = at.text.replace(/’/g, "'") === name.replace(/’/g, "'") ? at.text : name;
          entity.names.set(match, { key, text: shown, at });
          if (!sharedNames.has(match)) add(byAlias, match, target);
        }
      }
      lastSeen.set(target, { chapter: passage.chapter, index });
      for (const name of [...all, written]) {
        if (!sharedNames.has(matchKey(name))) placed[nameKey(name)] ??= target;
      }
      const narrator = result.narrator;
      if (
        narrator &&
        (lexicon.canonicalNameMatches
          ? all.some((name) => !sharedNames.has(matchKey(name)) && matchKey(name) === matchKey(narrator))
          : narrator === entry.name || narrator === written)
      ) {
        entity.narrated = (entity.narrated ?? 0) + 1;
      }
      entity.kinds.push({ passage: passage.id, kind: entry.kind });
      entity.what.push({ passage: passage.id, text: entry.what });
      if (entity.passages.at(-1) !== passage.id) entity.passages.push(passage.id);
    }
  });

  return {
    entities: entities.map((entity) => ({ ...entity, names: [...entity.names.values()] })),
    placement,
  };
}

/**
 * Gives an entry the model named with a case ending ("Kunt", "Keletről") the bare name the book uses
 * elsewhere ("Kun", "Kelet"). People only fold into people, and other kinds into other kinds.
 */
function withBareNames(names: ReadonlyMap<string, StoryNamesResult>, lexicon: StoryLexicon): ReadonlyMap<string, StoryNamesResult> {
  const people = new Set<string>();
  const things = new Set<string>();
  // A passage that lists a name and its stem as two entries ("Bernadet" and "Bernadett") means two names, not an ending.
  const distinct = new Set<string>();
  const person = (entry: StoryNameEntry) => entry.kind === 'character';
  for (const result of names.values()) {
    for (const entry of result.entries) {
      (person(entry) ? people : things).add(nameKey(entry.name));
      const stems = lexicon.caseStems(entry.name).map(nameKey);
      if (result.entries.some((other) => person(other) === person(entry) && stems.includes(nameKey(other.name)))) distinct.add(nameKey(entry.name));
    }
  }
  const bareName = (entry: StoryNameEntry) => {
    if (distinct.has(nameKey(entry.name))) return null;
    const known = person(entry) ? people : things;
    const stems = lexicon.caseStems(entry.name).filter((stem) => known.has(nameKey(stem)));
    return stems.length === 1 ? stems[0] : null;
  };
  return new Map(
    [...names].map(([passage, result]) => [
      passage,
      {
        ...result,
        entries: result.entries.map((entry) => {
          const stem = bareName(entry);
          if (stem === null) return entry;
          return {
            ...entry,
            name: stem,
            aliases: entry.aliases.filter((alias) => nameKey(alias) !== nameKey(stem)),
            at: { ...entry.at, [stem]: entry.at[stem] ?? entry.at[entry.name] },
          };
        }),
      },
    ]),
  );
}

/**
 * The group a "House X" entry belongs with ("X" or "Xs"), or the house a one-word group entry
 * belongs with, when both are groups.
 */
function houseOf(
  key: string,
  byName: ReadonlyMap<string, number>,
  byAlias: ReadonlyMap<string, ReadonlySet<number>>,
  isGroup: (id: number) => boolean,
  houseWords: readonly string[],
): number | undefined {
  const words = key.split(' ');
  const named = (name: string) => {
    const ids = new Set([...(byName.has(name) ? [byName.get(name)!] : []), ...(byAlias.get(name) ?? [])]);
    const groups = [...ids].filter(isGroup);
    return groups.length === 1 ? groups[0] : undefined;
  };
  const first = (find: (house: string) => number | undefined) =>
    houseWords.reduce<number | undefined>((found, house) => found ?? find(house), undefined);
  if (words.length === 2 && houseWords.includes(words[0])) return named(words[1]) ?? named(`${words[1]}s`);
  if (words.length === 1 && !houseWords.includes(words[0])) {
    return first((house) => named(`${house} ${words[0]}`) ?? (words[0].endsWith('s') ? named(`${house} ${words[0].slice(0, -1)}`) : undefined));
  }
  return undefined;
}

function add<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(value);
}

/** `merge`: code only, one unit for the book. */
export function mergeAiStep(): AiStep<StoryGuideSubject> {
  return {
    id: 'merge',
    version: 5,
    slot: null,
    dependsOn: ['text', 'names'],
    units: () => [{ id: 'book' }],
    fingerprint: (ctx) => (storyLexicon(ctx.subject.text.language).canonicalNameMatches ? hashOf('merge', 'fr-validation-3') : hashOf('merge')),
    run: (ctx) => Promise.resolve(mergeNames(textResult(ctx).passages, namesResults(ctx), storyLexicon(ctx.subject.text.language))),
  };
}

/** Whether the text holds a name only inside the longer names of its cast: "Drake" in "Sir Francis Drake" and "Mr. Drake". */
function onlyInside(text: string, name: string, cast: readonly string[], lexicon: StoryLexicon): boolean {
  const plain = name.replace(/’/g, "'");
  const within = namePattern(plain, null, 'u');
  let masked = text.replace(/’/g, "'");
  for (const longer of cast) {
    const other = longer.replace(/’/g, "'");
    if (other.length > plain.length && within.test(other))
      masked = masked.replace(namePattern(other, lexicon.nameInflection), (found) => ' '.repeat(found.length));
  }
  return !namePattern(plain, lexicon.nameInflection, 'u').test(masked);
}
