#!/usr/bin/env node

// Rewrites the copy of Google's attestation revocation list that ships with the server.
// Run it before a release. It stops if Google appears to have withdrawn many revocations at once;
// after checking that it really has, run it again with --accept-withdrawals.

import { readFileSync, writeFileSync } from "node:fs";

const STATUS_URL = "https://android.googleapis.com/attestation/status";
const target = new URL("../server/src/modules/app-attest/google-revoked-serials.ts", import.meta.url);
// Google has withdrawn a couple of dozen in a week; far more than that is more likely a bad answer.
const MAX_WITHDRAWN = 50;

// Google's caches hand out copies that are days old, some still naming revocations since withdrawn.
const response = await fetch(`${STATUS_URL}?t=${Date.now()}`, { signal: AbortSignal.timeout(30_000) });
if (!response.ok) throw new Error(`status list answered ${response.status}`);
const modified = new Date(response.headers.get("last-modified") ?? "");
if (Number.isNaN(modified.getTime())) throw new Error("status list does not say when it was last modified");
const { entries } = await response.json();
const serials = [
  ...new Set(
    Object.entries(entries ?? {})
      // The same two the server refuses from the live list.
      .filter(([, entry]) => entry?.status === "REVOKED" || entry?.status === "SUSPENDED")
      .map(([serial]) => serial.toLowerCase().replace(/^0+(?=.)/, "")),
  ),
].sort();
const malformed = serials.find((serial) => !/^[0-9a-f]+$/.test(serial));
if (malformed !== undefined) throw new Error(`status list has a serial that is not hex: ${JSON.stringify(malformed.slice(0, 80))}`);

let current = "";
try {
  current = readFileSync(target, "utf8");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const shipped = [...current.matchAll(/^ {2}'([0-9a-f]+)',$/gm)].map((match) => match[1]);
const shippedModified = new Date(current.match(/ as of (.+)\.$/m)?.[1] ?? "");
if (current !== "" && (shipped.length === 0 || Number.isNaN(shippedModified.getTime()))) {
  throw new Error("cannot read the shipped copy, so the answer cannot be compared with it");
}
if (modified < shippedModified) throw new Error(`got a copy from ${modified.toUTCString()}, older than the one shipped`);
if (serials.length === 0) throw new Error("status list names no revoked serial");
const listed = new Set(serials);
const withdrawn = shipped.filter((serial) => !listed.has(serial)).length;
if (withdrawn > MAX_WITHDRAWN && !process.argv.includes("--accept-withdrawals")) {
  throw new Error(`${withdrawn} shipped revocations are missing from the answer; see --accept-withdrawals`);
}

writeFileSync(
  target,
  `/**
 * Serial numbers Google has revoked, from ${STATUS_URL}
 * as of ${modified.toUTCString()}.
 * Written by scripts/update-android-revocations.mjs; do not edit by hand.
 */
export const GOOGLE_REVOKED_SERIALS: readonly string[] = [
${serials.map((serial) => `  '${serial}',`).join("\n")}
];
`,
);
const before = new Set(shipped);
const added = serials.filter((serial) => !before.has(serial)).length;
console.log(`${serials.length} serials as of ${modified.toUTCString()}: ${added} added, ${withdrawn} withdrawn`);
