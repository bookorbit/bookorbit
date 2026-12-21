import type { CoverAspectRatio } from '@bookorbit/types'

/**
 * Cover tiles for every row of covers: dashboard shelves, the Discover page and the book page's rows,
 * so a square cover is a quarter wider than a book cover wherever it sits. A row sets `--cover-w`,
 * the width of a book cover, on an element above its tiles: dashboard shelves with
 * `SHELF_COVERS_ACROSS` under an ancestor marked `@container`, fixed rows with `ROW_COVER_WIDTH`.
 */

/** A book cover stands 2:3; an audiobook cover is square. */
export type ShelfCoverShape = 'portrait' | 'square'

/** The widest shelf shows sixteen book covers across, the narrowest three. */
export const SHELF_COVERS_ACROSS =
  '[--cover-w:calc((100cqi-(var(--across)-1)*var(--gap))/var(--across))] [--across:3] [--gap:14px] @[520px]:[--across:4] @[620px]:[--across:5] @[620px]:[--gap:18px] @[760px]:[--across:6] @[900px]:[--across:7] @[1040px]:[--across:8] @[1190px]:[--across:9] @[1340px]:[--across:10] @[1490px]:[--across:11] @[1640px]:[--across:12] @[1940px]:[--across:14] @[2240px]:[--across:16]'

interface ShelfCover {
  ratio: CoverAspectRatio
  aspect: string
  tile: string
}

// A square cover one column wide looks like a stamp beside a book; a quarter wider, it reads as the
// same size. Rows line up on their bottom edge, so a shorter square leaves its room above.
const SHELF_COVERS: Record<ShelfCoverShape, ShelfCover> = {
  portrait: { ratio: '2/3', aspect: 'aspect-[2/3]', tile: 'w-(--cover-w)' },
  square: { ratio: '1/1', aspect: 'aspect-square', tile: 'w-[calc(1.25*var(--cover-w))]' },
}

/** Book cover widths for rows that keep one size at every width, such as the book page's shelves. */
export const ROW_COVER_WIDTH = { md: '[--cover-w:7.5rem]', lg: '[--cover-w:7.75rem]' } as const

export type RowCoverSize = keyof typeof ROW_COVER_WIDTH

export function shelfCover(shape: ShelfCoverShape): ShelfCover {
  return SHELF_COVERS[shape]
}

export function shelfCoverShape(ratio: CoverAspectRatio): ShelfCoverShape {
  return ratio === '1/1' ? 'square' : 'portrait'
}
