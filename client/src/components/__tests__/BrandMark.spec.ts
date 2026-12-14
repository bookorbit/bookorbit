import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { BRAND_GALAXY, BRAND_WORDMARK } from '@/lib/brand-mark'
import BrandMark from '../BrandMark.vue'
import BrandWordmark from '../BrandWordmark.vue'

describe('BrandMark', () => {
  it('draws both arms and the core at the asked size, hidden from assistive technology', () => {
    const svg = mount(BrandMark, { props: { size: 28 } }).get('svg')

    expect(svg.attributes()).toMatchObject({ width: '28', height: '28', 'aria-hidden': 'true' })
    expect(svg.findAll('path').map((path) => path.attributes('d'))).toEqual([...BRAND_GALAXY.arms])
    expect(svg.get('circle').attributes('r')).toBe(String(BRAND_GALAXY.coreRadius))
  })

  it.each(['favicon.svg', 'pwa-icon-source.svg'])('matches the artwork in %s', (file) => {
    const source = readFileSync(resolve(process.cwd(), 'public', file), 'utf8')
    const arms = [...source.matchAll(/<path d="([^"]+)" stroke-width="([^"]+)"/g)]

    expect(arms.map(([, d]) => d)).toEqual([...BRAND_GALAXY.arms])
    expect(arms.every(([, , width]) => Number(width) === BRAND_GALAXY.armStroke)).toBe(true)
    expect(source).toContain(`r="${BRAND_GALAXY.coreRadius}"`)
  })
})

describe('BrandWordmark', () => {
  it('keeps its proportions and places the galaxy between the two halves of the name', () => {
    const wrapper = mount(BrandWordmark, { props: { height: 20 } })
    const svg = wrapper.get('svg')
    const galaxy = wrapper.getComponent(BrandMark)

    expect(Number(svg.attributes('width')) / 20).toBeCloseTo(BRAND_WORDMARK.width / BRAND_WORDMARK.height, 1)
    expect(svg.attributes('aria-hidden')).toBe('true')
    expect(galaxy.attributes()).toMatchObject({ x: String(BRAND_WORDMARK.galaxy.x), width: String(BRAND_WORDMARK.galaxy.size) })
  })
})
