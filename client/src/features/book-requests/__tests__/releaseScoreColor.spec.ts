// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { scoreColor, scoreStyle } from '../releaseScoreColor'

describe('release score colour', () => {
  it('runs from red at 0 through amber at 50 to green at 100', () => {
    expect(scoreColor(0)).toBe('color-mix(in oklab, var(--warning) 0%, var(--destructive))')
    expect(scoreColor(50)).toBe('color-mix(in oklab, var(--success) 0%, var(--warning))')
    expect(scoreColor(100)).toBe('color-mix(in oklab, var(--success) 100%, var(--warning))')
  })

  /** The bands this replaced gave 89 and 77 the same green. */
  it('tells close scores apart', () => {
    expect(scoreColor(89)).toBe('color-mix(in oklab, var(--success) 78%, var(--warning))')
    expect(scoreColor(77)).toBe('color-mix(in oklab, var(--success) 54%, var(--warning))')
    expect(scoreColor(25)).toBe('color-mix(in oklab, var(--warning) 50%, var(--destructive))')
  })

  it('holds a score outside 0 to 100 at the ends of the scale', () => {
    expect(scoreColor(130)).toBe(scoreColor(100))
    expect(scoreColor(-5)).toBe(scoreColor(0))
  })

  it('tints the square in the same colour as the number', () => {
    expect(scoreStyle(89)).toEqual({
      color: scoreColor(89),
      borderColor: `color-mix(in oklab, ${scoreColor(89)} 45%, transparent)`,
      backgroundColor: `color-mix(in oklab, ${scoreColor(89)} 10%, transparent)`,
    })
  })
})
