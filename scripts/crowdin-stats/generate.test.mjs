import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSoundSvg, declaredSize } from "../chart-kit/test-utils.mjs";
import {
  computeLayout,
  extractLanguages,
  fetchCrowdinApiProgress,
  fetchStats,
  generateSvg,
  parseArguments,
  tierOf,
  wrapLanguages,
} from "./generate.mjs";
import { flagCodeFor, renderFlag } from "./flags.mjs";

function language(id, name, translationProgress, translated = 0, total = 0) {
  return { data: { languageId: id, language: name ? { name } : undefined, translationProgress, phrases: { translated, total } } };
}

const sampleStats = {
  progress: [
    language("de", "German", "100%", 15616, 15616),
    language("en", "English", "100%", 15616, 15616),
    language("nl", "Dutch", "61%", 9526, 15616),
    language("pt-BR", "Portuguese, Brazilian", "90%", 14054, 15616),
    language("sl", "Slovenian", "61%", 9526, 15616),
    language("tr", "Turkish", "0%", 0, 15616),
  ],
};

test("parseArguments parses flags", () => {
  const options = parseArguments(["--out", "custom.svg", "--url", "https://example.com/stats.json"]);
  assert.equal(options.outputPath, "custom.svg");
  assert.equal(options.statsUrl, "https://example.com/stats.json");
});

test("parseArguments rejects unknown flags and missing values", () => {
  assert.throws(() => parseArguments(["--nope", "x"]), /Unknown argument/);
  assert.throws(() => parseArguments(["--out"]), /Missing value for --out/);
});

test("parseArguments accepts a project override", () => {
  assert.equal(parseArguments([]).projectId, "912891");
  assert.equal(parseArguments(["--project", "42"]).projectId, "42");
});

test("fetchStats reads live progress from the Crowdin API when a token is available", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, authorization: init.headers.Authorization });
    return new Response(JSON.stringify({ data: [language("de", "German", 93, 4921, 5322)] }));
  };

  const { stats, source } = await fetchStats({ token: "secret-token", fetchImpl });

  assert.equal(source, "Crowdin API");
  assert.match(calls[0].url, /\/projects\/912891\/languages\/progress/);
  assert.equal(calls[0].authorization, "Bearer secret-token");
  // The API payload is remapped into the badge feed shape the generator expects.
  assert.equal(stats.progress[0].data.languageId, "de");
  assert.equal(extractLanguages(stats)[0].percent, 93);
});

test("fetchStats falls back to the cached badge feed when no token is set", async () => {
  let requested;
  const fetchImpl = async (url) => {
    requested = url;
    return new Response(JSON.stringify(sampleStats));
  };

  const { stats, source } = await fetchStats({ fetchImpl });

  assert.equal(source, "cached badge feed");
  assert.match(requested, /badges\.awesome-crowdin\.com/);
  assert.equal(stats.progress.length, sampleStats.progress.length);
});

test("fetchCrowdinApiProgress rejects failed requests and malformed payloads", async () => {
  await assert.rejects(() => fetchCrowdinApiProgress("token", { fetchImpl: async () => new Response("nope", { status: 500 }) }), /HTTP 500/);
  await assert.rejects(
    () => fetchCrowdinApiProgress("token", { fetchImpl: async () => new Response(JSON.stringify({ unexpected: true })) }),
    /Invalid Crowdin progress response format/,
  );
});

test("extractLanguages pins the source language first and sorts targets by progress", () => {
  const languages = extractLanguages(sampleStats);
  assert.deepEqual(
    languages.map((item) => item.id),
    ["en", "de", "pt-BR", "nl", "sl", "tr"],
  );
  assert.equal(languages[0].isSource, true);
  assert.equal(languages[0].percent, 100);
  assert.equal(languages[1].isSource, false);
  assert.deepEqual([languages[3].name, languages[4].name], ["Dutch", "Slovenian"], "ties fall back to alphabetical order");
});

test("extractLanguages names regional variants for a card and reads string counts", () => {
  const names = Object.fromEntries(
    extractLanguages({
      progress: [
        language("pt-BR", "Portuguese, Brazilian", "90%"),
        language("zh-CN", "Chinese Simplified", "62%"),
        language("zh-TW", "Chinese Traditional", "61%"),
        language("fr-CA", "French, Canadian", "10%"),
      ],
    }).map((item) => [item.id, item.name]),
  );

  assert.deepEqual(names, {
    "pt-BR": "Portuguese (BR)",
    "zh-CN": "Chinese (Simplified)",
    "zh-TW": "Chinese (Traditional)",
    "fr-CA": "French (Canadian)",
  });

  const [german] = extractLanguages({ progress: [language("de", "German", "96%", 15000, 15616)] });
  assert.equal(german.totalStrings, 15616);
  assert.equal(german.translatedStrings, 15000);
});

test("extractLanguages names languages itself when the API payload carries only an id", () => {
  const [german, unknown] = extractLanguages({ progress: [language("de", undefined, "50%"), { data: { languageId: "xx-ZZ" } }] });
  assert.equal(german.name, "German");
  assert.equal(unknown.name.length > 0, true);
  assert.equal(unknown.percent, 0, "missing progress reads as zero");
  assert.equal(unknown.totalStrings, 0);
});

test("extractLanguages clamps and parses progress from either feed", () => {
  const percents = extractLanguages({
    progress: [language("a", "A", "250%"), language("b", "B", -4), language("c", "C", "abc"), language("d", "D", 61.7)],
  }).map((item) => [item.id, item.percent]);
  assert.deepEqual(Object.fromEntries(percents), { a: 100, b: 0, c: 0, d: 61 });
});

test("tierOf groups languages by how close they are to done", () => {
  assert.deepEqual([100, 99, 98, 80, 79, 1, 0].map(tierOf), [0, 0, 1, 1, 2, 2, 3]);
});

test("wrapLanguages keeps a list on one line while it fits and wraps it when it does not", () => {
  const named = (...names) => names.map((name) => ({ id: name.slice(0, 2).toLowerCase(), name }));
  const one = wrapLanguages(named("Indonesian", "Slovak", "Turkish"), 236);
  assert.equal(one.length, 1);
  assert.deepEqual(
    one[0].map((item) => item.name),
    ["Indonesian", "Slovak", "Turkish"],
  );
  assert.equal(one[0][0].offset, 0);
  assert.ok(one[0][1].offset > one[0][0].offset && one[0][2].offset > one[0][1].offset, "each item starts after the previous one");

  const wrapped = wrapLanguages(named("Indonesian", "Slovak", "Turkish", "Vietnamese", "Hungarian", "Estonian"), 236);
  assert.ok(wrapped.length > 1);
  assert.equal(wrapped.flat().length, 6, "every language survives the wrap");
  assert.ok(
    wrapped.every((line) => line[0].offset === 0),
    "every line starts at the left edge",
  );
  assert.deepEqual(wrapLanguages([], 236), []);
});

const targetsOf = (...percents) => percents.map((percent, index) => ({ id: `l${index}`, name: `Lang ${index}`, percent, isSource: false }));

test("computeLayout puts the tiers in two columns that are as close in height as possible", () => {
  const layout = computeLayout(targetsOf(100, 100, ...Array(7).fill(95), ...Array(12).fill(50), 0, 0, 0));
  const names = layout.columns.map((column) => column.map((group) => group.label));

  assert.deepEqual(names, [["Complete", "Almost there", "Needs translators"], ["In progress"]]);
  // Complete (2 rows), Almost there (7 rows) and Needs translators (1 line), each with its header and trailing gap.
  assert.equal(layout.height, 190 + (32 + 2 * 24 + 12) + (32 + 7 * 24 + 12) + (32 + 24 + 12) + 24, "the taller column decides the height");
});

test("computeLayout keeps tier order inside a column and omits empty tiers", () => {
  const layout = computeLayout(targetsOf(100, 50));
  const order = layout.columns.flat().map((group) => group.label);

  assert.deepEqual([...order].sort(), ["Complete", "In progress"]);
  for (const column of layout.columns) {
    const indexes = column.map((group) => group.index);
    assert.deepEqual(
      indexes,
      [...indexes].sort((a, b) => a - b),
    );
  }
});

test("computeLayout grows by one row per language and by one line per wrapped name", () => {
  const rows = (count) => computeLayout(targetsOf(...Array(count).fill(50))).height;
  assert.equal(rows(10) - rows(9), 24);

  const names = (count) =>
    computeLayout(
      Array.from({ length: count }, (_, index) => ({ id: `l${index}`, name: `A fairly long name ${index}`, percent: 0, isSource: false })),
    ).height;
  assert.ok(names(8) > names(1), "a long list of waiting languages wraps and adds lines");
});

test("computeLayout handles no languages", () => {
  const layout = computeLayout([]);
  assert.equal(layout.height, 160);
  assert.deepEqual(layout.columns, [[], []]);
});

test("generateSvg renders a sound card at its natural size", () => {
  const svg = generateSvg(sampleStats, { updatedAt: "2026-12-05" });

  assertSoundSvg(svg);
  assert.deepEqual(declaredSize(svg), { width: 720, height: computeLayout(extractLanguages(sampleStats).filter((item) => !item.isSource)).height });
  assert.match(svg, />Translations</);
  assert.match(svg, />Crowdin</);
  assert.match(svg, />Updated Dec 5, 2026</);
  assert.equal(svg, generateSvg(sampleStats, { updatedAt: "2026-12-05" }), "the same data renders the same card");
});

test("generateSvg lists every target language with its percentage and leaves the source out", () => {
  const svg = generateSvg(sampleStats);

  for (const name of ["German", "Dutch", "Portuguese (BR)", "Slovenian"]) assert.match(svg, new RegExp(`>${name.replace(/[()]/g, "\\$&")}<`));
  assert.match(svg, />90%</);
  assert.match(svg, />61%</);
  assert.doesNotMatch(svg, />English</);
  assert.doesNotMatch(svg, />EN</);
});

test("generateSvg leads with the average of the target languages and the string count", () => {
  const svg = generateSvg(sampleStats);

  assert.match(svg, />62%</, "mean of 100, 90, 61, 61 and 0");
  assert.match(svg, />5-language average</);
  assert.match(svg, />15,616</);
  assert.match(svg, />interface strings</);
  assert.match(svg, />2</, "languages at 80% or more");
  assert.match(svg, />languages at 80% or more</);
});

test("generateSvg skips the string count when Crowdin does not report one", () => {
  const svg = generateSvg({ progress: [language("de", "German", "50%")] });

  assert.doesNotMatch(svg, />interface strings</);
  assertSoundSvg(svg);
});

test("generateSvg marks languages without translators and only the tiers that exist", () => {
  const svg = generateSvg(sampleStats);
  assert.match(svg, />Needs translators</);
  assert.match(svg, />Help wanted</);
  assert.match(svg, />Turkish</);

  const done = generateSvg({ progress: [language("de", "German", "100%", 1, 1)] });
  assert.match(done, />Complete</);
  for (const label of ["Almost there", "In progress", "Needs translators", "Help wanted"]) assert.doesNotMatch(done, new RegExp(`>${label}<`));
});

test("generateSvg draws the summary strip in tier order whatever the column split", () => {
  const svg = generateSvg(sampleStats);
  const drawn = [...svg.matchAll(/<rect x="([\d.]+)" y="140" width="[\d.]+" height="7" rx="3.5" fill="(#[0-9a-f]+)"/g)];
  const strip = drawn.slice(drawn.length / 2); // each segment is drawn twice: a blurred glow, then the sharp copy

  assert.deepEqual(
    strip.map((match) => match[2]),
    ["#5ad69a", "#5b8cff", "#8a7cff", "#6a77a8"],
  );
  const xs = strip.map((match) => Number(match[1]));
  assert.deepEqual(
    xs,
    [...xs].sort((a, b) => a - b),
    "segments run left to right in tier order",
  );
});

test("generateSvg keeps every row inside its column", () => {
  const svg = generateSvg(sampleStats);
  for (const [, x1, x2] of svg.matchAll(/<line x1="([\d.]+)" y1="[\d.]+" x2="([\d.]+)" y2="[\d.]+" stroke="#6a77a8" stroke-opacity="\.7"/g)) {
    assert.ok(Number(x1) >= 28 && Number(x2) <= 692, `a track ran outside the card: ${x1} to ${x2}`);
  }
});

test("generateSvg truncates names that would collide with the progress bar", () => {
  const svg = generateSvg({ progress: [language("xx", "A".repeat(120), "50%")] });
  assert.match(svg, /…/);
  assert.doesNotMatch(svg, /A{40}/);
});

test("generateSvg escapes language names and handles empty data", () => {
  const svg = generateSvg({ progress: [language("xx", "A & B <Test>", "10%")] });
  assert.match(svg, /A &amp; B &lt;Test&gt;/);
  assert.doesNotMatch(svg, /A & B <Test>/);

  const empty = generateSvg({ progress: [] });
  assertSoundSvg(empty);
  assert.match(empty, /No translation data/);
  assert.deepEqual(declaredSize(empty), { width: 720, height: 160 });
});

test("flags map exact language ids and never lend a regional variant another country", () => {
  assert.equal(flagCodeFor("pt-BR"), "br");
  assert.equal(flagCodeFor("ES-es"), "es");
  assert.equal(flagCodeFor("zh-TW"), "tw");
  assert.equal(flagCodeFor("uk"), "ua");
  for (const id of ["pt-PT", "es-MX", "fr-CA", "xx"]) assert.equal(flagCodeFor(id), undefined, id);
});

test("renderFlag clips a known flag to a disc and falls back to a globe", () => {
  const style = { edge: "#fff", fill: "#222" };
  const flag = renderFlag("de", 10, 20, 16, style);
  assert.match(flag, /clip-path="url\(#flagDisc\)"/);
  assert.match(flag, /translate\(2 12\) scale\(0\.03125\)/);

  const globe = renderFlag("pt-PT", 10, 20, 16, style);
  assert.doesNotMatch(globe, /clip-path/);
  assert.match(globe, /<ellipse/);
});

test("generateSvg shows a flag beside every language instead of its code", () => {
  const svg = generateSvg(sampleStats, { updatedAt: "2026-12-05" });
  assert.equal(svg.match(/id="flagDisc"/g)?.length, 1);
  assert.equal(svg.match(/clip-path="url\(#flagDisc\)"/g)?.length, 5, "one per target language, in the rows and in the help wanted line");
  for (const code of ["DE", "NL", "PT-BR", "SL", "TR"]) assert.doesNotMatch(svg, new RegExp(`>${code}<`), code);
  assertSoundSvg(svg);

  const unmapped = generateSvg({ progress: [language("xx-YY", "Imaginary", "50%", 5, 10)] }, { updatedAt: "2026-12-05" });
  assert.doesNotMatch(unmapped, /clip-path="url\(#flagDisc\)"/);
  assert.match(unmapped, />Imaginary</);
});
