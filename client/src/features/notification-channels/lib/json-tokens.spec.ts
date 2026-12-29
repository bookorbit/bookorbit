import { describe, expect, it } from 'vitest'

import { jsonTokens, prettyJson } from './json-tokens'

describe('prettyJson', () => {
  it('keeps small objects on one line and stays valid JSON', () => {
    const value = { type: 'x', data: { book: { title: 'A "quoted" title' }, formats: ['ebook'], url: null, empty: {} } }
    const json = prettyJson(value)

    expect(JSON.parse(json)).toEqual(value)
    expect(json).toContain('    "book": { "title": "A \\"quoted\\" title" },')
  })
})

describe('jsonTokens', () => {
  it('tells names from texts, and loses nothing', () => {
    const json = prettyJson({ title: 'Time: a "key": value', id: 7 })
    const tokens = jsonTokens(json)

    expect(tokens.map((token) => token.text).join('')).toBe(json)
    expect(tokens.filter((token) => token.kind === 'key').map((token) => token.text)).toEqual(['"title"', '"id"'])
    expect(tokens.filter((token) => token.kind === 'string')).toHaveLength(1)
  })
})
