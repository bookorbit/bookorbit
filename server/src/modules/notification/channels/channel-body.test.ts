import {
  CHANNEL_BODY_EXAMPLE,
  CHANNEL_BODY_VARIABLES,
  CHANNEL_LIMITS,
  CHANNEL_TEST_EVENT,
  NotificationType,
  channelBodyValues,
  fillChannelBody,
  findChannelBodyFault,
  hideChannelDetails,
  type ChannelFacts,
} from '@bookorbit/types';

const facts = {
  request: { id: 214, status: 'available', formats: ['ebook'] },
  book: { title: 'Say "Dune"\\\n', author: 'Frank Herbert' },
  requestedBy: 'Maya Ortiz',
} satisfies ChannelFacts;
const values = (given: ChannelFacts = facts) =>
  channelBodyValues(NotificationType.BookRequestAvailable, given, {
    message: { title: 'Your book is here', lines: ['One', 'Two'] },
    url: 'https://books.example.com/book/7',
  });

/** Where the fault is, short enough to read in a table. */
const at = (template: string) => {
  const fault = findChannelBodyFault(template);
  return fault && [fault.reason, fault.line, fault.column, ...(fault.variable === undefined ? [] : [fault.variable])].join(' ');
};

describe('a webhook body of one’s own', () => {
  it('has a value for every variable, escaped for the string it stands in', () => {
    const template = JSON.stringify(Object.fromEntries(CHANNEL_BODY_VARIABLES.map((name) => [name, `<{{ ${name} }}>`])));
    expect(findChannelBodyFault(template)).toBeNull();
    expect(JSON.parse(fillChannelBody(template, values()))).toEqual({
      title: '<Your book is here>',
      message: '<One\nTwo>',
      type: '<book_request.available>',
      'book.title': '<Say "Dune"\\\n>',
      'book.author': '<Frank Herbert>',
      'request.id': '<214>',
      'request.status': '<available>',
      'user.name': '<Maya Ortiz>',
      url: '<https://books.example.com/book/7>',
    });
  });

  it('puts no value into another: what a title contains is not a variable', () => {
    const named = { ...facts, book: { title: '{{user.name}} "}, {"admin": true' } };
    expect(JSON.parse(fillChannelBody('{"a":"{{book.title}}"}', values(named)))).toEqual({ a: '{{user.name}} "}, {"admin": true' });
  });

  it('leaves empty what a channel hides, whichever variable asks for it', () => {
    const template = '["{{book.title}}","{{book.author}}","{{user.name}}","{{request.id}}"]';
    const hidden = hideChannelDetails(facts);
    expect(JSON.parse(fillChannelBody(template, values(hidden)))).toEqual(['', '', '', '214']);
  });

  it('has the title of a new book when it is the only one, and of none when there are more, or it is hidden', () => {
    const library = { id: 3, name: 'Fiction' };
    const books = [
      { id: 1, title: 'Dune', author: 'Frank Herbert' },
      { id: 2, title: 'Emma', author: null },
    ];
    const said = (given: ChannelFacts) => JSON.parse(fillChannelBody('["{{book.title}}","{{book.author}}"]', values(given))) as string[];
    const one = { library, count: 1, books: books.slice(0, 1) };
    expect(said(one)).toEqual(['Dune', 'Frank Herbert']);
    expect(said({ library, count: 1, books: books.slice(1) })).toEqual(['Emma', '']);
    expect(said(hideChannelDetails(one))).toEqual(['', '']);
    expect(said({ library, count: 2, books })).toEqual(['', '']);
    // Of two books one is not for this reader any more. Which one is left says nothing about the message.
    expect(said({ library, count: 2, books: books.slice(0, 1) })).toEqual(['', '']);
    expect(said({ library })).toEqual(['', '']);
  });

  it.each([
    ['a request', facts],
    ['several new books', { library: { id: 3, name: 'Fiction' }, count: 3, books: [{ title: 'Dune' }] }],
    ['a scan', { library: { id: 3, name: 'Fiction' }, added: 1 }],
  ] as [string, ChannelFacts][])('starts with an example that says all of %s, without an empty part', (_, given) => {
    expect(JSON.parse(fillChannelBody(CHANNEL_BODY_EXAMPLE, values(given)))).toEqual({
      text: 'Your book is here\nOne\nTwo',
      link: 'https://books.example.com/book/7',
    });
  });

  it('cuts a very long name of a variable in what is said about it', () => {
    expect(findChannelBodyFault(`"{{${'a'.repeat(500)}}}"`)).toEqual({ reason: 'unknown_variable', line: 1, column: 2, variable: 'a'.repeat(40) });
  });

  it('has only what a test has to say', () => {
    const test = channelBodyValues(CHANNEL_TEST_EVENT, {}, { message: { title: 'It works', lines: [] }, url: null });
    expect(test).toEqual({ ...Object.fromEntries(CHANNEL_BODY_VARIABLES.map((name) => [name, ''])), title: 'It works', type: 'test' });
  });

  it.each([
    [CHANNEL_BODY_EXAMPLE, null],
    ['"{{title}}"', null],
    ['{"{{title}}": [1, -0.5e+3, true, null, {}, []]}', null],
    ['', 'empty 1 1'],
    [' \n ', 'empty 1 1'],
    [`"${'a'.repeat(CHANNEL_LIMITS.bodyTemplateLength - 2)}"`, null],
    [`"${'a'.repeat(CHANNEL_LIMITS.bodyTemplateLength - 1)}"`, 'too_long 1 8193'],
    ['{"text": {{title}}}', 'not_quoted 1 10 title'],
    ['{\n  "a": "{{book.titel}}"\n}', 'unknown_variable 2 9 book.titel'],
    ['"{{TITLE}}"', 'unknown_variable 1 2 TITLE'],
    ['"{{}}"', 'unknown_variable 1 2 '],
    ['"{{title"', 'unknown_variable 1 2 title'],
    ['"{{{title}}}"', 'unknown_variable 1 2 '],
    ['"{{constructor}}"', 'unknown_variable 1 2 constructor'],
    ['{\n  "a": 1,\n}', 'not_json 3 1'],
    ['{"a": 1', 'not_json 1 8'],
    ['{"a": "one\ntwo"}', 'not_json 1 11'],
    ["{'a': 1}", 'not_json 1 2'],
    ['{"a": 01}', 'not_json 1 8'],
    ['{} {}', 'not_json 1 4'],
    ['Hello {{title}}', 'not_json 1 1'],
  ])('judges %j', (template, expected) => {
    expect(at(template)).toBe(expected);
  });

  it('takes exactly what JSON.parse takes', () => {
    const pieces = [
      '{',
      '}',
      '[',
      ']',
      ',',
      ':',
      '"a"',
      '"',
      '\\',
      '\\u00e9',
      '1',
      '-',
      '0',
      '.5',
      'e3',
      'true',
      'nul',
      'null',
      ' ',
      '\n',
      '\t',
      'é',
    ];
    // Small and always the same, so a failure can be looked at again.
    let seed = 7;
    const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
    const taken = { yes: 0, no: 0 };
    for (let round = 0; round < 60_000; round += 1) {
      const text = Array.from({ length: 1 + next(7) }, () => pieces[next(pieces.length)]).join('');
      if (text.trim() === '' || text.includes('{{')) continue;
      let valid = true;
      try {
        JSON.parse(text);
      } catch {
        valid = false;
      }
      taken[valid ? 'yes' : 'no'] += 1;
      expect([text, findChannelBodyFault(text) === null]).toEqual([text, valid]);
    }
    expect(taken.yes).toBeGreaterThan(500);
  });

  it('takes no time over what is made to be slow', () => {
    const started = performance.now();
    for (const [start, piece] of [
      ['"{{', ' '],
      ['', '{{ '],
      ['', '['],
      ['"', '\\\\'],
      ['', '{"a":'],
    ]) {
      findChannelBodyFault((start + piece.repeat(CHANNEL_LIMITS.bodyTemplateLength)).slice(0, CHANNEL_LIMITS.bodyTemplateLength));
    }
    expect(performance.now() - started).toBeLessThan(500);
  });
});
