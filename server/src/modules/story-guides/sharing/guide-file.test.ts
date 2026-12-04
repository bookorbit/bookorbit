import { readFileSync } from 'fs';
import { join } from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import Fastify from 'fastify';
import type { StoryGuideFixKind, StoryGuidePayloadV1 } from '@bookorbit/types';

import { applyStoryGuideFixes } from '../fixes/apply-fixes';
import { guideBody } from '../print/guide-body';
import { seeded } from '../print/print.testing';
import type { GuideFileFix, GuideFileJson } from './guide-file';
import { GuideFileError, readGuideFile } from './guide-file-reader';
import { FIRST_GUIDE_FILE, placeFile, PUBLIC_DOMAIN_BOOK, publicDomainFile, publicDomainJson } from './guide-file.testing';
import { guideFileJson, packGuideFile, type GuideFileInput } from './guide-file-writer';
import { importedFixes, importedGuide } from './imported-guide';

type Fix = GuideFileInput['fixes'][number];

let count = 0;
const fix = (kind: StoryGuideFixKind, target: string, data: Record<string, unknown>, from: number | null = null): Fix => ({
  id: `5b0b1c9e-3a56-4d0b-9a40-${String(++count).padStart(12, '0')}`,
  kind,
  target: { key: target, names: [target] },
  data,
  fromSection: from,
  fromOffset: from === null ? null : 0,
});
const read = (json: unknown) => readGuideFile(Buffer.from(JSON.stringify(json)));
const reasonOf = async (bytes: Buffer) => {
  try {
    await readGuideFile(bytes);
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(GuideFileError);
    return (error as GuideFileError).reason;
  }
};

/** What a file becomes on the text it was made from. */
async function backOnItsText(json: GuideFileJson): Promise<{ guide: StoryGuidePayloadV1; fixes: ReturnType<typeof importedFixes> }> {
  const { guide, text, sections } = await publicDomainFile();
  const file = await read(json);
  const placed = placeFile(file, text);
  expect(placed.fit).toMatchObject({ verdict: 'accept', located: 1, placed: { late: 0, lost: 0 } });
  return {
    guide: importedGuide(file, placed.body!, { textKey: guide.textKey, sections }),
    fixes: importedFixes(
      file.fixes,
      placed.anchors!,
      sections.map((section) => section.s),
      { at: new Date('2026-12-02T10:00:00.000Z'), userId: 7 },
    ),
  };
}

describe('a guide written to a file and read again', () => {
  it('is the same guide on the same text, anchor for anchor', async () => {
    const { guide } = await publicDomainFile();
    const back = await backOnItsText(await publicDomainJson());
    expect(guideBody(back.guide)).toEqual(guideBody(guide));
    expect(back.guide).toEqual({ ...guide, builtAt: '2026-11-09T12:00:00.000Z' });
  });

  it('gives the same bytes every time, with a header that names no system', async () => {
    const { input } = await publicDomainFile();
    const [one, two] = [await packGuideFile(guideFileJson(input)), await packGuideFile(guideFileJson(input))];
    expect(one.equals(two)).toBe(true);
    expect(one.subarray(0, 10)).toEqual(Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 2, 255]));
    expect(await readGuideFile(one)).toEqual(await read(guideFileJson(input)));
  });

  it('still reads the first file ever written', async () => {
    const { guide, text } = await publicDomainFile();
    const file = await readGuideFile(readFileSync(FIRST_GUIDE_FILE));
    expect(file).toMatchObject({ exportedOn: '2026-12-02', app: { name: 'bookorbit', version: '3.13.0' }, book: PUBLIC_DOMAIN_BOOK, dropped: 0 });
    expect(placeFile(file, text).body).toEqual(guideBody(guide));
    expect(file.fixes.map(({ kind, from }) => [kind, typeof from])).toEqual([
      ['rename', 'object'],
      ['line', 'number'],
    ]);
  });

  it('fits its published schema', async () => {
    const schema = JSON.parse(readFileSync(join(__dirname, '../../../../../docs/story-guide-file.schema.json'), 'utf8')) as Record<string, unknown>;
    delete schema.$schema;
    const app = Fastify({ ajv: { customOptions: { coerceTypes: false, removeAdditional: false, useDefaults: false } }, bodyLimit: 1e8 });
    app.post('/', { schema: { body: schema } }, () => ({ ok: true }));
    const check = async (json: unknown) =>
      (await app.inject({ method: 'POST', url: '/', payload: json as object })).json<{ ok?: true; message?: string }>();
    const { guide } = await publicDomainFile();
    const key = guide.entities[3].key;
    const json = await publicDomainJson([fix('rename', key, { name: 'X' }), fix('split', key, { name: 'X' }, guide.sections[3].s)]);
    expect(await check(json)).toEqual({ ok: true });
    expect(await check(JSON.parse(gunzipSync(readFileSync(FIRST_GUIDE_FILE)).toString('utf8')))).toEqual({ ok: true });
    expect((await check({ ...json, text: { ...json.text, fold: 2 } })).message).toContain('fold');
    expect((await check({ ...json, book: { ...json.book, words: '12' } })).message).toContain('words');
  });
});

describe('what is in a file', () => {
  /** Every string of the JSON, with where it stands. */
  const strings = (value: unknown, path = ''): [string, string][] => {
    if (typeof value === 'string') return [[path, value]];
    if (Array.isArray(value)) return value.flatMap((item) => strings(item, `${path}[]`));
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => strings(item, path ? `${path}.${key}` : key));
    return [];
  };
  const fields = (value: unknown, path = ''): string[] => {
    if (Array.isArray(value)) return value.flatMap((item) => fields(item, `${path}[]`));
    if (value && typeof value === 'object')
      return Object.entries(value).flatMap(([key, item]) => [`${path}.${key}`, ...fields(item, `${path}.${key}`)]);
    return [];
  };

  it('has no words of the book but its names and chapter titles', async () => {
    const { text, guide } = await publicDomainFile();
    const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const runs = new Set<string>();
    for (const section of text.sections) {
      const all = words(section.raw);
      for (let at = 0; at + 6 <= all.length; at++) runs.add(all.slice(at, at + 6).join(' '));
    }
    const json = await publicDomainJson();
    for (const [path, value] of strings(json)) {
      if (path === 'text.chapters[].title') continue;
      const own = words(value);
      for (let at = 0; at + 6 <= own.length; at++) expect(runs.has(own.slice(at, at + 6).join(' ')), `${path}: ${value}`).toBe(false);
    }
    // Every quote of the guide is a place now, and the packed parts spell nothing either.
    const packed = [json.text.marks, json.text.spots, json.text.sketch].map((part) => Buffer.from(part, 'base64').toString('latin1')).join('\n');
    for (const entity of guide.entities) if (entity.name.length > 5) expect(packed).not.toContain(entity.name);
    expect(JSON.stringify(json)).not.toContain('"q"');
  });

  it('has these fields and no others, so nothing of the server gets into it', async () => {
    const { guide, input } = await publicDomainFile();
    const secret = 'do-not-share';
    const marked = <T extends object>(value: T): T => ({ ...value, secret, accountId: 4711, path: `/${secret}` });
    const payload = {
      ...marked(guide),
      entities: guide.entities.map((entity) => marked({ ...entity, names: entity.names.map(marked), lines: entity.lines.map(marked) })),
      ties: guide.ties.map(marked),
      summaries: guide.summaries!.map(marked),
    };
    const key = guide.entities[3].key;
    const json = guideFileJson({
      ...input,
      payload,
      print: marked(input.print),
      book: marked(input.book),
      fixes: [
        { ...marked(fix('rename', key, { name: 'X', secret })), updatedBy: 4711, madeAt: new Date(), target: marked({ key, names: ['X'] }) } as Fix,
      ],
    });
    const text = JSON.stringify(json);
    expect(text).not.toContain(secret);
    expect(text).not.toContain('4711');
    expect(text).not.toContain(guide.textKey);
    expect(text).not.toMatch(/\d{2}:\d{2}/);
    expect([...new Set(fields(json))].sort().join(' ')).toMatchInlineSnapshot(
      `".app .app.name .app.version .book .book.authors .book.isbns .book.language .book.letters .book.series .book.series.index .book.series.name .book.title .book.words .exportedOn .fixes .fixes[].data .fixes[].data.name .fixes[].from .fixes[].id .fixes[].kind .fixes[].target .fixes[].target.key .fixes[].target.names .format .guide .guide.builtOn .guide.coverage .guide.entities .guide.entities[].joins .guide.entities[].joins[].at .guide.entities[].joins[].key .guide.entities[].joins[].lines .guide.entities[].joins[].lines[].text .guide.entities[].joins[].lines[].through .guide.entities[].joins[].name .guide.entities[].joins[].names .guide.entities[].joins[].names[].at .guide.entities[].joins[].names[].text .guide.entities[].joins[].profiles .guide.entities[].joins[].profiles[].text .guide.entities[].joins[].profiles[].through .guide.entities[].key .guide.entities[].kind .guide.entities[].lines .guide.entities[].lines[].text .guide.entities[].lines[].through .guide.entities[].name .guide.entities[].names .guide.entities[].names[].at .guide.entities[].names[].text .guide.entities[].profiles .guide.entities[].profiles[].text .guide.entities[].profiles[].through .guide.models .guide.models.careful .guide.models.fast .guide.pipeline .guide.summaries .guide.summaries[].text .guide.summaries[].through .guide.ties .guide.ties[].a .guide.ties[].b .guide.ties[].count .guide.ties[].key .guide.ties[].label .guide.ties[].quotes .guide.ties[].type .minReader .text .text.chapters .text.chapters[].from .text.chapters[].title .text.chapters[].to .text.fold .text.marks .text.sketch .text.spots .version"`,
    );
  });
});

describe('fixes in a file', () => {
  it('keep their order, their places and what they do', async () => {
    const { guide, sections } = await publicDomainFile();
    const [b, a, c] = guide.entities.filter((entity) => entity.lines.length > 5);
    const tie = guide.ties[0];
    const own: Fix[] = [
      fix('rename', a.key, { name: 'Renamed' }),
      fix('line', b.key, { text: 'New from the start.' }, sections[0].s),
      fix('line', b.key, { text: 'Takes the place of one.', through: b.lines[3].through }),
      fix('line-hide', c.key, { through: c.lines[4].through }),
      fix('line', c.key, { text: 'After it all.' }, sections.at(-1)!.s + 1),
      fix('merge', a.key, { into: { key: c.key, names: [c.name] } }, sections[5].s),
      fix('tie-hide', tie.key, { a: [], b: [] }),
      fix('hide', guide.entities.at(-1)!.key, {}),
    ];
    const back = await backOnItsText(await publicDomainJson(own));
    const rows = back.fixes;
    expect(rows.map(({ id, kind, target, data, fromSection, fromOffset }) => ({ id, kind, target, data, fromSection, fromOffset }))).toEqual(own);
    expect(rows.map((row) => row.madeAt.getTime())).toEqual(own.map((_, index) => Date.parse('2026-12-02T10:00:00.000Z') + index));
    expect(rows.every((row) => row.updatedBy === 7 && !row.deleted && row.clientUpdatedAt === row.madeAt)).toBe(true);
    const inputs = (list: readonly Fix[]) =>
      list.map((row) => ({ ...row, from: row.fromSection === null ? null : { s: row.fromSection, o: row.fromOffset! } }));
    const before = applyStoryGuideFixes(guide, inputs(own));
    const after = applyStoryGuideFixes({ ...back.guide, builtAt: guide.builtAt }, inputs(rows));
    expect([...before.outcomes.values()].every((outcome) => outcome.applied)).toBe(true);
    expect(after).toEqual(before);
  });

  it('never hide another line when the one they were about is gone', async () => {
    const { guide } = await publicDomainFile();
    const entity = guide.entities.find((candidate) => candidate.lines.length > 5)!;
    const gone = { s: guide.sections[3].s, o: 5, q: 'not a place' };
    const json = await publicDomainJson([
      fix('line-hide', entity.key, { through: gone }),
      fix('line', entity.key, { text: 'Kept, at the next place.', through: gone }),
    ]);
    expect(json.fixes.map(({ kind }) => kind)).toEqual(['line']);
    const [row] = (await backOnItsText(json)).fixes;
    expect(row.data.through).not.toEqual(gone);
  });

  it('show later, not earlier, where a place is not in the copy', () => {
    const base: GuideFileFix = { id: 'x', kind: 'line', target: { key: 'a', names: [] }, data: { text: 'T' }, from: 1 };
    const anchors = [{ s: 2, end: true as const }, null, { s: 5, end: true as const }, null];
    const at = (change: Partial<GuideFileFix>) => {
      const [row] = importedFixes([{ ...base, ...change }], anchors, [2, 4, 5, 8], { at: new Date(0), userId: 1 });
      return row ? { from: row.fromSection, through: row.data.through } : null;
    };
    expect(at({})).toEqual({ from: 8, through: undefined });
    expect(at({ from: 0 })).toEqual({ from: 4, through: undefined });
    expect(at({ from: 3 })).toEqual({ from: 9, through: undefined });
    expect(at({ from: 'start' })).toEqual({ from: 2, through: undefined });
    expect(at({ from: 'end' })).toEqual({ from: 9, through: undefined });
    expect(at({ from: null, data: { text: 'T', through: 1 } })).toEqual({ from: null, through: anchors[2] });
    expect(at({ from: null, data: { text: 'T', through: 3 } })).toBeNull();
    expect(at({ kind: 'line-hide', from: null, data: { through: 1 } })).toBeNull();
  });
});

describe('a file that is not quite right', () => {
  const change = async (edit: (json: GuideFileJson) => void) => {
    const json = structuredClone(await publicDomainJson());
    edit(json);
    return json;
  };
  const entities = (json: GuideFileJson) => json.guide.entities as Record<string, unknown>[];

  it.each<[string, (json: Record<string, Record<string, unknown>>) => void, string]>([
    ['another format', (json) => Object.assign(json, { format: 'something-else' }), 'not-a-guide'],
    ['no version', (json) => delete json.version, 'damaged'],
    ['a version in words', (json) => Object.assign(json, { version: '1' }), 'damaged'],
    ['a newer reader needed', (json) => Object.assign(json, { minReader: 2 }), 'newer-version'],
    ['another folding', (json) => (json.text.fold = 2), 'newer-version'],
    ['a language story guides do not have', (json) => (json.book.language = 'fi'), 'language'],
    ['no language', (json) => delete json.book.language, 'damaged'],
    ['no entities', (json) => (json.guide.entities = []), 'damaged'],
    ['entities that are a string', (json) => (json.guide.entities = 'all of them'), 'damaged'],
    ['too many entities', (json) => (json.guide.entities = Array.from({ length: 10_001 }, () => null)), 'too-large'],
    ['too many fixes', (json) => Object.assign(json, { fixes: Array.from({ length: 2_001 }, () => null) }), 'too-large'],
    ['marks that are not base64', (json) => (json.text.marks = '***'), 'damaged'],
    ['marks cut short', (json) => (json.text.marks = (json.text.marks as string).slice(0, -4)), 'damaged'],
    [
      'next to no marks',
      (json) =>
        (json.text.marks = Buffer.from((json.text.marks as string).slice(0, 80), 'base64')
          .subarray(0, 14)
          .toString('base64')),
      'damaged',
    ],
    ['a text shorter than its places', (json) => (json.book.letters = 1_000), 'damaged'],
    ['no sketch', (json) => (json.text.sketch = ''), 'damaged'],
    ['chapters outside the text', (json) => (json.text.chapters = [{ title: null, from: 5, to: 1e12 }]), 'damaged'],
    ['a day that does not exist', (json) => (json.guide.builtOn = '2026-02-30'), 'damaged'],
    ['no text', (json) => delete json.text, 'damaged'],
    ['a book that is a list', (json) => Object.assign(json, { book: [] }), 'damaged'],
  ])('says so for %s', async (_name, edit, reason) => {
    const json = await change((value) => edit(value as never));
    expect(await reasonOf(Buffer.from(JSON.stringify(json)))).toBe(reason);
  });

  it('says what it can about bytes that are no JSON', async () => {
    const { input } = await publicDomainFile();
    const good = await packGuideFile(guideFileJson(input));
    expect(await reasonOf(Buffer.alloc(0))).toBe('not-a-guide');
    expect(await reasonOf(Buffer.from('PK\u0003\u0004 a zip'))).toBe('not-a-guide');
    expect(await reasonOf(Buffer.from('{"a": 1}'))).toBe('not-a-guide');
    expect(await reasonOf(Buffer.from('{"a": '))).toBe('not-a-guide');
    expect(await reasonOf(gzipSync('[]'))).toBe('not-a-guide');
    expect(await reasonOf(good.subarray(0, 900))).toBe('damaged');
    const flipped = Buffer.from(good);
    flipped[flipped.length >> 1] ^= 0xff;
    expect(await reasonOf(flipped)).toBe('damaged');
    expect(await reasonOf(Buffer.from(JSON.stringify(guideFileJson(input)).slice(0, -50)))).toBe('damaged');
    expect(await reasonOf(Buffer.alloc(2 * 1024 * 1024 + 1))).toBe('too-large');
  });

  it('never unpacks more than a guide can be', async () => {
    const bomb = gzipSync(Buffer.alloc(300 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const before = process.memoryUsage().arrayBuffers;
    expect(await reasonOf(bomb)).toBe('too-large');
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(64 * 1024 * 1024);
  });

  it('does not fail on JSON nested without an end', async () => {
    const deep = `{"format":"bookorbit-story-guide","book":${'['.repeat(200_000)}${']'.repeat(200_000)}}`;
    expect(['damaged', 'not-a-guide']).toContain(await reasonOf(Buffer.from(deep)));
  });

  it('leaves out single items that make no sense, and no more than a few', async () => {
    const one = await change((json) => {
      entities(json)[0].names = [{ text: 'Fine', at: 0 }, { text: '', at: 0 }, { text: 'Nowhere', at: 9_999_999 }, 'a string'];
      json.guide.ties.push({ key: 'nobody|friend_of|no-one', a: 'nobody', type: 'friend_of', b: 'no-one', label: 'Friends', quotes: [0], count: 1 });
    });
    const file = await read(one);
    expect(file.dropped).toBe(4);
    expect(file.guide.body.entities[0].names).toEqual([{ text: 'Fine', at: 0 }]);
    const many = await change((json) => {
      for (const entity of entities(json)) entity.lines = [{ through: -1, text: 'No place' }];
    });
    expect(await reasonOf(Buffer.from(JSON.stringify(many)))).toBe('damaged');
  });

  it('takes over nothing it was not asked for, and cleans the text', async () => {
    const json = await change((value) => {
      Object.assign(value, { extra: true });
      entities(value)[0] = JSON.parse(
        `{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}, "key": "one", "name": "A\\u0000 \\u202eB\\ud800", "kind": "character", "names": [{"text": "One", "at": 3, "html": "<b>"}], "joins": [], "lines": [{"through": 9, "text": "Later"}, {"through": 2, "text": "Earlier", "by": 7}], "fixed": true}`,
      ) as Record<string, unknown>;
    });
    const file = await read(json);
    expect(file).not.toHaveProperty('extra');
    expect(file.guide.body.entities[0]).toEqual({
      key: 'one',
      name: 'A   B',
      kind: 'character',
      names: [{ text: 'One', at: 3 }],
      joins: [],
      lines: [
        { through: 2, text: 'Earlier' },
        { through: 9, text: 'Later' },
      ],
      fixed: false,
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('reads a later version that says this one understands it, and kinds it does not know', async () => {
    const json = await change((value) => {
      value.version = 7;
      entities(value)[0].kind = 'starship';
    });
    expect((await read(json)).guide.body.entities[0].kind).toBe('starship');
  });
});

describe('10,000 damaged files', () => {
  const VALUES: unknown[] = [
    null,
    true,
    0,
    -1,
    1.5,
    1e308,
    2 ** 53,
    '',
    'x',
    '\u0000',
    '\ud800',
    'a|b',
    'x'.repeat(5_000),
    [],
    {},
    [[]],
    { length: 3 },
    '2026-12-02',
    '__proto__',
  ];

  it('each give a reason or a guide that can be used, and never anything else', async () => {
    const whole = await publicDomainJson();
    const { guide, text, sections } = await publicDomainFile();
    const known = guide.entities[0].key;
    // Small enough to read ten thousand times, with something of everything in it.
    const small: GuideFileJson = structuredClone({
      ...whole,
      guide: {
        ...whole.guide,
        entities: whole.guide.entities.slice(0, 12),
        ties: whole.guide.ties.filter((tie) => {
          const keys = new Set(whole.guide.entities.slice(0, 12).map((entity) => (entity as { key: string }).key));
          return keys.has((tie as { a: string }).a) && keys.has((tie as { b: string }).b);
        }),
        summaries: whole.guide.summaries!.slice(0, 3),
      },
      text: { ...whole.text, chapters: whole.text.chapters.slice(0, 3) },
      fixes: [
        { id: '5b0b1c9e-3a56-4d0b-9a40-6a1b4d1f2c01', kind: 'rename', target: { key: known, names: ['A'] }, data: { name: 'B' }, from: null },
        { id: '5b0b1c9e-3a56-4d0b-9a40-6a1b4d1f2c02', kind: 'line', target: { key: known, names: ['A'] }, data: { text: 'B', through: 4 }, from: 3 },
      ],
    });
    const random = seeded(20261202);
    const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)];
    const nodes = (value: unknown): (Record<string, unknown> | unknown[])[] =>
      value && typeof value === 'object' ? [value as Record<string, unknown>, ...Object.values(value).flatMap(nodes)] : [];

    const damage = (json: GuideFileJson): void => {
      const node = pick(nodes(json));
      const keys = Object.keys(node);
      const key = pick(keys) ?? 'new';
      const holder = node as Record<string, unknown>;
      const value = holder[key];
      const kind = Math.floor(random() * 6);
      if (kind === 0) delete holder[key];
      else if (kind === 1) holder[key] = pick(VALUES);
      else if (kind === 2 && typeof value === 'string')
        holder[key] =
          value.slice(0, Math.floor(random() * value.length)) + pick(['', 'A', '=', '‮', '/']) + value.slice(Math.floor(random() * value.length));
      else if (kind === 3 && typeof value === 'number') holder[key] = value + pick([-1, 1, 100, -1e6, 1e6, 0.5]);
      else if (kind === 4 && Array.isArray(node))
        node.push(structuredClone(pick(node)), ...(random() < 0.1 ? Array.from({ length: 300 }, () => structuredClone(node[0])) : []));
      else holder[pick(keys) ?? 'new'] = structuredClone(value) ?? pick(VALUES);
    };

    const reasons = new Map<string, number>();
    for (let round = 0; round < 10_000; round++) {
      const json = structuredClone(small);
      for (let times = 1 + Math.floor(random() * 3); times > 0; times--) damage(json);
      let bytes = Buffer.from(JSON.stringify(json));
      if (round % 20 === 0) {
        bytes = gzipSync(bytes);
        for (let times = Math.floor(random() * 3); times > 0; times--) bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256);
        if (random() < 0.2) bytes = bytes.subarray(0, Math.floor(random() * bytes.length));
      }
      let outcome: string;
      try {
        const file = await readGuideFile(bytes);
        outcome = 'read';
        const { body } = file.guide;
        const spots = [
          ...body.entities.flatMap((entity) =>
            [entity, ...entity.joins].flatMap((entry) => [
              ...entry.names.map((name) => name.at),
              ...entry.lines.map((line) => line.through),
              ...(entry.profiles ?? []).map((line) => line.through),
            ]),
          ),
          ...body.ties.flatMap((tie) => [tie.at, ...tie.quotes]),
          ...(body.summaries ?? []).map((line) => line.through),
        ];
        if (!spots.every((spot) => Number.isInteger(spot) && spot >= 0 && spot < file.spots)) throw new Error('a place that is none');
        const keys = body.entities.flatMap((entity) => [entity.key, ...entity.joins.map((join) => join.key)]);
        if (new Set(keys).size !== keys.length) throw new Error('two entries with one key');
        if (!body.ties.every((tie) => keys.includes(tie.a) && keys.includes(tie.b))) throw new Error('a tie to nobody');
        // PostgreSQL takes it as it is.
        if (/\\u0000|\\ud[89a-f]/i.test(JSON.stringify(file.guide) + JSON.stringify(file.fixes) + JSON.stringify(file.book)))
          throw new Error('text that cannot be stored');
        if (round % 100 === 1) {
          const placed = placeFile(file, text);
          if (placed.body)
            applyStoryGuideFixes(
              importedGuide(file, placed.body, { textKey: guide.textKey, sections }),
              importedFixes(
                file.fixes,
                placed.anchors!,
                sections.map((section) => section.s),
                { at: new Date(0), userId: 1 },
              ).map((row) => ({ ...row, from: null })),
            );
        }
      } catch (error) {
        if (!(error instanceof GuideFileError)) throw new Error(`round ${round}: ${String(error)}`, { cause: error });
        outcome = error.reason;
      }
      reasons.set(outcome, (reasons.get(outcome) ?? 0) + 1);
    }
    expect([...reasons.keys()].sort()).toEqual(
      ['damaged', 'language', 'newer-version', 'not-a-guide', 'read', 'too-large'].filter((reason) => reasons.has(reason)).sort(),
    );
    expect(reasons.get('read')).toBeGreaterThan(1_000);
    expect(reasons.get('damaged')).toBeGreaterThan(500);
  }, 120_000);
});
