import { Readable } from 'stream';
import type * as unzipper from 'unzipper';
import { hasMultimediaEntries, inspectDeliveryEpub } from './epub-delivery-validation';

interface PublicationExtras {
  manifest?: string;
  entries?: [string, string][];
  chapter?: string;
}

function publication(
  opfAudioHref: string,
  smilAudioHref: string,
  prolog = '',
  textHref = 'chapter.xhtml#sentence',
  extras: PublicationExtras = {},
): unzipper.CentralDirectory {
  const content = new Map([
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
    [
      'OPS/book.opf',
      `${prolog}<package><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml" media-overlay="overlay"/><item id="overlay" href="overlay.smil" media-type="application/smil+xml"/><item id="audio" href="${opfAudioHref}" media-type="audio/mpeg"/>${extras.manifest ?? ''}</manifest><spine><itemref idref="chapter"/></spine></package>`,
    ],
    ['OPS/chapter.xhtml', extras.chapter ?? '<html><body><p id="sentence">Hello</p></body></html>'],
    ['OPS/overlay.smil', `<smil><body><par><text src="${textHref}"/><audio src="${smilAudioHref}"/></par></body></smil>`],
    ['OPS/audio&chapter.mp3', 'narration'],
    ...(extras.entries ?? []),
  ]);
  return {
    files: [...content].map(([path, value]) => ({ path, uncompressedSize: Buffer.byteLength(value), stream: () => Readable.from([value]) })),
  } as unknown as unzipper.CentralDirectory;
}

describe('delivery EPUB XML resource references', () => {
  it('resolves escaped manifest and overlay resource attributes', async () => {
    await expect(inspectDeliveryEpub(publication('audio&amp;chapter.mp3', 'audio&amp;chapter.mp3'), 100, 4096)).resolves.toBe(true);
  });

  it('resolves numeric character references in overlay attributes', async () => {
    await expect(inspectDeliveryEpub(publication('audio%26chapter.mp3', 'audio&#38;chapter.mp3'), 100, 4096)).resolves.toBe(true);
  });

  it('rejects declared XML entities before parsing', async () => {
    const zip = publication('audio%26chapter.mp3', 'audio%26chapter.mp3', '<!DOCTYPE package [<!ENTITY injected "audio">]>');
    await expect(inspectDeliveryEpub(zip, 100, 4096)).rejects.toThrow('Invalid EPUB XML');
  });

  it('rejects an overlay that references a missing sentence in an existing chapter', async () => {
    const zip = publication('audio%26chapter.mp3', 'audio%26chapter.mp3', '', 'chapter.xhtml#missing');
    await expect(inspectDeliveryEpub(zip, 100, 4096)).rejects.toThrow('Missing overlay text target');
  });

  it('resolves percent-encoded sentence fragments', async () => {
    const zip = publication('audio%26chapter.mp3', 'audio%26chapter.mp3', '', 'chapter.xhtml#%73entence');
    await expect(inspectDeliveryEpub(zip, 100, 4096)).resolves.toBe(true);
  });

  it('rejects malformed fragment encoding', async () => {
    const zip = publication('audio%26chapter.mp3', 'audio%26chapter.mp3', '', 'chapter.xhtml#%ZZ');
    await expect(inspectDeliveryEpub(zip, 100, 4096)).rejects.toThrow('Invalid overlay fragment');
  });
});

describe('unmapped audiobook tracks in a read-along', () => {
  const source = { allowUnmappedNarration: true };
  const stray = (path = 'OPS/audio/intro.mp3'): PublicationExtras => ({ entries: [[path, 'intro']] });
  const listedButUnplayed: PublicationExtras = {
    manifest: '<item id="intro" href="audio/intro.mp3" media-type="audio/mpeg"/>',
    entries: [['OPS/audio/intro.mp3', 'intro']],
  };
  const zip = (extras: PublicationExtras) => publication('audio&amp;chapter.mp3', 'audio&amp;chapter.mp3', '', undefined, extras);

  it('accepts audio and SMIL entries the manifest never lists when inspecting a source', async () => {
    await expect(inspectDeliveryEpub(zip({ entries: [...stray().entries!, ['OPS/extra.smil', '<smil/>']] }), 100, 4096, source)).resolves.toBe(true);
  });

  it('accepts manifest audio that no overlay plays when inspecting a source', async () => {
    await expect(inspectDeliveryEpub(zip(listedButUnplayed), 100, 4096, source)).resolves.toBe(true);
  });

  it('still rejects both when inspecting a rewritten archive, so a track left behind is caught', async () => {
    await expect(inspectDeliveryEpub(zip(stray()), 100, 4096)).rejects.toThrow('Undeclared multimedia is unsupported');
    await expect(inspectDeliveryEpub(zip(listedButUnplayed), 100, 4096)).rejects.toThrow('Audio outside media overlays is unsupported');
  });

  it('never tolerates undeclared video', async () => {
    await expect(inspectDeliveryEpub(zip(stray('OPS/clip.mp4')), 100, 4096, source)).rejects.toThrow('Undeclared multimedia is unsupported');
  });

  it('rejects an unmapped track when the chapter text refers to it', async () => {
    const chapter = '<html><body><p id="sentence">Hear <a href="audio/intro.mp3">this</a></p></body></html>';
    await expect(inspectDeliveryEpub(zip({ ...stray(), chapter }), 100, 4096, source)).rejects.toThrow('Audio referenced outside media overlays');
    await expect(inspectDeliveryEpub(zip({ ...listedButUnplayed, chapter }), 100, 4096, source)).rejects.toThrow(
      'Audio referenced outside media overlays',
    );
  });

  it('does not treat audio in a package without any media overlay as a read-along', async () => {
    const plain = {
      files: [
        ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
        [
          'OPS/book.opf',
          '<package><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
        ],
        ['OPS/chapter.xhtml', '<html><body><p>Hello</p></body></html>'],
        ['OPS/stray.mp3', 'audio'],
      ].map(([path, value]) => ({ path, uncompressedSize: Buffer.byteLength(value), stream: () => Readable.from([value]) })),
    } as unknown as unzipper.CentralDirectory;
    await expect(inspectDeliveryEpub(plain, 100, 4096, source)).rejects.toThrow('Undeclared multimedia is unsupported');
  });
});

describe('hasMultimediaEntries', () => {
  const files = (...paths: string[]) => paths.map((path) => ({ path })) as unknown as unzipper.File[];

  it('finds narration by entry name, including a percent-encoded one', () => {
    expect(hasMultimediaEntries(files('OPS/chapter.xhtml', 'OPS/Audio/track.M4A'))).toBe(true);
    expect(hasMultimediaEntries(files('OPS/chapter.xhtml', 'OPS/overlay%2Esmil'))).toBe(true);
  });

  it('reports a text-only archive, even with a malformed name, as plain', () => {
    expect(hasMultimediaEntries(files('OPS/chapter.xhtml', 'OPS/cover.jpg', 'OPS/100%.xhtml'))).toBe(false);
  });
});
