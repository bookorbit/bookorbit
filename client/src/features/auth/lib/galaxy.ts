// The sign-in pages' galaxy: a two-arm spiral wound the same way as the one in the logo, drawn star by star.
// Everything is seeded, so the same scene always gives the same picture.

export type Rgb = readonly [number, number, number]

export interface GalaxyPlacement {
  /** Centre and full width of the disc, in CSS pixels. */
  x: number
  y: number
  size: number
}

export interface GalaxyScene {
  width: number
  height: number
  pixelRatio: number
  /** Light on a dark sky, or ink on paper. */
  dark: boolean
  accent: Rgb
  foreground: Rgb
  split: boolean
}

export interface GalaxyLight {
  size: number
  /** Brightness of the disc, core included, seen face on. */
  disc: Float32Array
  /** Where the arms are thick with young stars. */
  knots: Float32Array
}

/** A star that brightens and fades in front of the finished picture. */
export interface Twinkle {
  /** Position as a share of the sky, 0 to 1. */
  x: number
  y: number
  /** Diameter in CSS pixels. */
  size: number
  color: string
  /** Its own pace and starting point, in seconds, so no two keep time together. */
  duration: number
  offset: number
}

const GRID = 512
const TAU = Math.PI * 2
/** How the flat disc is laid into the sky: leaned over, then rolled. */
const LEAN = 0.6
const ROLL = (-24 * Math.PI) / 180
/** The disc size the star count and star sizes were tuned at. */
const REFERENCE_SIZE = 1280
const MAX_STARS = 110_000

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value))
const mix = (from: Rgb, to: Rgb, amount: number): Rgb => [
  from[0] + (to[0] - from[0]) * amount,
  from[1] + (to[1] - from[1]) * amount,
  from[2] + (to[2] - from[2]) * amount,
]

function createRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), state | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const NOISE_SEED = 5

function hash(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(NOISE_SEED, 1442695041)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

function valueNoise(x: number, y: number): number {
  const column = Math.floor(x)
  const row = Math.floor(y)
  const fx = x - column
  const fy = y - row
  const u = fx * fx * (3 - 2 * fx)
  const v = fy * fy * (3 - 2 * fy)
  const a = hash(column, row)
  const b = hash(column + 1, row)
  const c = hash(column, row + 1)
  const d = hash(column + 1, row + 1)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

function cloud(x: number, y: number, octaves: number): number {
  let total = 0
  let weight = 0.5
  let frequency = 1
  let sum = 0
  for (let i = 0; i < octaves; i++) {
    total += weight * valueNoise(x * frequency + i * 17.3, y * frequency - i * 9.1)
    sum += weight
    weight *= 0.5
    frequency *= 2.03
  }
  return total / sum
}

/** Magnitudes on a power law, as on the real sky: many faint stars, few bright ones. */
function magnitude(random: () => number, brightest: number, faintest: number, slope = 0.4): number {
  const low = 10 ** (slope * brightest)
  const high = 10 ** (slope * faintest)
  return Math.log10(low + random() * (high - low)) / slope
}

export function createGalaxyLight(size = GRID): GalaxyLight {
  const disc = new Float32Array(size * size)
  const knots = new Float32Array(size * size)
  const pitch = 1 / Math.tan((19.5 * Math.PI) / 180)
  const start = (28 * Math.PI) / 180

  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const u = (column / size - 0.5) * 2
      const v = (row / size - 0.5) * 2
      const radius = Math.hypot(u, v) + 1e-4
      if (radius > 1) continue

      // Both arms are the same curve half a turn apart, so one phase covers the pair. The slow wander
      // keeps them from looking like a formula.
      const wander = (cloud(u * 2.1 + 7, v * 2.1 + 3, 3) - 0.5) * 1.15
      let phase = (2 * (Math.atan2(v, u) - Math.log(radius / 0.12) * pitch - start) + wander) % TAU
      if (phase > Math.PI) phase -= TAU
      if (phase < -Math.PI) phase += TAU

      const feather = cloud(phase * 2.3 + 20, Math.log(radius) * 9 + 50, 5)
      const fine = cloud(u * 13 + 11, v * 13 + 31, 4)
      const lump = cloud(u * 4.2 + 60, v * 4.2 + 20, 3)
      const armWidth = 0.8 + 0.3 * radius
      const arm = Math.exp(-(phase * phase) / (armWidth * armWidth))
      const dust = Math.exp(-((phase - 0.8) ** 2) / 0.06) * clamp(radius * 5 - 0.35) * clamp(0.3 + fine * 1.3)
      const texture = clamp(0.12 + 2 * (feather - 0.3)) * clamp(0.3 + 1.6 * (fine - 0.22)) * clamp(0.55 + 1.1 * (lump - 0.25))
      const falloff = Math.exp(-radius * 2.15) * clamp((1 - radius) * 3.2)
      const core = 0.95 * Math.exp(-radius / 0.062) + 0.34 * Math.exp(-radius / 0.13)

      const index = row * size + column
      disc[index] = falloff * (arm * texture * 2.9 * clamp(radius * 6) + 0.12 + 0.12 * fine) * (1 - 0.72 * dust) + core
      knots[index] = clamp((fine - 0.6) * 7) * arm * clamp((lump - 0.4) * 5) * clamp(radius * 7 - 0.6) * clamp((1 - radius) * 3)
    }
  }
  return { size, disc, knots }
}

/** Beside the form when the two sit side by side, else centred in the band above it. */
export function placeGalaxy({ width, height, split }: Pick<GalaxyScene, 'width' | 'height' | 'split'>): GalaxyPlacement {
  if (split) return { x: width * 0.735, y: height * 0.49, size: Math.max(height * 1.42, width * 0.82) }
  return { x: width * 0.55, y: height * 0.49, size: height * 1.82 }
}

/** How far a point is into the white-hot centre, 1 at the core. */
const coreHeat = (radius: number) => clamp(1.1 - radius / 0.15)

/** The unresolved glow under the stars; on paper, a faint wash of the same ink. */
function glowPixels(light: GalaxyLight, { dark, accent, foreground }: GalaxyScene): Uint8ClampedArray<ArrayBuffer> {
  const { size, disc, knots } = light
  const pixels = new Uint8ClampedArray(size * size * 4)
  for (let index = 0; index < disc.length; index++) {
    const brightness = clamp(disc[index]! * 0.62 + knots[index]! * 0.1)
    if (brightness === 0) continue
    const radius = Math.hypot((index % size) - size / 2, Math.floor(index / size) - size / 2) / (size / 2)
    const color = dark
      ? mix(mix(accent, foreground, clamp(brightness * 0.5)), foreground, coreHeat(radius))
      : mix(accent, foreground, coreHeat(radius) * 0.35)
    const alpha = dark ? brightness ** 1.12 * 240 : brightness ** 1.5 * 120
    pixels.set([color[0], color[1], color[2], alpha], index * 4)
  }
  return pixels
}

const cssColor = (color: Rgb) => `rgb(${color.map(Math.round).join(' ')})`

/** Where a point of the flat disc, from -1 to 1 on each axis, lands in the sky. */
function projectDisc({ x, y, size }: GalaxyPlacement, u: number, v: number): [number, number] {
  const along = (u * size) / 2
  const across = ((v * size) / 2) * LEAN
  return [x + along * Math.cos(ROLL) - across * Math.sin(ROLL), y + along * Math.sin(ROLL) + across * Math.cos(ROLL)]
}

export function drawGalaxy(context: OffscreenCanvasRenderingContext2D, light: GalaxyLight, scene: GalaxyScene): void {
  const { width, height, pixelRatio, dark, accent, foreground } = scene
  const placement = placeGalaxy(scene)
  const { size } = placement
  const { size: grid, disc, knots } = light
  const random = createRandom(77)
  // On large screens stars grow as well as multiply, so a 4K window does not need half a million of them.
  const scale = size / REFERENCE_SIZE
  const starScale = Math.max(1, Math.sqrt(scale))
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)

  const glow = new OffscreenCanvas(grid, grid)
  glow.getContext('2d')?.putImageData(new ImageData(glowPixels(light, scene), grid, grid), 0, 0)
  context.save()
  context.translate(placement.x, placement.y)
  context.rotate(ROLL)
  context.scale(1, LEAN)
  context.imageSmoothingQuality = 'high'
  context.drawImage(glow, -size / 2, -size / 2, size, size)
  context.restore()

  const star = (x: number, y: number, radius: number, color: Rgb, alpha: number) => {
    context.globalAlpha = alpha
    context.fillStyle = cssColor(color)
    if (radius < 0.75) {
      context.fillRect(x - radius, y - radius, radius * 2, radius * 2)
      return
    }
    context.beginPath()
    context.arc(x, y, radius, 0, TAU)
    context.fill()
  }

  // A small disc needs more stars for its area, or it falls apart into dots.
  const perPixel = (dark ? 0.032 : 0.042) / clamp(scale, 0.45, 1)
  const starCount = Math.min(MAX_STARS, Math.round(size * size * perPixel))
  for (let placed = 0, tries = 0; placed < starCount && tries < starCount * 60; tries++) {
    const column = random() * grid
    const row = random() * grid
    const index = Math.floor(row) * grid + Math.floor(column)
    const brightness = disc[index]!
    const knot = knots[index]!
    if (random() > (dark ? brightness * 0.9 : brightness ** 1.55 * 1.2) + knot * 0.25) continue
    placed++

    const u = (column / grid - 0.5) * 2
    const v = (row / grid - 0.5) * 2
    const [x, y] = projectDisc(placement, u, v)
    if (x < -4 || y < -4 || x > width + 4 || y > height + 4) continue

    const mag = magnitude(random, knot > 0.3 ? 0.4 : 1.4, 7)
    const heat = coreHeat(Math.hypot(u, v))
    const color = dark ? mix(mix(accent, foreground, random() * 0.8), foreground, heat) : mix(accent, foreground, clamp(random() * 0.85 + heat * 0.2))
    star(x, y, (0.34 + Math.max(0, 5.6 - mag) * 0.17) * starScale, color, clamp((dark ? 0.26 : 0.36) + Math.max(0, 6 - mag) * 0.17))
  }

  for (let i = 0; i < (width * height) / 1700; i++) {
    const mag = magnitude(random, 1.5, 7.4, 0.36)
    const alpha = clamp(0.16 + Math.max(0, 6.4 - mag) * 0.14) * (dark ? 0.9 : 0.5)
    const color = dark ? mix(foreground, accent, random() * 0.35) : foreground
    star(random() * width, random() * height, (0.34 + Math.max(0, 5.8 - mag) * 0.16) * starScale, color, alpha)
  }
  context.globalAlpha = 1

  if (!dark) return
  const reach = size * 0.07
  context.save()
  context.translate(placement.x, placement.y)
  context.rotate(ROLL)
  context.scale(1, 0.8)
  const channels = foreground.map(Math.round).join(' ')
  const core = context.createRadialGradient(0, 0, 0, 0, 0, reach)
  core.addColorStop(0, `rgb(${channels} / .95)`)
  core.addColorStop(0.18, `rgb(${channels} / .55)`)
  core.addColorStop(1, `rgb(${channels} / 0)`)
  context.fillStyle = core
  context.fillRect(-reach, -reach, reach * 2, reach * 2)
  context.restore()
}

/** A few dozen stars, three in the galaxy for each one around it, spaced so they never read as a cluster blinking. */
export function scatterTwinkles(light: GalaxyLight, scene: GalaxyScene): Twinkle[] {
  const { width, height, split, dark, accent, foreground } = scene
  const { size: grid, disc } = light
  const placement = placeGalaxy(scene)
  const random = createRandom(2024)
  const count = split ? 58 : 26
  const spacing = split ? 42 : 22
  const twinkles: Twinkle[] = []

  for (let tries = 0; twinkles.length < count && tries < 40_000; tries++) {
    const around = twinkles.length % 4 === 0
    let [x, y] = [random() * width, random() * height]
    if (!around) {
      const column = random() * grid
      const row = random() * grid
      const u = (column / grid - 0.5) * 2
      const v = (row / grid - 0.5) * 2
      // None in the core, where they would be lost in the glare.
      if (random() > disc[Math.floor(row) * grid + Math.floor(column)]! * 1.4 || Math.hypot(u, v) < 0.12) continue
      ;[x, y] = projectDisc(placement, u, v)
    }
    if (x < 6 || y < 6 || x > width - 6 || y > height - 6) continue
    if (twinkles.some((other) => Math.hypot(other.x * width - x, other.y * height - y) < spacing)) continue

    const tone = around ? 1 : dark ? 0.45 + random() * 0.55 : random() * 0.7
    twinkles.push({
      x: x / width,
      y: y / height,
      size: (split ? 1.9 : 1.5) + random() ** 2 * 1.9,
      color: cssColor(mix(accent, foreground, tone)),
      duration: 3.5 + random() * 5.5,
      offset: random() * 9,
    })
  }
  return twinkles
}

export interface SkyBox {
  left: number
  top: number
  width: number
  height: number
}

const CLEAR_REACH = 40
const CLEAR_BLUR = 18

/**
 * A CSS mask that fades the sky out around the words in front of it, so no star reads as a speck on a
 * letter. Laying a soft panel over the stars instead leaves faint rounding rings around the form.
 */
export function clearSkyMask(sky: { width: number; height: number }, boxes: SkyBox[]): string {
  const size = `width="${Math.round(sky.width)}" height="${Math.round(sky.height)}"`
  const holes = boxes
    .map(({ left, top, width, height }) => {
      const [x, y] = [left - CLEAR_REACH, top - CLEAR_REACH].map(Math.round)
      return `<rect x="${x}" y="${y}" width="${Math.round(width + CLEAR_REACH * 2)}" height="${Math.round(height + CLEAR_REACH * 2)}" rx="24"/>`
    })
    .join('')
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" ${size}><filter id="b" filterUnits="userSpaceOnUse" x="0" y="0" ${size}>` +
    `<feGaussianBlur stdDeviation="${CLEAR_BLUR}"/></filter><mask id="m"><rect ${size} fill="#fff"/><g filter="url(#b)">${holes}</g></mask>` +
    `<rect ${size} mask="url(#m)"/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}
