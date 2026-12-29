import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { useMediaOverlayPlaylist } from './useMediaOverlayPlaylist'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

describe('useMediaOverlayPlaylist', () => {
  beforeEach(() => {
    vi.mocked(api).mockReset()
  })

  it('keeps narration unavailable when the playlist has no playable audio', async () => {
    vi.mocked(api).mockResolvedValue(Response.json({ items: [{}], resources: [{ size: 0 }] }))
    const { allowsNarration, load } = useMediaOverlayPlaylist(8, 12)

    expect(allowsNarration.value).toBeNull()
    await load()
    expect(allowsNarration.value).toBe(false)
  })

  it('shares the playlist request and allows narration when audio is present', async () => {
    vi.mocked(api).mockResolvedValue(Response.json({ items: [{}], resources: [{ size: 0 }, { size: 100 }] }))
    const { allowsNarration, load } = useMediaOverlayPlaylist(8, 12)

    const first = load()
    expect(load()).toBe(first)
    await first
    expect(allowsNarration.value).toBe(true)
    expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/epub/8/media-overlay?fileId=12')
  })

  it('allows the reader to use its own overlay detection if the playlist request fails', async () => {
    vi.mocked(api).mockRejectedValue(new Error('offline'))
    const { allowsNarration, load } = useMediaOverlayPlaylist(8, 12)

    expect(await load()).toBeNull()
    expect(allowsNarration.value).toBe(true)
  })
})
