// Books converted from Kindle fixed-layout markup often size their page containers without units
// (`width: 600; height: 770`). Kindle and quirks-mode browsers read those numbers as pixels, but in
// standards mode they are invalid and dropped. The container then collapses and its
// `overflow: hidden` clips every absolutely positioned line of text. Adding the `px` the book
// assumed restores the layout and never changes a value the browser would have accepted.

const COMMENT = String.raw`\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/`
const GAP = String.raw`(?:\s|${COMMENT})*`
const PROPERTY = '(?:(?:min|max)-)?(?:width|height)|top|right|bottom|left'

// The property must open its declaration, so it is never the tail of a longer name such as
// `line-height` or `--page\:width`. Comments, strings and escapes are matched whole so nothing inside them
// is read as a declaration.
const UNITLESS_LENGTH_DECLARATION = new RegExp(
  String.raw`((?:^|[{};])${GAP}(?:${PROPERTY})${GAP}:${GAP})([+-]?(?:\d+\.?\d*|\.\d+))` +
    String.raw`(?=${GAP}(?:!${GAP}important${GAP})?(?:[;}]|$))` +
    String.raw`|${COMMENT}|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]`,
  'gi',
)

const MAY_HAVE_UNITLESS_LENGTH = new RegExp(String.raw`(?:width|height|top|right|bottom|left)${GAP}:${GAP}[+-]?\.?\d`, 'i')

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
