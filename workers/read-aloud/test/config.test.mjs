import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WORKER_TMP_SUBDIR, loadConfig, parseLibraryRoots, workerVersion } from "../dist/config.js";
import { parsePathMap, toLocalPath, toRemotePath } from "../dist/path-map.js";
import { prepareDataFolders } from "../dist/server.js";
import { checkFfmpeg } from "../dist/toolchain.js";

const TOKEN = "0123456789abcdef0123";

test("library roots: the list wins, trimmed and de-duplicated", () => {
  assert.deepEqual(parseLibraryRoots({ READ_ALOUD_LIBRARY_ROOTS: " /books , /mnt/audio/,,/books", READ_ALOUD_LIBRARY_ROOT: "/old" }), [
    "/books",
    "/mnt/audio",
  ]);
});

test("library roots: the single-root variable is the fallback, then /books", () => {
  assert.deepEqual(parseLibraryRoots({ READ_ALOUD_LIBRARY_ROOT: "/library" }), ["/library"]);
  assert.deepEqual(parseLibraryRoots({}), ["/books"]);
  assert.deepEqual(parseLibraryRoots({ READ_ALOUD_LIBRARY_ROOTS: "  " }), ["/books"]);
});

test("library roots: relative paths are refused", () => {
  assert.throws(() => parseLibraryRoots({ READ_ALOUD_LIBRARY_ROOTS: "/books,media" }), /absolute/);
  assert.throws(() => parseLibraryRoots({ READ_ALOUD_LIBRARY_ROOTS: "," }), /at least one/);
});

test("path map: pairs are trimmed, normalised and optional", () => {
  assert.deepEqual(parsePathMap({}), []);
  assert.deepEqual(parsePathMap({ READ_ALOUD_PATH_MAP: "  " }), []);
  assert.deepEqual(parsePathMap({ READ_ALOUD_PATH_MAP: " /books = /mnt/books/ ,,/data/read-aloud=/mnt/data/read-aloud" }), [
    { remote: "/books", local: "/mnt/books" },
    { remote: "/data/read-aloud", local: "/mnt/data/read-aloud" },
  ]);
  assert.deepEqual(loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN }).pathMap, []);
  assert.deepEqual(loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_PATH_MAP: "/books=/mnt/books" }).pathMap, [
    { remote: "/books", local: "/mnt/books" },
  ]);
});

test("path map: malformed, root and repeated entries are refused", () => {
  for (const value of ["/books", "/books=", "=/mnt/books", "books=/mnt/books", "/books=mnt/books"]) {
    assert.throws(() => parsePathMap({ READ_ALOUD_PATH_MAP: value }), /entries must look like/, value);
  }
  assert.throws(() => parsePathMap({ READ_ALOUD_PATH_MAP: "/=/mnt/books" }), /filesystem root/);
  assert.throws(() => parsePathMap({ READ_ALOUD_PATH_MAP: "/books=/" }), /filesystem root/);
  assert.throws(() => parsePathMap({ READ_ALOUD_PATH_MAP: "/books=/a,/books/=/b" }), /server path \/books twice/);
  assert.throws(() => parsePathMap({ READ_ALOUD_PATH_MAP: "/books=/a,/audio=/a/" }), /local path \/a twice/);
});

test("path map: the longest matching folder wins, in both directions", () => {
  const map = parsePathMap({ READ_ALOUD_PATH_MAP: "/data=/mnt/data,/data/read-aloud=/mnt/ra,/books=/mnt/books" });
  assert.equal(toLocalPath("/books/A/b.epub", map), "/mnt/books/A/b.epub");
  assert.equal(toLocalPath("/books", map), "/mnt/books");
  assert.equal(toLocalPath("/data/read-aloud/jobs/x", map), "/mnt/ra/jobs/x");
  assert.equal(toLocalPath("/data/other/y", map), "/mnt/data/other/y");
  assert.equal(toRemotePath("/mnt/ra/jobs/x", map), "/data/read-aloud/jobs/x");
  assert.equal(toRemotePath("/mnt/books", map), "/books");
});

test("path map: unmapped, relative and escaping paths are never rewritten into a mapped folder", () => {
  const map = parsePathMap({ READ_ALOUD_PATH_MAP: "/books=/mnt/books" });
  assert.equal(toLocalPath("/booksmith/a.epub", map), "/booksmith/a.epub");
  assert.equal(toLocalPath("/elsewhere/a.epub", map), "/elsewhere/a.epub");
  assert.equal(toLocalPath("a.epub", map), "a.epub");
  assert.equal(toLocalPath("/books/../etc/passwd", map), "/books/../etc/passwd");
  assert.equal(toLocalPath("/etc/../books/a.epub", map), "/mnt/books/a.epub");
  assert.equal(toRemotePath("/mnt/books-extra/a", map), "/mnt/books-extra/a");
  assert.equal(toLocalPath("/books/a.epub", []), "/books/a.epub");
});

test("version: the image's release version, else the package version", () => {
  const packageVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  assert.equal(workerVersion({ APP_VERSION: " v3.4.0 " }), "v3.4.0");
  assert.equal(workerVersion({ APP_VERSION: "" }), packageVersion);
  assert.equal(workerVersion({}), packageVersion);
});

test("config: binds to loopback and keeps temp files beside the job folder by default", () => {
  const config = loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_WORK_ROOT: "/data/read-aloud/jobs" });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 8787);
  assert.equal(config.tmpDir, "/data/read-aloud/tmp");
  assert.equal(config.configuredDevice, "auto");
  assert.equal(config.dtype, null);
  assert.equal(config.batchSize, null);
  assert.equal(config.ctcServer, null);
  assert.equal(loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_WORKER_HOST: "0.0.0.0" }).host, "0.0.0.0");
});

test("config: rejects a short token and bad tuning values", () => {
  assert.throws(() => loadConfig({ READ_ALOUD_WORKER_TOKEN: "short" }), /16 characters/);
  assert.throws(() => loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_CTC_DEVICE: "tpu" }), /READ_ALOUD_CTC_DEVICE/);
  assert.throws(() => loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_CTC_BATCH_SIZE: "100" }), /BATCH_SIZE/);
  assert.throws(() => loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_TMP_DIR: "tmp" }), /absolute/);
});

test("config: a remote emission server URL with an optional API key", () => {
  const remote = loadConfig({
    READ_ALOUD_WORKER_TOKEN: TOKEN,
    READ_ALOUD_CTC_SERVER_URL: " http://gpu-box:8765/ ",
    READ_ALOUD_CTC_SERVER_API_KEY: " secret ",
  });
  assert.deepEqual(remote.ctcServer, { url: "http://gpu-box:8765", apiKey: "secret" });
  assert.deepEqual(loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_CTC_SERVER_URL: "https://gpu-box" }).ctcServer, {
    url: "https://gpu-box",
    apiKey: null,
  });
  assert.equal(loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_CTC_SERVER_URL: " " }).ctcServer, null);
  assert.throws(() => loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_CTC_SERVER_URL: "gpu-box:8765" }), /http or https/);
  assert.throws(() => loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_CTC_SERVER_URL: "ftp://gpu-box" }), /http or https/);
  assert.throws(() => loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_CTC_SERVER_API_KEY: "secret" }), /READ_ALOUD_CTC_SERVER_URL is not/);
});

test("config: rejects a remote URL containing credentials, a query or a fragment without printing it", () => {
  for (const url of ["https://user:example-secret@gpu-box", "https://gpu-box?key=example-secret", "https://gpu-box#example-secret"]) {
    assert.throws(() => loadConfig({ READ_ALOUD_WORKER_TOKEN: TOKEN, READ_ALOUD_CTC_SERVER_URL: url }), {
      message: "READ_ALOUD_CTC_SERVER_URL must omit credentials, query parameters and fragments",
    });
  }
});

test("data folders: only the worker's own temp subfolder is emptied, and a temp folder holding the jobs is refused", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "read-aloud-config-test-")));
  try {
    const workRoot = join(root, "read-aloud", "jobs");
    const tmpDir = join(root, "read-aloud", "tmp");
    const library = join(root, "books");
    const scratch = join(tmpDir, WORKER_TMP_SUBDIR);
    mkdirSync(join(scratch, "stale", "deep"), { recursive: true });
    writeFileSync(join(scratch, "leftover.bin"), "x");
    writeFileSync(join(tmpDir, "someone-elses.sock"), "x");
    const config = { libraryRoots: [library], workRoot, tmpDir };
    await prepareDataFolders(config);
    assert.ok(existsSync(workRoot));
    assert.deepEqual(readdirSync(scratch), []);
    assert.ok(existsSync(join(tmpDir, "someone-elses.sock")), "a shared temp folder such as /tmp keeps everything else");

    symlinkSync(join(root, "read-aloud"), join(root, "linked-data"));
    await assert.rejects(prepareDataFolders({ ...config, tmpDir: join(root, "linked-data") }), /must not be, or contain/);

    await assert.rejects(prepareDataFolders({ ...config, tmpDir: join(root, "read-aloud") }), /must not be, or contain/);
    await assert.rejects(prepareDataFolders({ ...config, tmpDir: join(library, "tmp") }), /inside a library/);
    await assert.rejects(prepareDataFolders({ ...config, tmpDir: "/" }), /filesystem root/);
    assert.ok(existsSync(workRoot), "a refused temp folder deletes nothing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("toolchain: a missing ffmpeg is a startup error", async () => {
  await assert.rejects(checkFfmpeg({ PATH: "/nonexistent" }), /ffmpeg was not found on the PATH/);
});
