import { createServer } from "node:http";
import { createRequire } from "node:module";
import { randomUUID, randomBytes, createCipheriv } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const require = createRequire(new URL("server/package.json", root));
const { Pool } = require("pg");
const { hash } = require("bcryptjs");
process.loadEnvFile(fileURLToPath(new URL("server/.env", root)));
const database = new URL(process.env.DATABASE_URL);
if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "[::1]"].includes(database.hostname) || /prod/i.test(database.pathname)) {
  throw new Error("This fixture only supports a local development database");
}
const pool = new Pool({ connectionString: database.href });
const fixtureKey = randomBytes(32);
const children = [];
const origin = "http://127.0.0.1:6275";
const escape = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const releases = [
  {
    id: "rich",
    title: "Pride and Prejudice - illustrated [EPUB]",
    booktitle: "Pride and Prejudice",
    author: "Jane Austen",
    isbn: "978-0-14-143951-8",
    language: "en",
  },
  { id: "asin", title: "Pride and Prejudice - source edition [EPUB]", booktitle: "Pride and Prejudice", isbn: "ASIN:B00FIXTURE1", language: "en" },
  {
    id: "partial",
    title: "Pride and Prejudice - annotated [EPUB]",
    author: "Jane Austen; Synthetic Edition Editor With a Long Name",
    language: "en",
  },
  { id: "missing", title: "Pride and Prejudice [EPUB]" },
  {
    id: "long",
    title: "Pride and Prejudice: letters, annotations and historical context for the modern reader - long title [EPUB]",
    booktitle: "Pride and Prejudice",
    author: "Jane Austen; Eleanor Elizabeth Ashworth and the Public-Domain Editorial Collective",
    language: "en",
  },
  { id: "unsafe", title: "Pride and Prejudice - unsafe page omitted [EPUB]", author: "Jane Austen", isbn: "9780141439519", unsafe: true },
];
const feed = `<?xml version="1.0"?><rss version="2.0" xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/"><channel><title>Synthetic bibliography</title>${releases
  .map(
    (release) =>
      `<item><title>${escape(release.title)}</title><guid>${release.id}</guid><link>${origin}/download/${release.id}</link>${release.id === "missing" ? "" : `<comments>${origin}/details/${release.id}${release.unsafe ? "?apikey=synthetic-secret" : ""}</comments>`}<size>3100000</size><pubDate>Fri, 04 Dec 2026 12:00:00 GMT</pubDate>${Object.entries(
        release,
      )
        .filter(([name]) => ["booktitle", "author", "isbn", "language"].includes(name))
        .map(([name, value]) => `<newznab:attr name="${name}" value="${escape(value)}"/>`)
        .join("")}<newznab:attr name="format" value="epub"/></item>`,
  )
  .join("")}</channel></rss>`;

let userId;
let indexerId;
let stopping = false;
const server = createServer((request, response) => {
  const url = new URL(request.url, origin);
  if (url.pathname === "/api") {
    response.setHeader("Content-Type", "application/rss+xml");
    response.end(url.searchParams.get("t") === "caps" ? '<caps><server title="Synthetic bibliography"/></caps>' : feed);
  } else if (url.pathname.startsWith("/details/")) {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end("<h1>Synthetic source details</h1><p>Public-domain title, synthetic release metadata. No downloadable files.</p>");
  } else {
    response.writeHead(404).end("No downloadable book files are served");
  }
});

async function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  server.close();
  if (indexerId) await pool.query("delete from request_indexers where id = $1", [indexerId]);
  if (userId) await pool.query("delete from users where id = $1", [userId]);
  await pool.end();
}

process.once("SIGINT", () => {
  void stop();
});
process.once("SIGTERM", () => {
  void stop();
});

try {
  for (const port of [6264, 6265]) {
    const probe = createServer();
    await new Promise((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
  }
  const automatic = await pool.query(
    "select key from app_settings where key in ('book_request_auto_grab_enabled', 'book_request_auto_search_enabled') and value = 'true'",
  );
  if (automatic.rowCount) throw new Error("Use a development database with automatic request searching and grabbing off");
  const enabled = await pool.query("select id from request_indexers where enabled = true");
  if (enabled.rowCount)
    throw new Error("Use an isolated development database with no enabled indexers; this fixture never disables existing sources");
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(6275, "127.0.0.1", resolve);
  });
  const username = `release-fixture-${randomUUID().slice(0, 8)}`;
  const password = randomUUID();
  userId = (
    await pool.query("insert into users (username, name, password_hash, is_superuser) values ($1, $2, $3, true) returning id", [
      username,
      "Release metadata fixture",
      await hash(password, 10),
    ])
  ).rows[0].id;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fixtureKey, iv);
  const encrypted = Buffer.concat([cipher.update("synthetic-secret"), cipher.final()]);
  const credential = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
  indexerId = (
    await pool.query(
      "insert into request_indexers (name, adapter_type, base_url, credentials_enc, allow_private_address, categories, color) values ($1, 'newznab', $2, $3, true, $4, 'teal') returning id",
      ["Synthetic bibliography", origin, credential, JSON.stringify({ ebook: [], audiobook: [] })],
    )
  ).rows[0].id;
  const requestId = (
    await pool.query(
      "insert into book_requests (user_id, media_kind, status, title, authors, preferred_formats, dedupe_key) values ($1, 'ebook', 'approved', $2, $3, $4, $5) returning id",
      [userId, "Pride and Prejudice", JSON.stringify(["Jane Austen"]), JSON.stringify(["epub"]), `fixture:${randomUUID()}`],
    )
  ).rows[0].id;
  children.push(
    spawn(process.execPath, ["--watch", "--require", fileURLToPath(new URL("scripts/fixtures/release-metadata-api.cjs", root)), "dist/main.js"], {
      cwd: fileURLToPath(new URL("server/", root)),
      env: { ...process.env, HOST: "127.0.0.1", PORT: "6264", BOOK_REQUEST_ENCRYPTION_KEY: fixtureKey.toString("hex") },
      stdio: ["ignore", "ignore", "inherit"],
    }),
  );
  children.push(
    spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "6265", "--bypass-lock"], {
      cwd: fileURLToPath(new URL("client/", root)),
      env: { ...process.env, BOOKORBIT_API_TARGET: "http://127.0.0.1:6264" },
      stdio: ["ignore", "ignore", "inherit"],
    }),
  );
  for (const child of children) {
    child.once("error", (error) => {
      console.error(error.message);
      process.exitCode = 1;
      void stop();
    });
    child.once("exit", () => {
      if (!stopping) {
        console.error("A fixture server stopped unexpectedly");
        process.exitCode = 1;
        void stop();
      }
    });
  }
  let ready = false;
  for (let attempt = 0; attempt < 60 && !stopping; attempt++) {
    try {
      const responses = await Promise.all([fetch("http://127.0.0.1:6264/api/v1/health"), fetch("http://127.0.0.1:6265")]);
      if (responses.every((response) => response.ok)) {
        ready = true;
        break;
      }
    } catch {
      /* The fixture servers are still starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error("The local fixture stack did not start");
  console.log(JSON.stringify({ username, password, url: `http://localhost:6265/requests/${requestId}/releases`, requestId, indexerId }));
  console.log("Only synthetic Newznab metadata is served. Stop with Ctrl+C to remove the temporary user, request, and source.");
} catch (error) {
  await stop();
  throw error;
}
