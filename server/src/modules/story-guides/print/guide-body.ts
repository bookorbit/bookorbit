import type {
  StoryGuideAnchor,
  StoryGuideEntity,
  StoryGuideJoin,
  StoryGuideLine,
  StoryGuideName,
  StoryGuidePayloadV1,
  StoryGuideTie,
} from '@bookorbit/types';

/** A guide's content with its anchors written as `A`: places in a text, or places in a list of spots. */
export interface GuideBody<A> {
  entities: GuideEntity<A>[];
  ties: GuideTie<A>[];
  summaries?: GuideLine<A>[];
}

export type GuideName<A> = Omit<StoryGuideName, 'at'> & { at: A };
export type GuideLine<A> = Omit<StoryGuideLine, 'through'> & { through: A };
export type GuideJoin<A> = Omit<StoryGuideJoin, 'names' | 'lines' | 'profiles' | 'at'> & GuideEntryLists<A> & { at: A };
export type GuideEntity<A> = Omit<StoryGuideEntity, 'names' | 'joins' | 'lines' | 'profiles'> & GuideEntryLists<A> & { joins: GuideJoin<A>[] };
export type GuideTie<A> = Omit<StoryGuideTie, 'at' | 'quotes'> & { at: A; quotes: A[] };

interface GuideEntryLists<A> {
  names: GuideName<A>[];
  lines: GuideLine<A>[];
  profiles?: GuideLine<A>[];
}

/** What a guide lost because its place could not be given. */
export interface GuideLosses {
  entries: number;
  names: number;
  /** Lines and profiles. */
  lines: number;
  ties: number;
  summaries: number;
}

export function guideBody(payload: StoryGuidePayloadV1): GuideBody<StoryGuideAnchor> {
  return { entities: payload.entities, ties: payload.ties, ...(payload.summaries ? { summaries: payload.summaries } : {}) };
}

/**
 * A guide with every anchor given anew, in new objects. An anchor that comes back null takes with it
 * everything that hangs on it: a name, a line, a quote, an entry without names, a tie without quotes
 * or with a side that is gone. Lines that end at the same place are one line, the last of them.
 */
export function mapGuideBody<A, B>(
  body: GuideBody<A>,
  place: (anchor: A) => B | null,
  same: (a: B, b: B) => boolean,
): { body: GuideBody<B>; losses: GuideLosses } {
  const losses: GuideLosses = { entries: 0, names: 0, lines: 0, ties: 0, summaries: 0 };

  const names = (list: readonly GuideName<A>[]): GuideName<B>[] =>
    list.flatMap((name) => {
      const at = place(name.at);
      if (at !== null) return [{ text: name.text, at }];
      losses.names++;
      return [];
    });
  const lines = (list: readonly GuideLine<A>[], kind: 'lines' | 'summaries'): GuideLine<B>[] => {
    const placed: GuideLine<B>[] = [];
    for (const line of list) {
      const through = place(line.through);
      const previous = placed[placed.length - 1];
      if (through === null) losses[kind]++;
      else if (previous && same(previous.through, through)) previous.text = line.text;
      else placed.push({ through, text: line.text });
    }
    return placed;
  };
  const lists = (entry: GuideEntryLists<A>): GuideEntryLists<B> => ({
    names: names(entry.names),
    lines: lines(entry.lines, 'lines'),
    ...(entry.profiles ? { profiles: lines(entry.profiles, 'lines') } : {}),
  });

  const keys = new Set<string>();
  const entities: GuideEntity<B>[] = [];
  for (const entity of body.entities) {
    const own = lists(entity);
    if (own.names.length === 0) {
      losses.entries += 1 + entity.joins.length;
      continue;
    }
    const joins: GuideJoin<B>[] = [];
    for (const join of entity.joins) {
      const at = place(join.at);
      const joined = lists(join);
      if (at === null || joined.names.length === 0) {
        losses.entries++;
        continue;
      }
      keys.add(join.key);
      joins.push({ key: join.key, name: join.name, ...joined, at });
    }
    keys.add(entity.key);
    const { names: entityNames, ...rest } = own;
    entities.push({ key: entity.key, name: entity.name, kind: entity.kind, names: entityNames, joins, ...rest, fixed: entity.fixed });
  }

  const ties: GuideTie<B>[] = [];
  for (const tie of body.ties) {
    const quotes = tie.quotes.map(place).filter((quote): quote is B => quote !== null);
    if (quotes.length === 0 || !keys.has(tie.a) || !keys.has(tie.b)) {
      losses.ties++;
      continue;
    }
    const count = Math.max(quotes.length, tie.count - (tie.quotes.length - quotes.length));
    ties.push({ key: tie.key, a: tie.a, type: tie.type, b: tie.b, label: tie.label, at: quotes[0], quotes, count, fixed: tie.fixed });
  }

  const summaries = body.summaries ? { summaries: lines(body.summaries, 'summaries') } : {};
  return { body: { entities, ties, ...summaries }, losses };
}
