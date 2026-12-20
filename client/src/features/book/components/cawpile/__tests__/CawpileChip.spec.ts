import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CawpileRating } from '@bookorbit/types'
import { i18n } from '@/i18n'
import CawpileChip from '../CawpileChip.vue'

const scored: CawpileRating = { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }

function mountChip(props: Partial<InstanceType<typeof CawpileChip>['$props']> = {}) {
  return mount(CawpileChip, { props: { cawpile: null, stars: null, ...props } })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
})

describe('CawpileChip', () => {
  it('invites a first rating with a dashed outline and a plus', () => {
    const button = mountChip({ stars: 4 }).get('button')

    expect(button.attributes('aria-label')).toBe('Rate with CAWPILE')
    expect(button.classes()).toContain('border-dashed')
    expect(button.find('svg').exists()).toBe(true)
    expect(button.find('[data-cawpile-hand-dot]').exists()).toBe(false)
  })

  it('names the score and tints each letter by its own score', () => {
    const button = mountChip({ cawpile: scored, stars: 4 }).get('button')

    expect(button.attributes('aria-label')).toBe('CAWPILE score 8.4 out of 10')
    expect(button.text()).toContain('8.4')
    expect(button.classes()).not.toContain('border-dashed')
    const letters = button.findAll('[aria-hidden="true"] > span')
    expect(letters.map((letter) => letter.text()).join('')).toBe('CAWPILE')
    expect(letters.every((letter) => letter.attributes('style')?.includes('color-mix'))).toBe(true)
    expect(button.find('[data-cawpile-hand-dot]').exists()).toBe(false)
  })

  it('shows a perfect ten without a decimal', () => {
    const ten: CawpileRating = { variant: 'fiction', scores: { c: 10, a: 10, w: 10, p: 10, i: 10, l: 10, e: 10 }, score: 10 }

    expect(mountChip({ cawpile: ten, stars: 5 }).get('button').attributes('aria-label')).toBe('CAWPILE score 10 out of 10')
  })

  it.each([
    ['other whole stars', 5],
    ['a half star', 4.5],
    ['no stars', null],
  ])('says in words, not only with the dot, when %s were set by hand', (_case, stars) => {
    const button = mountChip({ cawpile: scored, stars }).get('button')

    expect(button.attributes('aria-label')).toBe('CAWPILE score 8.4 out of 10, stars changed by hand')
    expect(button.find('[data-cawpile-hand-dot]').exists()).toBe(true)
  })

  it('stays a named button but opens nothing when read-only', () => {
    const button = mountChip({ cawpile: scored, stars: 4, readonly: true }).get('button')

    expect(button.attributes('type')).toBe('button')
    expect(button.attributes('aria-disabled')).toBe('true')
    expect(button.attributes('aria-label')).toBe('CAWPILE score 8.4 out of 10')
    expect(button.classes()).toContain('cursor-default')
  })

  it('comes in the 24 px book page size and the 20 px row size', () => {
    expect(mountChip().get('button').classes()).toContain('h-6')
    expect(mountChip({ size: 'sm' }).get('button').classes()).toContain('h-5')
  })
})
