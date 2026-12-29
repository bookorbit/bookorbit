import assert from "node:assert/strict";

// Checks the properties every generated card must keep: balanced markup, no unresolved
// values, no scripts or remote references, and none of the characters the repository bans.
export function assertSoundSvg(svg) {
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /);
  assert.match(svg, /<title id="title">[^<]+<\/title>/);
  assert.match(svg, /<desc id="description">[^<]+<\/desc>/);
  assert.doesNotMatch(svg, /NaN|undefined|Infinity|\[object/);
  assert.doesNotMatch(svg, /<script|<animate|<foreignObject|(?:href|src)=["']https?:/);
  assert.equal(svg.includes("\u2014"), false, "em dashes are not allowed");
  assertBalanced(svg);
}

export function assertBalanced(svg) {
  const stack = [];
  for (const [, closing, name, selfClosing] of svg.matchAll(/<(\/?)([A-Za-z][\w:-]*)(?:\s[^>]*?)?(\/?)>/g)) {
    if (selfClosing) continue;
    if (closing) {
      assert.equal(stack.pop(), name, `unexpected closing tag </${name}>`);
    } else {
      stack.push(name);
    }
  }
  assert.deepEqual(stack, [], "every tag must be closed");
}

export function declaredSize(svg) {
  const [, width, height] = /<svg [^>]*width="(\d+)" height="(\d+)" viewBox="0 0 \d+ \d+"/.exec(svg);
  return { width: Number(width), height: Number(height) };
}

// Samples the cubic Bezier segments of a path made by monotonePath, densely enough to measure how far a mark is from the drawn line.
export function sampleCurve(path, perSegment = 600) {
  const numbers = path.match(/-?\d+(?:\.\d+)?/g).map(Number);
  const samples = [];
  let [x0, y0] = numbers;
  for (let i = 2; i + 5 < numbers.length; i += 6) {
    const [ax, ay, bx, by, x1, y1] = numbers.slice(i, i + 6);
    for (let step = 0; step <= perSegment; step += 1) {
      const t = step / perSegment;
      const u = 1 - t;
      samples.push([
        u ** 3 * x0 + 3 * u * u * t * ax + 3 * u * t * t * bx + t ** 3 * x1,
        u ** 3 * y0 + 3 * u * u * t * ay + 3 * u * t * t * by + t ** 3 * y1,
      ]);
    }
    [x0, y0] = [x1, y1];
  }
  return samples;
}

export function distanceToCurve(path, [x, y]) {
  let nearest = Infinity;
  for (const [sx, sy] of sampleCurve(path, 4000)) nearest = Math.min(nearest, Math.hypot(sx - x, sy - y));
  return nearest;
}
