import { beforeEach, describe, expect, it, vi } from 'vitest'
import { STORY_GUIDE_BATCH_ENDED } from '@bookorbit/types'

const api = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
vi.mock('@/lib/api', () => ({ api, NetworkError: class NetworkError extends Error {} }))

import * as imports from './story-guide-imports.api'

const BASE = '/api/v1/story-guides'

function answer(body: unknown, status = 200) {
  api.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
}
const sentBody = () => JSON.parse(api.mock.calls.at(-1)![1]!.body as string) as unknown

describe('imported story guides', () => {
  beforeEach(() => {
    api.mockReset()
  })

  it('asks for the counts alone, or with a page of one group', async () => {
    answer({ counts: {} })
    await imports.listStoryGuideImports()
    answer({ counts: {} })
    await imports.listStoryGuideImports({ group: 'waiting', offset: 100, limit: 50 })
    expect(api.mock.calls.map(([url]) => url)).toEqual([`${BASE}/imports`, `${BASE}/imports?group=waiting&offset=100&limit=50`])
  })

  it('sends a file as one of its batch', async () => {
    answer({ id: 4 }, 201)
    const { signal } = new AbortController()
    const guide = new Blob(['x'])
    await expect(imports.sendStoryGuideToShelves({ id: 'b-1', files: 34 }, 'Emma.storyguide', guide, signal)).resolves.toEqual({ id: 4 })
    const [url, init] = api.mock.calls[0]!
    expect(url).toBe(`${BASE}/imports?batchId=b-1&files=34`)
    expect(init).toMatchObject({ method: 'POST', signal })
    expect(((init!.body as FormData).get('file') as File).name).toBe('Emma.storyguide')
  })

  it('keeps the code a refusal comes with, which says whether the rest is worth sending', async () => {
    answer({ errorCode: STORY_GUIDE_BATCH_ENDED, message: 'ended' }, 409)
    await expect(imports.sendStoryGuideToShelves({ id: 'b-1', files: 1 }, 'a', new Blob([]), new AbortController().signal)).rejects.toMatchObject({
      status: 409,
      errorCode: STORY_GUIDE_BATCH_ENDED,
    })
  })

  it('decides about, removes and keeps imports', async () => {
    answer({ changed: 3 })
    await expect(imports.decideStoryGuideImports(true, '2026-12-02T10:00:00.000Z')).resolves.toEqual({ changed: 3 })
    expect(sentBody()).toEqual({ use: true, asOf: '2026-12-02T10:00:00.000Z' })
    answer({ changed: 2 })
    await imports.removeStoryGuideImports('waiting')
    answer({ id: 4, status: 'waiting' })
    await imports.keepStoryGuideImport(4)
    expect(api.mock.calls.map(([url, init]) => [init!.method, url])).toEqual([
      ['POST', `${BASE}/imports/decide`],
      ['DELETE', `${BASE}/imports?group=waiting`],
      ['POST', `${BASE}/imports/4/wait`],
    ])
  })

  it('downloads a ZIP under the name the server gives it', async () => {
    api.mockResolvedValueOnce(
      new Response('zip', { headers: { 'Content-Disposition': `attachment; filename="BookOrbit story guides 2026-12-02.zip"` } }),
    )
    const { file, name } = await imports.downloadStoryGuides({ bookIds: [1, 2], fixes: 'skip' })
    expect([await file.text(), name]).toEqual(['zip', 'BookOrbit story guides 2026-12-02.zip'])
    expect(sentBody()).toEqual({ bookIds: [1, 2], fixes: 'skip' })
    api.mockResolvedValueOnce(new Response('zip'))
    expect((await imports.downloadStoryGuides({ all: true })).name).toBe('story-guides.zip')
    answer({ message: 'no' }, 500)
    await expect(imports.downloadStoryGuides({ all: true })).rejects.toMatchObject({ message: "Couldn't export the story guides." })
  })
})
