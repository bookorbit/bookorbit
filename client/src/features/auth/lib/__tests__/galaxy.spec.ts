import { describe, expect, it } from 'vitest'
import { clearSkyMask, createGalaxyLight, placeGalaxy, scatterTwinkles, type GalaxyScene } from '../galaxy'

describe('createGalaxyLight', () => {
  const light = createGalaxyLight(96)
  const at = (column: number, row: number) => light.disc[row * light.size + column]!

  it('is brightest at the core and dark outside the disc', () => {
    expect(at(48, 48)).toBeGreaterThan(1)
    expect(at(48, 48)).toBeGreaterThan(at(60, 48) * 2)
    expect(at(0, 0)).toBe(0)
    expect(at(95, 95)).toBe(0)
  })

  it('winds the arms all the way in, so the core is not a dot inside a ring', () => {
    const ring = Array.from({ length: 72 }, (_, step) => {
      const angle = (step / 72) * Math.PI * 2
      return at(Math.round(48 + Math.cos(angle) * 9), Math.round(48 + Math.sin(angle) * 9))
    })

    expect(Math.min(...ring)).toBeGreaterThan(0.1)
  })

  it('draws the same galaxy every time', () => {
    expect(createGalaxyLight(96).disc).toEqual(light.disc)
  })
})

describe('placeGalaxy', () => {
  it('sits on the far side of the form when there is room beside it', () => {
    const { x, size } = placeGalaxy({ width: 1440, height: 900, split: true })

    expect(x).toBeGreaterThan(1440 * 0.7)
    expect(size).toBeGreaterThan(900)
  })

  it('follows the height of the band above the form otherwise', () => {
    const phone = placeGalaxy({ width: 390, height: 320, split: false })
    const short = placeGalaxy({ width: 390, height: 160, split: false })

    expect(phone.y).toBeCloseTo(320 * 0.49)
    expect(short.size).toBeCloseTo(phone.size / 2)
  })
})

describe('scatterTwinkles', () => {
  const scene: GalaxyScene = {
    width: 1440,
    height: 900,
    pixelRatio: 2,
    dark: true,
    accent: [0, 200, 170],
    foreground: [250, 250, 250],
    split: true,
  }
  const light = createGalaxyLight(96)
  const stars = scatterTwinkles(light, scene)

  it('spreads a few dozen stars over the sky, none of them side by side', () => {
    const gaps = stars.flatMap((star, index) =>
      stars.slice(index + 1).map((other) => Math.hypot((star.x - other.x) * scene.width, (star.y - other.y) * scene.height)),
    )

    expect(stars).toHaveLength(58)
    expect(stars.every(({ x, y }) => x > 0 && x < 1 && y > 0 && y < 1)).toBe(true)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(42)
  })

  it('gives each star its own slow pace', () => {
    const durations = stars.map(({ duration }) => duration)

    expect(new Set(durations).size).toBe(stars.length)
    expect(Math.min(...durations)).toBeGreaterThanOrEqual(3.5)
  })

  it('needs fewer on a phone', () => {
    expect(scatterTwinkles(light, { ...scene, width: 390, height: 320, split: false })).toHaveLength(26)
  })
})

describe('clearSkyMask', () => {
  it('opens a hole a little larger than each piece of text', () => {
    const mask = clearSkyMask({ width: 1000, height: 600 }, [
      { left: 100, top: 200, width: 300, height: 250 },
      { left: 100, top: 550, width: 180, height: 16 },
    ])
    const svg = new DOMParser().parseFromString(decodeURIComponent(/^url\("data:image\/svg\+xml,(.*)"\)$/.exec(mask)![1]!), 'image/svg+xml')
    const holes = [...svg.querySelectorAll('g rect')].map((hole) => ['x', 'y', 'width', 'height'].map((name) => Number(hole.getAttribute(name))))

    expect(holes).toEqual([
      [60, 160, 380, 330],
      [60, 510, 260, 96],
    ])
  })
})
