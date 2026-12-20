import { MONO, SANS, THEME } from "./theme.mjs";
import { escapeXml, round } from "./format.mjs";
import { SKY_DEFS, planet, skyBackdrop, starGlyph } from "./sky.mjs";

export { planet, starGlyph };

export function text(x, y, value, { size = 12, weight = 400, fill = THEME.text, anchor = "start", mono = false, opacity } = {}) {
  const attributes = [`x="${round(x)}"`, `y="${round(y)}"`, `font-size="${size}"`, `fill="${fill}"`];
  if (weight !== 400) attributes.push(`font-weight="${weight}"`);
  if (anchor !== "start") attributes.push(`text-anchor="${anchor}"`);
  if (mono) attributes.push('class="m"');
  if (opacity !== undefined) attributes.push(`opacity="${opacity}"`);
  return `<text ${attributes.join(" ")}>${escapeXml(value)}</text>`;
}

export function line(x1, y1, x2, y2, stroke, extra = "") {
  return `<line x1="${round(x1)}" y1="${round(y1)}" x2="${round(x2)}" y2="${round(y2)}" stroke="${stroke}" ${extra}/>`;
}

export function rect(x, y, width, height, { radius = 0, fill = "none", stroke, extra = "" } = {}) {
  const outline = stroke ? ` stroke="${stroke}"` : "";
  return `<rect x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" rx="${radius}" fill="${fill}"${outline} ${extra}/>`;
}

export function circle(x, y, radius, fill, extra = "") {
  return `<circle cx="${round(x)}" cy="${round(y)}" r="${round(radius)}" fill="${fill}" ${extra}/>`;
}

// The Lucide Galaxy glyph on a rounded tile, the same lockup the app sidebar uses. The glyph is scaled so
// its 2 unit stroke lands on 1.25px and is centred on the tile; its core takes the gold of "now".
const MARK_SIZE = 24;
const MARK_SCALE = 0.625;

function brandMark(x, y) {
  const inset = (MARK_SIZE - 24 * MARK_SCALE) / 2;
  return (
    `<rect x="${x + 0.5}" y="${y + 0.5}" width="${MARK_SIZE - 1}" height="${MARK_SIZE - 1}" rx="5" fill="url(#markTile)" stroke="${THEME.markEdge}"/>` +
    `<g transform="translate(${x + inset} ${y + inset}) scale(${MARK_SCALE})" fill="none" stroke="${THEME.markGlyph}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
    '<path d="M16.005 15.108a5.041 6.52 28.25 00-8.008-6.217 5.041 6.52 28.25 008.008 6.217A11.884 7.288-60.76 014.029 7.001"/>' +
    '<path d="M17 21h.01"/><path d="M7 3h.01"/><path d="M7.997 8.891a11.885 7.288-60.756 0111.977 8.107"/>' +
    `<circle cx="12" cy="12" r="1" fill="${THEME.gold}" stroke="${THEME.gold}"/></g>`
  );
}

// Title and right-hand note share one baseline; the mark is centred on the title's cap height.
export function header(width, title, right) {
  const baseline = 35;
  return (
    brandMark(28, 18) +
    text(62, baseline, title, { size: 14, weight: 600 }) +
    text(width - 28, baseline, right, { size: 12, fill: THEME.muted, anchor: "end" })
  );
}

// The large figure with up to three supporting figures to its right.
export function statBand(figure, caption, blocks) {
  let band = text(28, 94, figure, { size: 40, weight: 600 }) + text(28, 116, caption, { size: 12, fill: THEME.muted });
  band += line(196, 64, 196, 118, THEME.grid);
  for (const [x, value, label, fill] of blocks) {
    band += text(x, 92, value, { size: 20, weight: 600, fill: fill ?? THEME.text }) + text(x, 116, label, { size: 12, fill: THEME.muted });
  }
  return band;
}

// Regions the sky keeps clear of stars. Text is cleared automatically; these cover everything else.
export const KEEP_CLEAR = {
  header: [[20, 12, 230, 36]],
  statBand: [
    [24, 54, 152, 68],
    [190, 58, 14, 66],
  ],
};

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };

// Every <text> in the body, as an estimated box, so no star can ever land on a label.
export function textBoxes(body) {
  const boxes = [];
  for (const [, attributes, content] of body.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)) {
    const x = Number(/(?:^| )x="([-\d.]+)"/.exec(attributes)?.[1]);
    const y = Number(/ y="([-\d.]+)"/.exec(attributes)?.[1]);
    const size = Number(/font-size="([\d.]+)"/.exec(attributes)?.[1]);
    if (![x, y, size].every(Number.isFinite)) continue;

    const length = content.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => ENTITIES[entity]).length;
    const width = length * size * (/class="m"/.test(attributes) ? 0.62 : 0.6);
    const anchor = /text-anchor="(\w+)"/.exec(attributes)?.[1];
    const left = anchor === "end" ? x - width : anchor === "middle" ? x - width / 2 : x;
    boxes.push([left, y - size, width, size * 1.35]);
  }
  return boxes;
}

export function chartFrame({ width, height, title, description, body, defs = "", orbits = [], seed = 1, keepClear = [], keepClearAt }) {
  const clear = [...keepClear, ...textBoxes(body)];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">
<title id="title">${escapeXml(title)}</title>
<desc id="description">${escapeXml(description)}</desc>
<defs>
${SKY_DEFS}
<linearGradient id="markTile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22316a"/><stop offset="1" stop-color="#131c42"/></linearGradient>
<radialGradient id="haloBlue"><stop offset="0" stop-color="${THEME.blueHi}" stop-opacity=".45"/><stop offset="1" stop-color="${THEME.blueHi}" stop-opacity="0"/></radialGradient>
<filter id="glow" x="-10%" y="-60%" width="120%" height="220%"><feGaussianBlur stdDeviation="4"/></filter>
<filter id="glowSm" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.2"/></filter>
<clipPath id="card"><rect width="${width}" height="${height}" rx="16"/></clipPath>
${defs}
</defs>
<style>text{font-family:${SANS};font-variant-numeric:tabular-nums}.m{font-family:${MONO}}</style>
<g clip-path="url(#card)">
${skyBackdrop({ width, height, seed, keepClear: clear, keepClearAt, orbits, labels: textBoxes(body) })}
</g>
<rect x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="15.5" fill="none" stroke="${THEME.border}"/>
${body}
</svg>
`;
}

// Fritsch-Carlson tangents: the curve never overshoots into a value the data never had.
function monotoneTangents(points) {
  const count = points.length;
  const widths = [];
  const slopes = [];
  for (let i = 0; i < count - 1; i += 1) {
    widths[i] = points[i + 1][0] - points[i][0] || 1e-6;
    slopes[i] = (points[i + 1][1] - points[i][1]) / widths[i];
  }

  const tangents = [slopes[0]];
  for (let i = 1; i < count - 1; i += 1) tangents[i] = slopes[i - 1] * slopes[i] <= 0 ? 0 : (slopes[i - 1] + slopes[i]) / 2;
  tangents[count - 1] = slopes[count - 2];

  for (let i = 0; i < count - 1; i += 1) {
    if (slopes[i] === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const a = tangents[i] / slopes[i];
    const b = tangents[i + 1] / slopes[i];
    const magnitude = a * a + b * b;
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude);
      tangents[i] = scale * a * slopes[i];
      tangents[i + 1] = scale * b * slopes[i];
    }
  }

  return { widths, tangents };
}

// Monotone cubic interpolation, drawn as one Bezier per segment.
export function monotonePath(points) {
  const count = points.length;
  if (count < 2) return points.length ? `M${round(points[0][0])},${round(points[0][1])}` : "";

  const { widths, tangents } = monotoneTangents(points);
  let path = `M${round(points[0][0])},${round(points[0][1])}`;
  for (let i = 0; i < count - 1; i += 1) {
    const third = widths[i] / 3;
    path +=
      `C${round(points[i][0] + third)},${round(points[i][1] + tangents[i] * third)} ` +
      `${round(points[i + 1][0] - third)},${round(points[i + 1][1] - tangents[i + 1] * third)} ${round(points[i + 1][0])},${round(points[i + 1][1])}`;
  }
  return path;
}

// Where the curve monotonePath draws first reaches a height. Marks that sit on the line must be placed with
// this rather than with a straight line between two points, which the smooth curve does not follow. The
// control points sit at thirds of each segment, so x grows linearly with the Bezier parameter and only the
// height needs solving; a monotone segment crosses a height once, which makes bisection exact.
export function monotoneCrossing(points, targetY) {
  if (points.length < 2) return undefined;

  const { widths, tangents } = monotoneTangents(points);
  for (let i = 0; i < points.length - 1; i += 1) {
    const y0 = points[i][1];
    const y1 = points[i + 1][1];
    if ((targetY - y0) * (targetY - y1) > 0) continue;
    if (y0 === targetY) return { x: points[i][0], y: targetY };

    const third = widths[i] / 3;
    const c1 = y0 + tangents[i] * third;
    const c2 = y1 - tangents[i + 1] * third;
    const heightAt = (t) => {
      const u = 1 - t;
      return u * u * u * y0 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * y1;
    };

    const rising = y1 > y0;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 60; step += 1) {
      const middle = (low + high) / 2;
      if (heightAt(middle) < targetY === rising) low = middle;
      else high = middle;
    }
    return { x: points[i][0] + widths[i] * ((low + high) / 2), y: targetY };
  }
  return undefined;
}

// A line drawn as a luminous trajectory: a soft glow underneath and a crisp core on top.
export function trajectory(path, gradientId, width = 2) {
  return (
    `<path d="${path}" fill="none" stroke="url(#${gradientId})" stroke-width="${round(width * 2.8)}" stroke-linecap="round" opacity=".3" filter="url(#glow)"/>` +
    `<path d="${path}" fill="none" stroke="url(#${gradientId})" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"/>`
  );
}

// Blue for the past, warming to gold at the live end.
export function trailGradient(id, x1, x2) {
  return (
    `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${round(x1)}" y1="0" x2="${round(x2)}" y2="0">` +
    `<stop offset="0" stop-color="#4f7bff"/><stop offset=".55" stop-color="${THEME.blueHi}"/><stop offset=".86" stop-color="#f1dca4"/><stop offset="1" stop-color="${THEME.gold}"/></linearGradient>`
  );
}

export function areaGradient(id) {
  return (
    `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${THEME.blue}" stop-opacity=".34"/>` +
    `<stop offset=".7" stop-color="${THEME.blue}" stop-opacity=".07"/><stop offset="1" stop-color="${THEME.blue}" stop-opacity="0"/></linearGradient>`
  );
}
