import { Blob } from 'node:buffer'
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

// @ts-expect-error public Foliate asset has no TypeScript declarations.
import { EPUB } from '../../../../../public/assets/foliate/epub.js'

const identifier = 'urn:example:édition:obfuscated-font:'.repeat(3)
const obfuscationLength = 1040
const fontBytes = Uint8Array.from({ length: obfuscationLength + 16 }, (_, index) => index % 251)
const fontKey = createHash('sha1').update(identifier).digest()
const encodedFont = fontBytes.map((byte, index) => (index < obfuscationLength ? byte ^ fontKey[index % fontKey.length]! : byte))

const files: Record<string, string> = {
  'META-INF/container.xml': `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
    <rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles>
  </container>`,
  'META-INF/encryption.xml': `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
    <enc:EncryptedData>
      <enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
      <enc:CipherData><enc:CipherReference URI="font.ttf"/></enc:CipherData>
    </enc:EncryptedData>
  </encryption>`,
  'book.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:identifier id="uid"> ${identifier}\n</dc:identifier>
      <dc:title>Font fixture</dc:title>
    </metadata>
    <manifest>
      <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
      <item id="font" href="font.ttf" media-type="font/ttf"/>
    </manifest>
    <spine><itemref idref="chapter"/></spine>
  </package>`,
  'chapter.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml">
    <head><style>@font-face { font-family: Fixture; src: url("font.ttf"); }</style></head>
    <body><p>Chapter</p></body>
  </html>`,
}

describe('IDPF-obfuscated EPUB fonts', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    { context: 'with Web Crypto', subtle: webcrypto.subtle },
    { context: 'without Web Crypto', subtle: undefined },
  ])('recovers the original font bytes $context', async ({ subtle }) => {
    vi.stubGlobal('crypto', { subtle })
    vi.stubGlobal('Blob', Blob)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture')

    const book = await new EPUB({
      loadText: async (uri: string) => files[uri] ?? null,
      loadBlob: async (uri: string) => (uri === 'font.ttf' ? new Blob([encodedFont]) : null),
      getSize: () => 0,
    }).init()
    const data = vi.fn<(event: CustomEvent<{ name: string; data: Promise<Blob> }>) => void>()
    book.transformTarget.addEventListener('data', data)

    await book.sections[0].load()

    const font = data.mock.calls.find(([event]) => event.detail.name === 'font.ttf')?.[0].detail.data
    expect(font).toBeDefined()
    expect(new Uint8Array(await (await font)!.arrayBuffer())).toEqual(fontBytes)
  })
})
