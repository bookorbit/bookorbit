// Test-only adapter enrichment in the isolated preview API; no installed plugin is changed.
const { NewznabAdapter } = require("../../server/dist/modules/book-request/indexers/adapters/newznab.adapter.js");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");

const search = NewznabAdapter.prototype.search;
NewznabAdapter.prototype.search = async function (...args) {
  const releases = await search.apply(this, args);
  return releases.map((release) => {
    const cover = release.title.includes("illustrated") || release.title.includes("long title");
    return {
      ...release,
      ...(cover ? { coverUrl: "http://127.0.0.1:6275/cover", coverLargeUrl: "http://127.0.0.1:6275/cover?large=true" } : {}),
      ...(release.title.includes("illustrated") ? { series: [{ name: "Synthetic Austen Collection", position: "1" }], grabs: 17, fileCount: 3 } : {}),
    };
  });
};
NewznabAdapter.prototype.fetchCover = async function () {
  return { bytes: await readFile(join(__dirname, "../../client/public/pwa-192x192.png")), contentType: "image/png" };
};
