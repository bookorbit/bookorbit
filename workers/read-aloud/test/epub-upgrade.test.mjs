import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { pino } from "pino";
import { pipeline } from "../dist/pipeline.js";

// The EPUB 2 upgrade adds a contents document, and many EPUB 2 books already use "nav" for one of
// their own pages. @storyteller/epub picks a free id for the new document.
test("an EPUB 2 that already uses the nav ids for its own pages can be marked up", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "read-aloud-epub2-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const context = {
    job: { epub: { path: writeEpub2(root) }, language: "en", granularity: "sentence" },
    paths: { upgradedEpubPath: join(root, "upgraded.epub"), markedEpubPath: join(root, "marked.epub") },
    signal: new AbortController().signal,
    createLogger: () => pino({ level: "silent" }),
    progress: () => {},
  };

  await pipeline.markupEbook(context);

  const manifest = await readManifest(context.paths.markedEpubPath);
  assert.equal(manifest.nav.href, "nav.xhtml");
  assert.equal(manifest["nav-1"].href, "chapter.xhtml");
  assert.equal(manifest.nav1.href, "nav1.xhtml");
  assert.deepEqual(manifest.nav1.properties, ["nav"]);
});

function writeEpub2(root) {
  const build = join(root, "build");
  const files = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`,
    "OEBPS/content.opf": `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:9a1f6f0e-2c0b-4d55-8f0e-0d6d0a4b7c31</dc:identifier>
    <dc:title>The Lamp</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml"/>
    <item id="nav-1" href="chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx"><itemref idref="nav"/><itemref idref="nav-1"/></spine>
</package>
`,
    "OEBPS/toc.ncx": `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head/><docTitle><text>The Lamp</text></docTitle>
  <navMap><navPoint id="one" playOrder="1"><navLabel><text>One</text></navLabel><content src="chapter.xhtml"/></navPoint></navMap>
</ncx>
`,
    "OEBPS/nav.xhtml": page("Contents", '<p><a href="chapter.xhtml">One</a></p>'),
    "OEBPS/chapter.xhtml": page("One", "<h1>One</h1><p>The lamp burned steady until morning.</p>"),
  };
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(build, name)), { recursive: true });
    writeFileSync(join(build, name), contents);
  }
  const epubPath = join(root, "book.epub");
  execFileSync("zip", ["-X0q", epubPath, "mimetype"], { cwd: build });
  execFileSync("zip", ["-Xr9Dq", epubPath, "META-INF", "OEBPS"], { cwd: build });
  return epubPath;
}

function page(title, body) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
<head><title>${title}</title></head>
<body>${body}</body>
</html>
`;
}

/** Read with the EPUB library STAlign itself resolves, which is not a direct dependency of the worker. */
async function readManifest(path) {
  const fromAlign = createRequire(new URL(import.meta.resolve("@storyteller/align")));
  const { Epub } = await import(pathToFileURL(fromAlign.resolve("@storyteller/epub")).href);
  const epub = await Epub.from(path);
  try {
    return await epub.getManifest();
  } finally {
    epub.discardAndClose();
  }
}
