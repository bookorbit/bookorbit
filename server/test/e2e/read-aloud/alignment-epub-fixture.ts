import { createZipArchiveFixture } from '../metadata-write/metadata-write-fixture-builder';

const CONTAINER = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;

export type FixtureClip = { id: string; track: string; begin: number; end: number };
export type FixtureChapter = { file: string; body: string; clips?: FixtureClip[] };

/** A small EPUB on disk; one with clips carries media overlays whose audio entries are empty, as a timings-only job writes them. */
export function writeEpubFixture(directory: string, name: string, chapters: readonly FixtureChapter[]): Promise<string> {
  const tracks = [...new Set(chapters.flatMap((chapter) => (chapter.clips ?? []).map((clip) => clip.track)))];
  const manifest = [
    ...chapters.map(
      (chapter, index) =>
        `<item id="c${index}" href="text/${chapter.file}" media-type="application/xhtml+xml"${chapter.clips ? ` media-overlay="s${index}"` : ''}/>`,
    ),
    ...chapters.flatMap((chapter, index) =>
      chapter.clips ? [`<item id="s${index}" href="smil/${index}.smil" media-type="application/smil+xml"/>`] : [],
    ),
    ...tracks.map((track, index) => `<item id="a${index}" href="Audio/${track}" media-type="audio/mp4"/>`),
  ];
  const spine = chapters.map((_, index) => `<itemref idref="c${index}"/>`);
  return createZipArchiveFixture(directory, name, [
    { path: 'META-INF/container.xml', content: CONTAINER },
    {
      path: 'OPS/package.opf',
      content: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title><dc:identifier id="id">x</dc:identifier></metadata><manifest>${manifest.join('')}</manifest><spine>${spine.join('')}</spine></package>`,
    },
    ...chapters.map((chapter) => ({
      path: `OPS/text/${chapter.file}`,
      content: `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body>${chapter.body}</body></html>`,
    })),
    ...chapters.flatMap((chapter, index) =>
      chapter.clips
        ? [
            {
              path: `OPS/smil/${index}.smil`,
              content: `<?xml version="1.0"?><smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body>${chapter.clips
                .map(
                  (clip) =>
                    `<par><text src="../text/${chapter.file}#${clip.id}"/><audio src="../Audio/${clip.track}" clipBegin="${clip.begin}s" clipEnd="${clip.end}s"/></par>`,
                )
                .join('')}</body></smil>`,
            },
          ]
        : [],
    ),
    ...tracks.map((track) => ({ path: `OPS/Audio/${track}`, content: '' })),
  ]);
}
