import { Blob } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'

// @ts-expect-error public Foliate asset has no TypeScript declarations.
import { EPUB } from '../../../../../public/assets/foliate/epub.js'

const CHAPTER_SCRIPTS = `
  <script src="/api/v1/epub/9/file/OEBPS/e.js"></script>
  <script src="https://reader.example.test/api/v1/epub/9/file/OEBPS/e.js"></script>
  <script src="e.js"></script>
  <script type="module">document.title = 'inline'</script>`

const files: Record<string, string> = {
  'META-INF/container.xml': `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
    <rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles>
  </container>`,
  'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:example:scripts</dc:identifier><dc:title>Scripts</dc:title></metadata>
    <manifest>
      <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
      <item id="html" href="legacy.html" media-type="text/html"/>
      <item id="drawing" href="drawing.svg" media-type="image/svg+xml"/>
      <item id="script" href="e.js" media-type="text/javascript"/>
    </manifest>
    <spine><itemref idref="chapter"/><itemref idref="html"/><itemref idref="drawing"/></spine>
  </package>`,
  'chapter.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml">
    <head><title>t</title>${CHAPTER_SCRIPTS}</head>
    <body><p>Kept text</p><svg xmlns="http://www.w3.org/2000/svg"><script href="e.js"/><circle r="1"/></svg></body>
  </html>`,
  'legacy.html': `<html><head><title>t</title>${CHAPTER_SCRIPTS}</head><body><p>Kept text</p></body></html>`,
  'drawing.svg': `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><script href="/api/v1/epub/9/file/OEBPS/e.js"/><circle r="1"/></svg>`,
  'e.js': 'document.title = "ran"',
}

const SECTION_NAMES = ['chapter.xhtml', 'legacy.html', 'drawing.svg']

async function loadedMarkup(section: number): Promise<string> {
  const book = await new EPUB({
    loadText: async (uri: string) => files[uri] ?? null,
    loadBlob: async (uri: string) => (uri in files ? new Blob([files[uri]!]) : null),
    getSize: () => 0,
  }).init()
  const markup = vi.fn<(event: CustomEvent<{ name: string; data: Promise<string> }>) => void>()
  book.transformTarget.addEventListener('data', markup)
  await book.sections[section].load()
  const served = markup.mock.calls.find(([event]) => event.detail.name === SECTION_NAMES[section])?.[0].detail.data
  expect(served).toBeDefined()
  return String(await served)
}

describe('scripts in book chapters', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    { kind: 'an XHTML chapter', section: 0 },
    { kind: 'a legacy HTML chapter', section: 1 },
    { kind: 'an SVG page', section: 2 },
  ])('removes every script from $kind, so none can load a same-origin URL', async ({ section }) => {
    vi.stubGlobal('Blob', Blob)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture')

    const markup = await loadedMarkup(section)

    expect(markup).not.toMatch(/<script/i)
    expect(markup).not.toContain('/api/v1/epub/9/file/OEBPS/e.js')
    expect(markup).not.toContain('e.js')
  })

  it('keeps the rest of the chapter', async () => {
    vi.stubGlobal('Blob', Blob)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture')

    const markup = await loadedMarkup(0)

    expect(markup).toContain('Kept text')
    expect(markup).toContain('<circle')
  })
})
