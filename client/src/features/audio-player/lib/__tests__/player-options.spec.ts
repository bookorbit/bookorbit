import { describe, expect, it } from 'vitest'
import { clampSpeed, normalizeSkip, smartResumeRewind } from '../player-options'

describe('player options', () => {
  it('keeps speed between 0.5x and 4x in 0.05 steps', () => {
    expect(clampSpeed(1.234)).toBe(1.25)
    expect(clampSpeed(0.1)).toBe(0.5)
    expect(clampSpeed(9)).toBe(4)
    expect(clampSpeed(Number.NaN)).toBe(1)
  })

  it('snaps a stored skip length to the nearest offered choice', () => {
    expect(normalizeSkip(30, 10)).toBe(30)
    expect(normalizeSkip(20, 10)).toBe(15)
    expect(normalizeSkip(120, 10)).toBe(90)
    expect(normalizeSkip(undefined, 10)).toBe(10)
    expect(normalizeSkip(-3, 30)).toBe(30)
  })

  it('steps back further the longer playback was paused, as the iOS app does', () => {
    expect(smartResumeRewind(5)).toBe(0)
    expect(smartResumeRewind(30)).toBe(2)
    expect(smartResumeRewind(600)).toBe(5)
    expect(smartResumeRewind(7_200)).toBe(10)
  })
})
