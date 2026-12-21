import { describe, expect, it } from 'vitest'
import { assetOffsets, chapterIndexAt, chapterSpan, finishForecast, formatClock, locate, rewindWithinChapter, toTimelineChapters } from '../timeline'

const assets = [{ durationMs: 60_000 }, { durationMs: 120_000 }, { durationMs: 30_000 }]
const chapters = toTimelineChapters(
  [
    { id: 'c1', title: 'One', assetId: 'a', sequence: 1, startMs: 0, endMs: 50_000, assetOffsetMs: 0 },
    { id: 'c2', title: 'Two', assetId: 'a', sequence: 2, startMs: 50_000, endMs: 150_000, assetOffsetMs: 50_000 },
    { id: 'c3', title: 'Three', assetId: 'b', sequence: 3, startMs: 150_000, endMs: 210_000, assetOffsetMs: 90_000 },
  ],
  210,
)

describe('timeline', () => {
  it('places each asset on the book clock', () => {
    expect(assetOffsets(assets)).toEqual([0, 60, 180])
  })

  it('finds the asset and offset for a point on the book clock', () => {
    expect(locate(assets, 0)).toEqual({ index: 0, offset: 0 })
    expect(locate(assets, 59.5)).toEqual({ index: 0, offset: 59.5 })
    expect(locate(assets, 60)).toEqual({ index: 1, offset: 0 })
    expect(locate(assets, 200)).toEqual({ index: 2, offset: 20 })
    expect(locate(assets, 999)).toEqual({ index: 2, offset: 30 })
    expect(locate(assets, -5)).toEqual({ index: 0, offset: 0 })
  })

  it('finds the chapter playing at a point', () => {
    expect(chapterIndexAt(chapters, 0)).toBe(0)
    expect(chapterIndexAt(chapters, 49.9)).toBe(0)
    expect(chapterIndexAt(chapters, 50)).toBe(1)
    expect(chapterIndexAt(chapters, 209)).toBe(2)
    expect(chapterIndexAt([], 10)).toBe(-1)
  })

  it('spans the chapter playing, or the whole book without chapters', () => {
    expect(chapterSpan(chapters, 1, 210)).toEqual({ start: 50, end: 150 })
    expect(chapterSpan(chapters, 2, 210)).toEqual({ start: 150, end: 210 })
    expect(chapterSpan([], -1, 210)).toEqual({ start: 0, end: 210 })
  })

  it('never rewinds past the start of the chapter', () => {
    expect(rewindWithinChapter(10, 52, chapters)).toBe(2)
    expect(rewindWithinChapter(10, 80, chapters)).toBe(10)
    expect(rewindWithinChapter(0, 80, chapters)).toBe(0)
    expect(rewindWithinChapter(5, 30, [])).toBe(5)
  })

  it('formats a clock with hours only when needed', () => {
    expect(formatClock(0)).toBe('0:00')
    expect(formatClock(75.9)).toBe('1:15')
    expect(formatClock(3_725)).toBe('1:02:05')
    expect(formatClock(-4)).toBe('0:00')
  })
})

describe('finishForecast', () => {
  const now = new Date('2026-12-16T12:00:00Z')
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString()

  it('projects the finish from the last two weeks of listening', () => {
    const sessions = [
      { startedAt: daysAgo(3), durationSeconds: 3_600 },
      { startedAt: daysAgo(1), durationSeconds: 3_600 },
    ]
    const finish = finishForecast(sessions, 3 * 3_600, now)
    expect(finish).not.toBeNull()
    // Two hours over three days is 40 minutes a day: three hours left takes 4.5 days.
    expect(Math.round(((finish!.getTime() - now.getTime()) / 86_400_000) * 10) / 10).toBe(4.5)
  })

  it('says nothing with too little listening or nothing left', () => {
    expect(finishForecast([{ startedAt: daysAgo(2), durationSeconds: 600 }], 3_600, now)).toBeNull()
    expect(finishForecast([{ startedAt: daysAgo(20), durationSeconds: 36_000 }], 3_600, now)).toBeNull()
    expect(finishForecast([{ startedAt: daysAgo(3), durationSeconds: 7_200 }], 0, now)).toBeNull()
  })

  it('says nothing past a year', () => {
    expect(finishForecast([{ startedAt: daysAgo(10), durationSeconds: 1_300 }], 1_000_000, now)).toBeNull()
  })
})
