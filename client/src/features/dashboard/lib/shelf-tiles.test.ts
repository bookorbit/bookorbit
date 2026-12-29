import { describe, expect, it } from 'vitest'
import { COVER_ASPECT_RATIOS } from '@bookorbit/types'
import { ROW_COVER_WIDTH, SHELF_COVERS_ACROSS, shelfCover, shelfCoverShape } from './shelf-tiles'

describe('shelf tiles', () => {
  it('gives every cover frame the shape that draws it', () => {
    for (const ratio of COVER_ASPECT_RATIOS) expect(shelfCover(shelfCoverShape(ratio)).ratio).toBe(ratio)
  })

  it('makes a square tile a quarter wider than a book one, from the one width each row sets', () => {
    expect(shelfCover('portrait').tile).toBe('w-(--cover-w)')
    expect(shelfCover('square').tile).toBe('w-[calc(1.25*var(--cover-w))]')
    expect(SHELF_COVERS_ACROSS).toContain('[--cover-w:calc((100cqi-(var(--across)-1)*var(--gap))/var(--across))]')
    for (const width of Object.values(ROW_COVER_WIDTH)) expect(width).toMatch(/^\[--cover-w:[\d.]+rem\]$/)
  })
})
