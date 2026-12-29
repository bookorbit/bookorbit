import { describe, expect, it } from 'vitest'

import { bodyTokens, lastTextEnd } from './body-template'

describe('bodyTokens', () => {
  it('tells variables from what only looks like one, and loses no letter', () => {
    const text = '{\n  "text": "{{title}}: {{ book.title }} {{titel}}",\n  "{{url}}": 1\n}'
    const tokens = bodyTokens(text)

    expect(tokens.map((token) => token.text).join('')).toBe(text)
    expect(tokens.filter(({ kind }) => kind === 'variable').map((token) => token.text)).toEqual(['{{title}}', '{{ book.title }}', '{{url}}'])
    expect(tokens.filter(({ kind }) => kind === 'unknown').map((token) => token.text)).toEqual(['{{titel}}'])
    expect(tokens.filter(({ kind }) => kind === 'key').map((token) => token.text)).toEqual(['"text"', '"', '"'])
  })

  it('also shows what is no JSON as it is', () => {
    const text = '{ "text: {{title}}\n<b>'

    expect(
      bodyTokens(text)
        .map((token) => token.text)
        .join(''),
    ).toBe(text)
  })
})

describe('lastTextEnd', () => {
  it('is inside the last text, or the end where there is none', () => {
    expect(lastTextEnd('{"a": "b"}')).toBe('{"a": "b'.length)
    expect(lastTextEnd('{}')).toBe(2)
  })
})
