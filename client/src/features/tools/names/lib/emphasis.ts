const START = '\uE010'
const END = '\uE011'

export interface TextPart {
  text: string
  strong: boolean
}

/** Marks a value that a translated sentence should show in bold, wherever that language puts it. */
export const strong = (value: string): string => `${START}${value}${END}`

export function emphasisParts(sentence: string): TextPart[] {
  return sentence
    .split(/(\uE010[^\uE011]*\uE011)/)
    .filter(Boolean)
    .map((text) => (text.startsWith(START) ? { text: text.slice(1, -1), strong: true } : { text, strong: false }))
}
