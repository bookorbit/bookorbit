import { THEME } from "./theme.mjs";
import { round, seededRandom } from "./format.mjs";

// Everything the night sky needs from <defs>. Shapes below refer to these by id.
export const SKY_DEFS = `<linearGradient id="sky" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="${THEME.skyTop}"/><stop offset="1" stop-color="${THEME.skyBottom}"/></linearGradient>
<radialGradient id="nebulaBlue"><stop offset="0" stop-color="#4f7bff" stop-opacity=".24"/><stop offset="1" stop-color="#4f7bff" stop-opacity="0"/></radialGradient>
<radialGradient id="nebulaViolet"><stop offset="0" stop-color="#8a6bff" stop-opacity=".13"/><stop offset="1" stop-color="#8a6bff" stop-opacity="0"/></radialGradient>
<radialGradient id="galacticBand"><stop offset="0" stop-color="#9db8ff" stop-opacity=".085"/><stop offset=".6" stop-color="#9db8ff" stop-opacity=".03"/><stop offset="1" stop-color="#9db8ff" stop-opacity="0"/></radialGradient>
<radialGradient id="starHalo"><stop offset="0" stop-color="#dbe6ff" stop-opacity=".5"/><stop offset="1" stop-color="#dbe6ff" stop-opacity="0"/></radialGradient>
<linearGradient id="spikeH" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="spikeV" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<radialGradient id="planetBody" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff1d0"/><stop offset=".45" stop-color="#f1bf72"/><stop offset="1" stop-color="#a8691f"/></radialGradient>
<linearGradient id="planetShade" x1=".2" y1=".1" x2=".95" y2="1"><stop offset="0" stop-color="#1a0a00" stop-opacity="0"/><stop offset=".55" stop-color="#1a0a00" stop-opacity="0"/><stop offset="1" stop-color="#1a0a00" stop-opacity=".55"/></linearGradient>
<radialGradient id="planetGlow"><stop offset="0" stop-color="${THEME.gold}" stop-opacity=".34"/><stop offset="1" stop-color="${THEME.gold}" stop-opacity="0"/></radialGradient>
<linearGradient id="orbitFade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${THEME.blueHi}" stop-opacity="0"/><stop offset=".4" stop-color="${THEME.blueHi}" stop-opacity=".2"/><stop offset=".6" stop-color="${THEME.blueHi}" stop-opacity=".2"/><stop offset="1" stop-color="${THEME.blueHi}" stop-opacity="0"/></linearGradient>
<filter id="softHole" filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%"><feGaussianBlur stdDeviation="5"/></filter>
<clipPath id="lowerHalf"><rect x="-60" y="0" width="120" height="60"/></clipPath>`;

// A bright star as a telescope sees it: a hot core, a soft halo and fine diffraction spikes.
export function starGlyph(cx, cy, scale = 1, opacity = 1) {
  const reach = 10 * scale;
  return (
    `<g opacity="${opacity}"><circle cx="${round(cx)}" cy="${round(cy)}" r="${round(8 * scale)}" fill="url(#starHalo)"/>` +
    `<rect x="${round(cx - reach)}" y="${round(cy - 0.5)}" width="${round(reach * 2)}" height="1" fill="url(#spikeH)"/>` +
    `<rect x="${round(cx - 0.5)}" y="${round(cy - reach)}" width="1" height="${round(reach * 2)}" fill="url(#spikeV)"/>` +
    `<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(1.7 * scale)}" fill="#fff"/></g>`
  );
}

function annulus(outerX, outerY, innerX, innerY) {
  const ellipse = (rx, ry) => `M${round(-rx)} 0A${round(rx)} ${round(ry)} 0 1 0 ${round(rx)} 0A${round(rx)} ${round(ry)} 0 1 0 ${round(-rx)} 0Z`;
  return ellipse(outerX, outerY) + ellipse(innerX, innerY);
}

// A ringed gold planet, the logo's mark of "now". The ring passes behind the sphere on its far side and
// in front of it on the near side, and the sphere is lit from the upper left.
export function planet(cx, cy, radius = 5.2, tilt = -20) {
  const outerX = radius * 2.45;
  const outerY = radius * 0.62;
  const ring = annulus(outerX, outerY, radius * 1.78, radius * 0.44);
  const edge = `<ellipse rx="${round(outerX)}" ry="${round(outerY)}" fill="none" stroke="#f6d393" stroke-width=".6"`;
  return (
    `<g transform="translate(${round(cx)} ${round(cy)})"><circle r="${round(radius * 2.7)}" fill="url(#planetGlow)"/><g transform="rotate(${tilt})">` +
    `<path d="${ring}" fill="#d99a48" fill-opacity=".6" fill-rule="evenodd"/>` +
    `<circle r="${radius}" fill="url(#planetBody)"/><circle r="${radius}" fill="url(#planetShade)"/>` +
    `<g clip-path="url(#lowerHalf)"><path d="${ring}" fill="#f0bd6d" fill-rule="evenodd"/>${edge} stroke-opacity=".8"/></g></g></g>`
  );
}

// A distant, cool planet on a hairline orbit: scenery, deliberately not gold so gold keeps meaning "now".
function orbit({ cx, cy, rx, ry, rotate, planetAt }) {
  const radians = (rotate * Math.PI) / 180;
  const angleOf = ([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    return Math.atan2((-dx * Math.sin(radians) + dy * Math.cos(radians)) / ry, (dx * Math.cos(radians) + dy * Math.sin(radians)) / rx);
  };
  let markup = `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" transform="rotate(${rotate} ${cx} ${cy})" fill="none" stroke="url(#orbitFade)" stroke-width="1"/>`;
  if (planetAt) {
    const angle = angleOf(planetAt);
    const px = rx * Math.cos(angle);
    const py = ry * Math.sin(angle);
    const x = cx + px * Math.cos(radians) - py * Math.sin(radians);
    const y = cy + px * Math.sin(radians) + py * Math.cos(radians);
    markup += `<circle cx="${round(x)}" cy="${round(y)}" r="7" fill="url(#starHalo)" opacity=".5"/><circle cx="${round(x)}" cy="${round(y)}" r="2" fill="#cfdcff"/>`;
  }
  return markup;
}

const STAR_COLOURS = ["#cfdcff", "#cfdcff", "#f2f6ff", "#f2f6ff", "#ffe8c8", "#ffd9a0"];

// One star per this many square pixels. A sky this sparse reads as a handful of deliberate stars; any denser
// and the dim ones turn into dust on the card.
const AREA_PER_STAR = 12_000;
const MIN_GAP = 30;
const MAX_BRIGHT = 2;
const BRIGHT_GAP = 160;
const EDGE_INSET_BRIGHT = 28;
const EDGE_INSET = 9;
const EDGE_REACH = 70;

function pick(random, list) {
  return list[Math.floor(random() * list.length)];
}

// Stars thicken along a faint diagonal band, as they do along the Milky Way, and brightness follows a steep
// power law: a few stand out, the rest are plain points. Nothing sits closer than MIN_GAP to its neighbour.
function starfield(width, height, seed, blocked) {
  const random = seededRandom(seed);
  const tilt = (-20 * Math.PI) / 180;
  const spread = height * 0.3;
  const density = (x, y) => {
    const along = -(x - width * 0.55) * Math.sin(tilt) - (y - height * 0.5) * Math.cos(tilt);
    return 0.35 + 0.65 * Math.exp(-((along / spread) ** 2));
  };

  const target = Math.round((width * height) / AREA_PER_STAR);
  const placed = [];
  const bright = [];
  let markup = "";

  for (let tries = 0; tries < 4000 && placed.length < target; tries += 1) {
    const x = random() * width;
    const y = random() * height;
    const magnitude = random() ** 3;
    if (random() > density(x, y)) continue;
    if (x < EDGE_INSET || x > width - EDGE_INSET || y < EDGE_INSET || y > height - EDGE_INSET) continue;
    if (placed.some(([px, py]) => Math.hypot(px - x, py - y) < MIN_GAP)) continue;

    if (magnitude > 0.97 && bright.length < MAX_BRIGHT) {
      // A bright star has spikes, so it needs room from the card edge and from any text near it.
      const inset = EDGE_INSET_BRIGHT;
      if (x < inset || x > width - inset || y < inset || y > height - inset) continue;
      if (blocked(x, y, 30, true) || bright.some(([bx, by]) => Math.hypot(bx - x, by - y) < BRIGHT_GAP)) continue;
      bright.push([x, y]);
      markup += starGlyph(x, y, 0.55 + random() * 0.2, 0.85);
    } else if (magnitude > 0.6) {
      if (blocked(x, y, 11)) continue;
      const radius = 1.05 + random() * 0.4;
      markup += `<circle cx="${round(x)}" cy="${round(y)}" r="${round(radius * 3.4)}" fill="url(#starHalo)" opacity=".3"/>`;
      markup += `<circle cx="${round(x)}" cy="${round(y)}" r="${round(radius)}" fill="${pick(random, STAR_COLOURS)}" opacity="${round(0.7 + random() * 0.25)}"/>`;
    } else {
      if (blocked(x, y, 9)) continue;
      markup += `<circle cx="${round(x)}" cy="${round(y)}" r="${round(0.7 + random() * 0.3)}" fill="${pick(random, STAR_COLOURS)}" opacity="${round(0.45 + random() * 0.3)}"/>`;
    }
    placed.push([x, y]);
  }

  return markup;
}

// Hairline orbits are scenery, so they fade out around every label instead of running through it. The hole is
// wider than the label and feathered, so a line dissolves before the text rather than stopping against it.
function orbitLayer(orbits, labels, width, height) {
  if (orbits.length === 0) return "";
  const holes = labels
    .map(([x, y, w, h]) => {
      // A label close to the card edge clears the orbit all the way to it: a short tail between the two would read as a stray dash.
      const left = x < EDGE_REACH ? -20 : x - 14;
      const right = x + w > width - EDGE_REACH ? width + 20 : x + w + 14;
      return `<rect x="${round(left)}" y="${round(y - 7)}" width="${round(right - left)}" height="${round(h + 14)}" rx="8" fill="#000"/>`;
    })
    .join("");
  return (
    `<mask id="orbitMask" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#fff"/><g filter="url(#softHole)">${holes}</g></mask>` +
    `<g mask="url(#orbitMask)">${orbits.map(orbit).join("")}</g>`
  );
}

export function skyBackdrop({ width, height, seed, keepClear, keepClearAt, orbits, labels }) {
  // `keepClearAt` also learns whether the star is a bright one: its spikes read as a mark of their own, so a plot can refuse those and still keep dim stars.
  const blocked = (x, y, pad, bright = false) =>
    keepClear.some(([bx, by, bw, bh]) => x > bx - pad && x < bx + bw + pad && y > by - pad && y < by + bh + pad) || keepClearAt?.(x, y, bright);
  return (
    `<rect width="${width}" height="${height}" fill="url(#sky)"/>` +
    `<ellipse cx="${round(width * 0.9)}" cy="${round(-height * 0.04)}" rx="${round(width * 0.5)}" ry="${round(height * 0.78)}" fill="url(#nebulaBlue)"/>` +
    `<ellipse cx="${round(width * 0.03)}" cy="${round(height * 1.03)}" rx="${round(width * 0.46)}" ry="${round(height * 0.62)}" fill="url(#nebulaViolet)"/>` +
    `<ellipse cx="${round(width * 0.55)}" cy="${round(height * 0.5)}" rx="${round(width * 0.62)}" ry="${round(height * 0.2)}" transform="rotate(-20 ${round(width * 0.55)} ${round(height * 0.5)})" fill="url(#galacticBand)"/>` +
    orbitLayer(orbits, labels, width, height) +
    starfield(width, height, seed, blocked)
  );
}
