import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixPublisherUnitlessLengths } from '../lib/publisher-unitless-lengths'

// @ts-expect-error public Foliate asset has no TypeScript declarations.
import { EPUB } from '../../../../../public/assets/foliate/epub.js'

const CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`

const OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" unique-identifier="id" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Lengths</dc:title><dc:identifier id="id">urn:uuid:lengths</dc:identifier><dc:language>en</dc:language></metadata>
  <manifest>
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="style" href="style.css" media-type="text/css"/>
  </manifest>
  <spine><itemref idref="chapter"/></spine>
</package>`

const STYLESHEET = '.calibre1 { display: block; height: 770; overflow: hidden; position: relative; width: 600; }'

const CHAPTER = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body><div class="calibre1"><div style="position: relative;overflow: hidden;width:467;height:600;"><div style="position: absolute; top: 40%; left: 10%;">Set width:600 on the page.</div></div></div>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 20"><style>rect { width: 100; }</style><rect style="width: 100; height: 20"/></svg>
</body></html>`

const files: Record<string, string> = {
  'META-INF/container.xml': CONTAINER,
  'OPS/book.opf': OPF,
  'OPS/style.css': STYLESHEET,
  'OPS/chapter.xhtml': CHAPTER,
}

const SVG_NS = 'http://www.w3.org/2000/svg'

async function loadChapter() {
  const book = await new EPUB({
    loadText: async (uri: string) => files[uri] ?? null,
    loadBlob: async () => null,
    getSize: () => 0,
  }).init()
  fixPublisherUnitlessLengths(book)
  const loaded = new Map<string, string>()
  book.transformTarget.addEventListener('data', (event: Event) => {
    const detail = (event as CustomEvent<{ name: string; data: string }>).detail
    loaded.set(detail.name, detail.data)
  })
  await book.sections[0].load()
  return { css: loaded.get('OPS/style.css')!, chapter: new DOMParser().parseFromString(loaded.get('OPS/chapter.xhtml')!, 'application/xhtml+xml') }
}

describe('publisher unitless lengths in the EPUB loader', () => {
  const originalCreateObjectURL = URL.createObjectURL

  beforeEach(() => {
    URL.createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:resource')
  })

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL
  })

  it('adds px to unitless sizes in a stylesheet rule and an inline style', async () => {
    const { css, chapter } = await loadChapter()
    const [page, text] = chapter.querySelectorAll('.calibre1 div')

    expect(css).toBe('.calibre1 { display: block; height: 770px; overflow: hidden; position: relative; width: 600px; }')
    expect(page?.getAttribute('style')).toBe('position: relative;overflow: hidden;width:467px;height:600px;')
    expect(text?.getAttribute('style')).toBe('position: absolute; top: 40%; left: 10%;')
  })

  it('leaves book text and SVG drawings untouched', async () => {
    const { chapter } = await loadChapter()
    const svg = chapter.getElementsByTagNameNS(SVG_NS, 'svg')[0]!

    expect(chapter.querySelector('.calibre1')?.textContent).toBe('Set width:600 on the page.')
    expect(svg.getElementsByTagNameNS(SVG_NS, 'style')[0]?.textContent).toBe('rect { width: 100; }')
    expect(svg.getElementsByTagNameNS(SVG_NS, 'rect')[0]?.getAttribute('style')).toBe('width: 100; height: 20')
  })
})
