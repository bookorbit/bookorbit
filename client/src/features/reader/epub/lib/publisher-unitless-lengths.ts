// Books converted from Kindle fixed-layout markup often size their page containers without units
// (`width: 600; height: 770`). Kindle and quirks-mode browsers read those numbers as pixels, but in
// standards mode they are invalid and dropped. The container then collapses and its
// `overflow: hidden` clips every absolutely positioned line of text. Adding the `px` the book
// assumed restores the layout and never changes a value the browser would have accepted.

// An unclosed comment or url() runs to the end of the stylesheet, as it does in the browser. Letting
// it fail to match instead would rescan the rest of the stylesheet from every later opener.
const COMMENT = String.raw`\/\*[^*]*(?:\*+[^/*][^*]*)*(?:\*+\/|\**$)`
const GAP = String.raw`(?:\s|${COMMENT})*`
const PROPERTY = '(?:(?:min|max)-)?(?:width|height)|top|right|bottom|left'
// One whitespace character, even a line break, belongs to the character code before it.
const ESCAPE_END = String.raw`(?:\r\n|[ \t\n\r\f])?`
const STRING_ESCAPE = String.raw`\\(?:[0-9a-f]{1,6}${ESCAPE_END}|\r\n|[\s\S])`
// An unclosed string ends at the line break or the end of the stylesheet, as it does in the browser.
const STRING = String.raw`"(?:${STRING_ESCAPE}|[^"\\\n\r\f])*"?|'(?:${STRING_ESCAPE}|[^'\\\n\r\f])*'?`
// CSS allows any letter of a function name to be escaped, so `u\72l(` is also `url(`.
const URL_NAME =
  String.raw`(?:u|\\(?:u|0{0,4}[57]5${ESCAPE_END}))` +
  String.raw`(?:r|\\(?:r|0{0,4}[57]2${ESCAPE_END}))` +
  String.raw`(?:l|\\(?:l|0{0,4}[46]c${ESCAPE_END}))`
// Quotes inside an unquoted url() do not open a string.
const UNQUOTED_URL = String.raw`${URL_NAME}\((?!\s*["'])[^)\\]*(?:\\[\s\S][^)\\]*)*(?:\)|\\?$)`

// The property must open its declaration, so it is never the tail of a longer name such as
// `line-height` or `--page\:width`. Comments, strings, URLs and escapes are matched whole so nothing
// inside them is read as a declaration.
const UNITLESS_LENGTH_DECLARATION = new RegExp(
  String.raw`((?:^|[{};])${GAP}(?:${PROPERTY})${GAP}:${GAP})([+-]?(?:\d+(?:\.\d+)?|\.\d+))` +
    String.raw`(?=${GAP}(?:!${GAP}important${GAP})?(?:[;}]|$))` +
    String.raw`|${COMMENT}|${STRING}|${UNQUOTED_URL}|\\[\s\S]`,
  'gi',
)

const MAY_HAVE_UNITLESS_LENGTH = /(?:width|height|top|right|bottom|left)\s*(?::|\/\*)/i

export function addPxToUnitlessLengths(css: string): string {
  if (!MAY_HAVE_UNITLESS_LENGTH.test(css)) return css
  return css.replace(UNITLESS_LENGTH_DECLARATION, (match, declaration: string | undefined, value: string) => {
    if (declaration === undefined || Number(value) === 0) return match
    return `${declaration}${value}px`
  })
}

export function fixPublisherUnitlessLengths(book: unknown): void {
  const target = (book as { transformTarget?: EventTarget } | null)?.transformTarget
  target?.addEventListener('css', (event) => {
    const detail = (event as CustomEvent<{ data: unknown }>).detail
    if (typeof detail?.data === 'string') detail.data = addPxToUnitlessLengths(detail.data)
  })
}
