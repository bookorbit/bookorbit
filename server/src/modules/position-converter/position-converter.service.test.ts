import { parseChapterDocument } from './position-converter.core';
import { PositionConverterService } from './position-converter.service';

const STORYTELLER_CHAPTER = parseChapterDocument(`
  <html xmlns="http://www.w3.org/1999/xhtml">
    <body><p><span id="sentence-1">The first sentence.</span> <span id="sentence-2">The second sentence.</span></p></body>
  </html>
`);

const SOURCE_CHAPTER = parseChapterDocument(`
  <html xmlns="http://www.w3.org/1999/xhtml">
    <body><p>The first sentence. The second sentence.</p></body>
  </html>
`);

const DIFFERENT_CHAPTER = parseChapterDocument(`
  <html xmlns="http://www.w3.org/1999/xhtml">
    <body><p>This is a different edition.</p></body>
  </html>
`);

const DIFFERENT_ANCHORED_CHAPTER = parseChapterDocument(`
  <html xmlns="http://www.w3.org/1999/xhtml">
    <body><p><span id="sentence-1">Unrelated text with a reused identifier.</span></p></body>
  </html>
`);

function makeService(chapters: Record<number, ReturnType<typeof parseChapterDocument>>) {
  const epubDom = {
    getChapter: vi.fn((bookFileId: number) => Promise.resolve(chapters[bookFileId] ?? null)),
    getSpineHrefs: vi.fn(() => Promise.resolve(['chapter.xhtml'])),
  };
  return { service: new PositionConverterService(epubDom as never), epubDom };
}

describe('PositionConverterService cross-edition read-aloud positions', () => {
  it('maps an interior dogear offset between equivalent chapters with different spans', async () => {
    const { service } = makeService({ 1: SOURCE_CHAPTER, 2: STORYTELLER_CHAPTER });
    const source = await service.xpointerPointToCfi({ bookFileId: 1, pos: '/body/DocFragment[1]/body/p/text().22' });
    const mapped = await service.cfiPointToXpointer({ bookFileId: 2, sourceBookFileId: 1, cfi: source.cfi! });

    expect(mapped).toEqual(expect.objectContaining({ status: 'repaired', chapterIndex: 0, pos0: expect.stringContaining('/span[2]/text().') }));
    const targetCfi = await service.xpointerPointToCfi({ bookFileId: 2, pos: mapped.pos0! });
    const roundTrip = await service.cfiPointToXpointer({ bookFileId: 1, sourceBookFileId: 2, cfi: targetCfi.cfi! });
    expect(roundTrip.pos0).toBe('/body/DocFragment[1]/body/p/text().22');
  });

  it('keeps a dogear unresolved when the destination chapter text differs', async () => {
    const { service } = makeService({ 1: SOURCE_CHAPTER, 2: DIFFERENT_CHAPTER });

    await expect(service.cfiPointToXpointer({ bookFileId: 2, sourceBookFileId: 1, cfi: 'epubcfi(/6/2!/4/2/1:22)' })).resolves.toEqual({
      status: 'failed',
      reason: 'chapter_text_mismatch',
      chapterIndex: 0,
    });
  });

  it('resolves a Storyteller fragment directly in the Storyteller EPUB', async () => {
    const { service } = makeService({ 1: STORYTELLER_CHAPTER });

    await expect(service.fragmentToPositions({ bookFileId: 1, chapterIndex: 0, fragment: 'sentence-2' })).resolves.toEqual(
      expect.objectContaining({ status: 'exact', chapterIndex: 0, cfi: expect.any(String), koreaderProgress: expect.any(String) }),
    );
  });

  it('maps a Storyteller fragment into an anchor-free source EPUB with identical chapter text', async () => {
    const { service } = makeService({ 1: STORYTELLER_CHAPTER, 2: SOURCE_CHAPTER });

    await expect(service.fragmentToPositions({ bookFileId: 2, sourceBookFileId: 1, chapterIndex: 0, fragment: 'sentence-2' })).resolves.toEqual(
      expect.objectContaining({ status: 'repaired', chapterIndex: 0, cfi: expect.any(String), koreaderProgress: expect.any(String) }),
    );
  });

  it('maps an anchor-free source EPUB position back to the nearest Storyteller fragment', async () => {
    const { service } = makeService({ 1: STORYTELLER_CHAPTER, 2: SOURCE_CHAPTER });
    const mapped = await service.fragmentToPositions({ bookFileId: 2, sourceBookFileId: 1, chapterIndex: 0, fragment: 'sentence-2' });
    expect(mapped.status).toBe('repaired');

    await expect(
      service.nearestFragmentForPosition({
        bookFileId: 2,
        sourceBookFileId: 1,
        cfi: mapped.cfi,
        candidates: [
          { chapterIndex: 0, fragment: 'sentence-1' },
          { chapterIndex: 0, fragment: 'sentence-2' },
        ],
      }),
    ).resolves.toEqual({ status: 'repaired', fragment: 'sentence-2', chapterIndex: 0 });
  });

  it('refuses to map a Storyteller fragment into a different chapter text', async () => {
    const { service } = makeService({ 1: STORYTELLER_CHAPTER, 3: DIFFERENT_CHAPTER });

    await expect(service.fragmentToPositions({ bookFileId: 3, sourceBookFileId: 1, chapterIndex: 0, fragment: 'sentence-1' })).resolves.toEqual({
      status: 'failed',
      reason: 'chapter_text_mismatch',
      chapterIndex: 0,
    });
  });

  it('refuses coincidentally matching fragment ids when the chapter text differs', async () => {
    const { service } = makeService({ 1: STORYTELLER_CHAPTER, 4: DIFFERENT_ANCHORED_CHAPTER });

    await expect(service.fragmentToPositions({ bookFileId: 4, sourceBookFileId: 1, chapterIndex: 0, fragment: 'sentence-1' })).resolves.toEqual({
      status: 'failed',
      reason: 'chapter_text_mismatch',
      chapterIndex: 0,
    });

    const local = await service.fragmentToPositions({ bookFileId: 4, chapterIndex: 0, fragment: 'sentence-1' });
    expect(local.status).toBe('exact');
    await expect(
      service.nearestFragmentForPosition({
        bookFileId: 4,
        sourceBookFileId: 1,
        cfi: local.cfi,
        candidates: [{ chapterIndex: 0, fragment: 'sentence-1' }],
      }),
    ).resolves.toEqual({ status: 'failed', reason: 'chapter_text_mismatch', chapterIndex: 0 });
  });
});

describe('PositionConverterService copies with a different number of pages', () => {
  const plain = (text: string) => parseChapterDocument(`<html><head><title>T</title></head><body><p>${text}</p></body></html>`);
  const marked = (id: string, first: string, second: string) =>
    parseChapterDocument(
      `<html><head><title>T</title></head><body><p><span id="${id}-1">${first}</span> <span id="${id}-2">${second}</span></p></body></html>`,
    );
  // The read-along gained a page for narration with no text of its own, as Storyteller's aligner adds one.
  const BOOKS: Record<number, { hrefs: string[]; chapters: Array<ReturnType<typeof parseChapterDocument>> }> = {
    1: {
      hrefs: ['text/cover.xhtml', 'text/one.xhtml', 'text/two.xhtml', 'text/notes.xhtml'],
      chapters: [plain('Cover'), plain('One starts. One ends.'), plain('Two starts. Two ends.'), plain('Notes')],
    },
    2: {
      hrefs: ['text/cover.xhtml', 'text/audio-1.xhtml', 'text/one.xhtml', 'text/two.xhtml', 'text/notes.xhtml'],
      chapters: [
        plain('Cover'),
        plain('Narration'),
        marked('one', 'One starts.', 'One ends.'),
        marked('two', 'Two starts.', 'Two ends.'),
        plain('Notes'),
      ],
    },
  };
  const epubDom = {
    getSpineHrefs: vi.fn((id: number) => Promise.resolve(BOOKS[id]?.hrefs ?? null)),
    getChapter: vi.fn((id: number, index: number) => Promise.resolve(BOOKS[id]?.chapters[index] ?? null)),
    getFileVersion: vi.fn(),
  };
  const service = new PositionConverterService(epubDom as never);
  const candidates = [
    { chapterIndex: 2, fragment: 'one-1' },
    { chapterIndex: 2, fragment: 'one-2' },
    { chapterIndex: 3, fragment: 'two-1' },
    { chapterIndex: 3, fragment: 'two-2' },
  ];

  it('places a read-along sentence in the chapter of the same name, at its own index', async () => {
    const placed = await service.fragmentToPositions({ bookFileId: 1, sourceBookFileId: 2, chapterIndex: 3, fragment: 'two-2' });
    expect(placed).toMatchObject({ status: 'repaired', chapterIndex: 2, koreaderProgress: '/body/DocFragment[3]/body/p/text().12' });
    expect(placed.cfi).toMatch(/^epubcfi\(\/6\/6!/);
  });

  it('finds the read-along sentence for a place in the plain EPUB', async () => {
    const xpointer = '/body/DocFragment[3]/body/p/text().14';
    await expect(service.nearestFragmentForPosition({ bookFileId: 1, sourceBookFileId: 2, xpointer, candidates })).resolves.toEqual({
      status: 'repaired',
      fragment: 'two-2',
      chapterIndex: 3,
    });
  });

  it('reports a section nobody narrates by its place in the read-along', async () => {
    const xpointer = '/body/DocFragment[4]/body/p/text().1';
    await expect(service.nearestFragmentForPosition({ bookFileId: 1, sourceBookFileId: 2, xpointer, candidates })).resolves.toEqual({
      status: 'failed',
      reason: 'no_candidate_fragments',
      chapterIndex: 4,
    });
  });

  it('carries a bookmark both ways', async () => {
    const there = await service.cfiPointToXpointer({ bookFileId: 2, sourceBookFileId: 1, cfi: 'epubcfi(/6/6!/4/2/1:14)' });
    expect(there).toEqual({ status: 'repaired', pos0: '/body/DocFragment[4]/body/p/span[2]/text().2', chapterIndex: 3 });
    const cfi = (await service.xpointerPointToCfi({ bookFileId: 2, pos: there.pos0! })).cfi!;
    await expect(service.cfiPointToXpointer({ bookFileId: 1, sourceBookFileId: 2, cfi })).resolves.toEqual({
      status: 'repaired',
      pos0: '/body/DocFragment[3]/body/p/text().14',
      chapterIndex: 2,
    });
  });

  it('describes a place so another copy can be asked for it, and answers only word for word', async () => {
    const point = (await service.locateTextPoint({ bookFileId: 1, cfi: null, xpointer: '/body/DocFragment[3]/body/p/text().14' }))!;
    expect(point).toMatchObject({ href: 'text/two.xhtml', chapterIndex: 2, cp: 14 });
    await expect(service.textPointToPositions({ bookFileId: 2, point })).resolves.toMatchObject({
      koreaderProgress: '/body/DocFragment[4]/body/p/span[2]/text().2',
    });
    await expect(service.findChapterIndex(2, point)).resolves.toBe(3);
    await expect(service.textPointToPositions({ bookFileId: 2, point: { ...point, textHash: 'other' } })).resolves.toBeNull();
    await expect(service.locateTextPoint({ bookFileId: 1, cfi: null, xpointer: '/body/DocFragment[9]/body/p/text().1' })).resolves.toBeNull();
  });
});

describe('PositionConverterService reading progress points', () => {
  const chapter = (body: string) => parseChapterDocument(`<html><head><title>Position</title></head><body>${body}</body></html>`);

  it.each([
    {
      body: '<p>First paragraph.</p><p>Second paragraph.</p>',
      cfi: 'epubcfi(/6/2!/4/4/1:7)',
      pos: '/body/DocFragment[1]/body/p[2]/text().7',
      index: 0,
    },
    {
      body: '<p>First paragraph.</p><p>Second paragraph.</p>',
      cfi: 'epubcfi(/6/8!/4/4/1:7)',
      pos: '/body/DocFragment[4]/body/p[2]/text().7',
      index: 3,
    },
    { body: '<p>First paragraph.</p>', cfi: 'epubcfi(/6/2!/4/2/1:0)', pos: '/body/DocFragment[1]/body/p/text().0', index: 0 },
    { body: '<p>one <em>two</em> three</p>', cfi: 'epubcfi(/6/2!/4/2/2/1:1)', pos: '/body/DocFragment[1]/body/p/em/text().1', index: 0 },
    { body: '<p>one <em>two</em> three</p>', cfi: 'epubcfi(/6/2!/4/2/3:2)', pos: '/body/DocFragment[1]/body/p/text()[2].2', index: 0 },
    { body: '<p>ab\u{1F600}cd efgh</p>', cfi: 'epubcfi(/6/2!/4/2/1:4)', pos: '/body/DocFragment[1]/body/p/text().3', index: 0 },
    { body: '<p>\n    Hello   world\n  </p>', cfi: 'epubcfi(/6/2!/4/2/1:13)', pos: '/body/DocFragment[1]/body/p/text().7', index: 0 },
    { body: '<p> Leading text.</p>', cfi: 'epubcfi(/6/2!/4/2/1:5)', pos: '/body/DocFragment[1]/body/p/text().5', index: 0 },
    { body: '<p>\n    Leading text.</p>', cfi: 'epubcfi(/6/2!/4/2/1:9)', pos: '/body/DocFragment[1]/body/p/text().5', index: 0 },
    { body: '<p>a\u00a0\u00a0bc</p>', cfi: 'epubcfi(/6/2!/4/2/1:3)', pos: '/body/DocFragment[1]/body/p/text().3', index: 0 },
    { body: '<p>a\u2003\u2003bc</p>', cfi: 'epubcfi(/6/2!/4/2/1:3)', pos: '/body/DocFragment[1]/body/p/text().3', index: 0 },
    { body: '<p>ab\u{1F600}</p>', cfi: 'epubcfi(/6/2!/4/2/1:4)', pos: '/body/DocFragment[1]/body/p/text().3', index: 0 },
    { body: '<div><img src="page.png"/></div>', cfi: 'epubcfi(/6/2!/4/2/2)', pos: '/body/DocFragment[1]/body/div/img', index: 0 },
    { body: '<p>Text</p>', cfi: 'epubcfi(/6/2!/4/2)', pos: '/body/DocFragment[1]/body/p', index: 0 },
    {
      body: '<div>\n<p>First</p>\n<p>Second</p>\nThird<br/> fourth</div>',
      cfi: 'epubcfi(/6/2!/4/2/7:3)',
      pos: '/body/DocFragment[1]/body/div/text()[2].3',
      index: 0,
    },
  ])('preserves the text point in $cfi and round trips it', async ({ body, cfi, pos, index }) => {
    const { service, epubDom } = makeService({ 10: chapter(body) });
    await expect(service.cfiPointToXpointer({ bookFileId: 10, cfi })).resolves.toEqual({ status: 'exact', pos0: pos, chapterIndex: index });
    expect(epubDom.getChapter).toHaveBeenCalledWith(10, index);
    await expect(service.xpointerPointToCfi({ bookFileId: 10, pos })).resolves.toEqual({ status: 'exact', cfi, chapterIndex: index });
  });

  it('converts the explicit singleton indexes emitted after CREngine page turns', async () => {
    const { service } = makeService({ 10: chapter('<div><p>First paragraph.</p><p>Second paragraph.</p></div>') });
    await expect(service.xpointerPointToCfi({ bookFileId: 10, pos: '/body[1]/DocFragment[1]/body[1]/div[1]/p[2]/text()[1].7' })).resolves.toEqual({
      status: 'exact',
      cfi: 'epubcfi(/6/2!/4/2/4/1:7)',
      chapterIndex: 0,
    });
  });

  it('rejects an invalid root body index', async () => {
    const { service } = makeService({ 10: chapter('<p>Text</p>') });
    await expect(service.xpointerPointToCfi({ bookFileId: 10, pos: '/body[2]/DocFragment[1]/body/p/text().1' })).resolves.toMatchObject({
      status: 'failed',
    });
  });

  it.each([
    { source: 'word '.repeat(2000), rawOffset: 9000, engineOffset: 810 },
    { source: 'word&amp; '.repeat(1100), rawOffset: 6300, engineOffset: 1386 },
    { source: 'a'.repeat(8200), rawOffset: 8195, engineOffset: 3 },
    { source: 'word '.repeat(4000), rawOffset: 17000, engineOffset: 620 },
  ])('maps source-parser text chunks in long paragraphs at $rawOffset', async ({ source, rawOffset, engineOffset }) => {
    const { service } = makeService({ 10: chapter(`<p>${source}</p>`) });
    const converted = await service.cfiPointToXpointer({ bookFileId: 10, cfi: `epubcfi(/6/2!/4/2/1:${rawOffset})` });
    const textIndex = rawOffset === 17000 ? 3 : 2;
    expect(converted).toEqual({ status: 'exact', pos0: `/body/DocFragment[1]/body/p/text()[${textIndex}].${engineOffset}`, chapterIndex: 0 });
    await expect(service.xpointerPointToCfi({ bookFileId: 10, pos: converted.status === 'failed' ? '' : converted.pos0! })).resolves.toEqual({
      status: 'exact',
      cfi: `epubcfi(/6/2!/4/2/1:${rawOffset})`,
      chapterIndex: 0,
    });
  });

  it('resolves paragraph 40 in the issue 1621 reproduction instead of the chapter start', async () => {
    const body = '<h1>Chapter One</h1>' + Array.from({ length: 100 }, (_, i) => `<p>${`Paragraph ${i + 1}. `.repeat(20)}</p>`).join('');
    const { service } = makeService({ 10: chapter(body) });
    await expect(service.cfiPointToXpointer({ bookFileId: 10, cfi: 'epubcfi(/6/2!/4/82/1:50)' })).resolves.toEqual({
      status: 'exact',
      pos0: '/body/DocFragment[1]/body/p[40]/text().50',
      chapterIndex: 0,
    });
  });

  it('rejects a text-node index removed by CREngine instead of choosing a different node', async () => {
    const { service } = makeService({ 10: chapter('<div>\n<p>First</p>\nThird</div>') });
    await expect(service.xpointerPointToCfi({ bookFileId: 10, pos: '/body/DocFragment[1]/body/div/text()[2].1' })).resolves.toMatchObject({
      status: 'failed',
    });
  });

  it('rejects an offset beyond the engine text node', async () => {
    const { service } = makeService({ 10: chapter('<p>Text</p>') });
    await expect(service.xpointerPointToCfi({ bookFileId: 10, pos: '/body/DocFragment[1]/body/p/text().5' })).resolves.toMatchObject({
      status: 'failed',
    });
  });

  it('converts the zero-offset element pointer CREngine emits for an image', async () => {
    const { service } = makeService({ 10: chapter('<div><img src="page.png"/></div>') });
    await expect(service.xpointerPointToCfi({ bookFileId: 10, pos: '/body/DocFragment[1]/body/div/img.0' })).resolves.toEqual({
      status: 'exact',
      cfi: 'epubcfi(/6/2!/4/2/2)',
      chapterIndex: 0,
    });
  });

  it.each([
    { cfi: 'tts:0:40', reason: 'missing_spine_step' },
    { cfi: 'epubcfi(/4/2/1:3)', reason: 'missing_spine_step' },
    { cfi: 'epubcfi(/6/2!/4/999/1:3)', reason: 'unresolvable_structure', chapterIndex: 0 },
  ])('fails explicitly for $cfi', async ({ cfi, reason, chapterIndex }) => {
    const { service } = makeService({ 10: chapter('<p>Text</p>') });
    await expect(service.cfiPointToXpointer({ bookFileId: 10, cfi })).resolves.toEqual({
      status: 'failed',
      reason,
      ...(chapterIndex === undefined ? {} : { chapterIndex }),
    });
  });

  it('does not manufacture a position when the requested chapter is unavailable', async () => {
    const { service } = makeService({});
    await expect(service.cfiPointToXpointer({ bookFileId: 10, cfi: 'epubcfi(/6/8!/4/2/1:3)' })).resolves.toEqual({
      status: 'failed',
      reason: 'chapter_unavailable',
      chapterIndex: 3,
    });
  });
});

describe('PositionConverterService textBefore', () => {
  const chapterOf = (text: string) =>
    parseChapterDocument(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body><p>${text}</p></body></html>`);
  const CHAPTERS = [
    chapterOf('Title'),
    chapterOf('The first chapter runs on.'),
    chapterOf('The second chapter stops here. And this is past the page.'),
  ];
  const HREFS = ['title.xhtml', 'one.xhtml', 'two.xhtml'];

  function makeBook() {
    const epubDom = {
      getChapter: vi.fn((_fileId: number, index: number) => Promise.resolve(CHAPTERS[index] ?? null)),
      getSpineHrefs: vi.fn().mockResolvedValue(HREFS),
    };
    return new PositionConverterService(epubDom as never);
  }
  const params = { bookFileId: 1, cfi: null, xpointer: null, chapters: 3, minChars: 10 };

  it('stops at the page and passes over spine items with almost no text', async () => {
    const read = await makeBook().textBefore({ ...params, xpointer: '/body/DocFragment[3]/body/p/text().30' });

    expect(read).toEqual([
      { chapterIndex: 1, href: 'one.xhtml', text: 'The first chapter runs on.' },
      { chapterIndex: 2, href: 'two.xhtml', text: 'The second chapter stops here.' },
    ]);
  });

  it('keeps only as many chapters as asked for', async () => {
    const read = await makeBook().textBefore({ ...params, chapters: 1, cfi: 'epubcfi(/6/6!/4/2/1:30)' });

    expect(read?.map((chapter) => chapter.href)).toEqual(['two.xhtml']);
  });

  it('answers null for a position it cannot place', async () => {
    await expect(makeBook().textBefore(params)).resolves.toBeNull();
    await expect(makeBook().textBefore({ ...params, cfi: 'epubcfi(/6/99!/4/2/1:3)' })).resolves.toBeNull();
  });
});
