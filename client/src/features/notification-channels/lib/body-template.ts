import { CHANNEL_BODY_VARIABLES } from '@bookorbit/types'

import { jsonTokens } from './json-tokens'

export interface BodyToken {
  text: string
  kind: 'key' | 'string' | 'other' | 'variable' | 'unknown'
}

const VARIABLE = /(\{\{[^{}]*\}\})/

/** The text of a webhook as the editor colors it. Only what can be put in looks like a variable. */
export function bodyTokens(template: string): BodyToken[] {
  return jsonTokens(template).flatMap(({ text, kind }) =>
    text
      .split(VARIABLE)
      .filter((part) => part !== '')
      .map((part): BodyToken => {
        if (!VARIABLE.test(part)) return { text: part, kind }
        return { text: part, kind: (CHANNEL_BODY_VARIABLES as readonly string[]).includes(part.slice(2, -2).trim()) ? 'variable' : 'unknown' }
      }),
  )
}

/** Where a variable goes when nobody has put the cursor anywhere: at the end of the last text, the only place where it surely fits. */
export function lastTextEnd(template: string): number {
  const quote = template.lastIndexOf('"')
  return quote === -1 ? template.length : quote
}
