// Books converted from Kindle fixed-layout markup often size their page containers without units
// (`width: 600; height: 770`). Kindle and quirks-mode browsers read those numbers as pixels, but in
// standards mode they are invalid and dropped. The container then collapses and its
// `overflow: hidden` clips every absolutely positioned line of text. Adding the `px` the book
// assumed restores the layout and never changes a value the browser would have accepted.

// Comments and strings are matched first so a declaration inside either is passed through.
// The property must not be the tail of a longer name such as `line-height` or `--page-width`.
const UNITLESS_LENGTH_DECLARATION =
  /(\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|(^|[^-\w])((?:(?:min|max)-)?(?:width|height)|top|right|bottom|left)(\s*:\s*)([+-]?(?:\d+\.?\d*|\.\d+))(?=\s*(?:!\s*important\s*)?(?:[;}]|$))/gi

const MAY_HAVE_UNITLESS_LENGTH = /(?:width|height|top|right|bottom|left)\s*:\s*[+-]?\.?\d/i

export function addPxToUnitlessLengths(css: string): string {
  if (!MAY_HAVE_UNITLESS_LENGTH.test(css)) return css
  return css.replace(
    UNITLESS_LENGTH_DECLARATION,
    (match, skipped: string | undefined, prefix: string, property: string, separator: string, value: string) => {
      if (skipped !== undefined || Number(value) === 0) return match
      return `${prefix}${property}${separator}${value}px`
    },
  )
}

export function fixPublisherUnitlessLengths(book: unknown): void {
  const target = (book as { transformTarget?: EventTarget } | null)?.transformTarget
  target?.addEventListener('css', (event) => {
    const detail = (event as CustomEvent<{ data: unknown }>).detail
    if (typeof detail?.data === 'string') detail.data = addPxToUnitlessLengths(detail.data)
  })
}
