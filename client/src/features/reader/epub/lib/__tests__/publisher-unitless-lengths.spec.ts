// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { addPxToUnitlessLengths, fixPublisherUnitlessLengths } from '../publisher-unitless-lengths'

describe('addPxToUnitlessLengths', () => {
  it('fixes the page container rule from Calibre EPUB2 output', () => {
    expect(addPxToUnitlessLengths('.calibre1 { display: block; height: 770; overflow: hidden; position: relative; width: 600; }')).toBe(
      '.calibre1 { display: block; height: 770px; overflow: hidden; position: relative; width: 600px; }',
    )
  })

  it('fixes the inline page container style from other converters', () => {
    expect(addPxToUnitlessLengths('position: relative;overflow: hidden;width:467;height:600;')).toBe(
      'position: relative;overflow: hidden;width:467px;height:600px;',
    )
  })

  it.each(['width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'top', 'right', 'bottom', 'left'])(
    'fixes a unitless %s',
    (property) => {
      expect(addPxToUnitlessLengths(`div { ${property}: 12 }`)).toBe(`div { ${property}: 12px }`)
    },
  )

  it.each([
    ['-12', '-12px'],
    ['40.5', '40.5px'],
    ['.5', '.5px'],
    ['+8', '+8px'],
  ])('fixes the negative, decimal or signed value %s', (value, fixed) => {
    expect(addPxToUnitlessLengths(`div { left: ${value}; }`)).toBe(`div { left: ${fixed}; }`)
  })

  it('matches property names case-insensitively', () => {
    expect(addPxToUnitlessLengths('DIV { WIDTH: 600 }')).toBe('DIV { WIDTH: 600px }')
  })

  it('keeps !important on a fixed declaration', () => {
    expect(addPxToUnitlessLengths('div { width: 600 !important; height: 770!important }')).toBe(
      'div { width: 600px !important; height: 770px!important }',
    )
  })

  it('fixes declarations inside at-rules', () => {
    expect(addPxToUnitlessLengths('@media screen { .page { width: 600 } }')).toBe('@media screen { .page { width: 600px } }')
  })

  it.each(['0', '-0', '0.0'])('leaves the zero value %s alone', (value) => {
    const css = `div { top: ${value}; }`
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it.each(['50%', '600px', '2em', 'auto', 'calc(100% - 12px)', 'var(--w)', '600 px', '1e3'])('leaves the value %s alone', (value) => {
    const css = `div { width: ${value}; }`
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it('leaves other properties alone, including longer names that end in a fixed one', () => {
    const css = 'p { line-height: 1.2; z-index: 3; opacity: 0.5; margin-left: 4; border-top: 1; border-width: 2; --page-width: 600; flex: 1; }'
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it.each(['--page\\:width', '--page\\;width', '--page\\{width', '--éwidth'])('leaves the custom property %s alone', (property) => {
    const css = `div { ${property}: 2; color: red }`
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it.each([
    ['after the number', 'width: 600 /* page width */;', 'width: 600px /* page width */;'],
    ['directly after the number', 'width: 600/* a; b */}', 'width: 600px/* a; b */}'],
    ['before the colon', 'width /* a */: 600;', 'width /* a */: 600px;'],
    ['after the colon', 'width:/* a */ 600;', 'width:/* a */ 600px;'],
    ['before !important', 'width: 600 /* a */ !important;', 'width: 600px /* a */ !important;'],
    ['before the property', '/* width: 1; **/ width: 600;', '/* width: 1; **/ width: 600px;'],
  ])('fixes a declaration with a comment %s', (_position, css, fixed) => {
    expect(addPxToUnitlessLengths(css)).toBe(fixed)
  })

  it('leaves media query features alone', () => {
    const css = '@media (max-width: 600) { p { color: red } }'
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it('does not touch declarations inside comments or strings', () => {
    const css = `/* width: 600; */
p::before { content: "a; height: 770;"; }
[style*='width:467'] { color: red; }`
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it('does not mistake a comment opener inside a string for a comment', () => {
    const css = 'p { /* a */ content: "/* b */ width: 5;" }'
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it.each([
    ['between comments with apostrophes', "/* don't */ .a { width: 600 } /* won't */", "/* don't */ .a { width: 600px } /* won't */"],
    [
      'after an unquoted url() that contains an apostrophe',
      "p { background: url(it's) } .a { width: 600 } b { content: 'x' }",
      "p { background: url(it's) } .a { width: 600px } b { content: 'x' }",
    ],
    [
      'after an escaped url() that contains an apostrophe',
      "p { background: u\\72l(it's) } .a { width: 600 } b { content: 'x' }",
      "p { background: u\\72l(it's) } .a { width: 600px } b { content: 'x' }",
    ],
  ])('fixes a declaration %s', (_position, css, fixed) => {
    expect(addPxToUnitlessLengths(css)).toBe(fixed)
  })

  it.each(['\n', '\r\n', '\r', '\f'])('fixes a declaration after a string left unclosed at the line break %j', (lineBreak) => {
    const css = (width: string) => `p { font-family: "Foo;${lineBreak}} .a { width: ${width} } .b { font-family: "Bar" }`
    expect(addPxToUnitlessLengths(css('600'))).toBe(css('600px'))
  })

  it.each(['"', "'"])('fixes a declaration after an unclosed %s string that contains a comment opener', (quote) => {
    const css = (width: string) => `p { font-family: ${quote}/*\n} .a { width: ${width} }`
    expect(addPxToUnitlessLengths(css('600'))).toBe(css('600px'))
  })

  it.each(['"', "'"])('fixes a declaration after a %s string with a line break ending a character code', (quote) => {
    const css = (width: string) => `.a { font-family: ${quote}\\31\nx${quote}; width: ${width}; }`
    expect(addPxToUnitlessLengths(css('600'))).toBe(css('600px'))
  })

  it.each(['"', "'"])('leaves an unclosed %s string at the end of the stylesheet alone', (quote) => {
    const css = `p::before { content: ${quote}a; width: 600;`
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it.each([
    'url(a\\);width:600;)',
    'url( "a);width:600;" )',
    'u\\72l(a;width:600;)',
    '\\75\\72\\6c(a;width:600;)',
    '\\000055\\000052\\00004C(a;width:600;)',
    '\\75 \\72\t\\6C\r\n(a;width:600;)',
    '\\u\\r\\l(a;width:600;)',
  ])('leaves the contents of %s alone', (url) => {
    const css = `p { background: ${url} }`
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it.each(['\\\n', '\\\r\n', '\\a\n', '\\00201C\r\n'])('leaves a string continued over the escape %j alone', (escape) => {
    const css = `p::before { content: "a${escape}; width: 600;" }`
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })

  it.each([
    ['a comment that repeats a property and a comment opener', `/*${'width/*'.repeat(40_000)}*/`],
    ['an unclosed comment', `a { width: 1px } ${'/* '.repeat(120_000)}`],
    ['an unclosed url()', `a { width: 1px } ${'url('.repeat(120_000)}`],
    ['an unclosed url() that ends in a backslash', `a { width: 1px } ${"url(a'".repeat(40_000)}\\`],
    ['an unclosed escaped url() that ends in a backslash', `a { width: 1px } ${"u\\72l(a'".repeat(40_000)}\\`],
    ['a very long number', `a { width: ${'1'.repeat(80_000)}x }`],
  ])('stays fast on %s', (_name, css) => {
    const start = performance.now()
    expect(addPxToUnitlessLengths(css)).toBe(css)
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('is idempotent', () => {
    const once = addPxToUnitlessLengths('div { width: 600; height: 770 !important; left: -12 }')
    expect(addPxToUnitlessLengths(once)).toBe(once)
  })

  it('returns CSS with nothing to fix untouched', () => {
    const css = 'p { margin: 0; width: 100%; }'
    expect(addPxToUnitlessLengths(css)).toBe(css)
  })
})

describe('fixPublisherUnitlessLengths', () => {
  function dispatchCss(target: EventTarget, data: unknown) {
    const detail = { data }
    target.dispatchEvent(new CustomEvent('css', { detail }))
    return detail.data
  }

  it('rewrites the CSS the book loader hands over', () => {
    const transformTarget = new EventTarget()
    fixPublisherUnitlessLengths({ transformTarget })

    expect(dispatchCss(transformTarget, 'div { width: 600 }')).toBe('div { width: 600px }')
  })

  it('ignores data that is not a CSS string', () => {
    const transformTarget = new EventTarget()
    fixPublisherUnitlessLengths({ transformTarget })
    const pending = Promise.resolve('div { width: 600 }')

    expect(dispatchCss(transformTarget, pending)).toBe(pending)
  })

  it('tolerates books without a transform target', () => {
    expect(() => fixPublisherUnitlessLengths({})).not.toThrow()
    expect(() => fixPublisherUnitlessLengths(null)).not.toThrow()
  })
})
