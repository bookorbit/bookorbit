export interface JsonToken {
  text: string
  kind: 'key' | 'string' | 'other'
}

const INLINE_LENGTH = 58
const TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)?/g

function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const parts = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${inline(item)}`)
  return parts.length > 0 ? `{ ${parts.join(', ')} }` : '{}'
}

/** Like `JSON.stringify` with two spaces, but small objects inside stay on one line, so the shape can be seen at once. */
export function prettyJson(value: unknown, depth = 0): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const short = inline(value)
  if (depth > 1 && short.length <= INLINE_LENGTH) return short
  const pad = '  '.repeat(depth + 1)
  const end = '  '.repeat(depth)
  if (Array.isArray(value)) return `[\n${value.map((item) => pad + prettyJson(item, depth + 1)).join(',\n')}\n${end}]`
  const lines = Object.entries(value).map(([key, item]) => `${pad}${JSON.stringify(key)}: ${prettyJson(item, depth + 1)}`)
  return `{\n${lines.join(',\n')}\n${end}}`
}

export function jsonTokens(json: string): JsonToken[] {
  const tokens: JsonToken[] = []
  let end = 0
  for (const match of json.matchAll(TOKEN)) {
    const [whole, text, colon] = match
    if (match.index > end) tokens.push({ text: json.slice(end, match.index), kind: 'other' })
    tokens.push({ text: text!, kind: colon ? 'key' : 'string' })
    if (colon) tokens.push({ text: colon, kind: 'other' })
    end = match.index + whole.length
  }
  if (end < json.length) tokens.push({ text: json.slice(end), kind: 'other' })
  return tokens
}
