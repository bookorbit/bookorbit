export interface DiscoveryBlurb {
  /** The publisher's all-caps opening, such as "#1 NEW YORK TIMES BESTSELLER", shown as a label. */
  tagline: string | null
  body: string
}

const MIN_TAGLINE_WORDS = 3

function shouting(word: string) {
  return /[\p{Lu}\p{N}]/u.test(word) && word === word.toLocaleUpperCase() && word !== word.toLocaleLowerCase()
}

function numeric(word: string) {
  return /^[#\p{N}.,:;'’!&|-]+$/u.test(word)
}

/** "...BESTSELLER A sweeping adventure": the last capital is the sentence's first word, not the label's last. */
function opensSentence(last: string | undefined, next: string | undefined) {
  if (last === undefined || next === undefined) return false
  const word = last.replace(/^\P{L}+/u, '')
  return /^[AI]$/.test(word) || (/^\p{Lu}$/u.test(word) && /^\p{Ll}/u.test(next))
}

/**
 * Sites open many blurbs with a run of capitals ("A NEW YORK TIMES BESTSELLER A GOOD MORNING AMERICA
 * BOOK CLUB PICK From the author of..."), which reads as shouting in running text. The run becomes
 * its own label; a short run, or a blurb that is all capitals, stays as it is.
 */
export function splitBlurb(text: string): DiscoveryBlurb {
  const words = text.trim().split(/\s+/)
  let count = 0
  while (count < words.length && (shouting(words[count]!) || numeric(words[count]!))) count++
  if (opensSentence(words[count - 1], words[count])) count--
  const run = words.slice(0, count)
  if (count >= words.length || run.filter(shouting).length < MIN_TAGLINE_WORDS) return { tagline: null, body: text.trim() }
  return { tagline: run.join(' '), body: words.slice(count).join(' ') }
}
