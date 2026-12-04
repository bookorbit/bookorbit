import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
vi.mock('@/lib/api', () => ({ api, NetworkError: class NetworkError extends Error {} }))

import * as files from './story-guide-files.api'

function answer(body: unknown, status = 200) {
  api.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
}

describe('story guide files', () => {
  beforeEach(() => {
    api.mockReset()
  })

  it('sends a file for the book and the file of it', async () => {
    answer({ id: 4 }, 201)
    const file = new File(['x'], 'Emma.storyguide')
    const { signal } = new AbortController()
    await expect(files.sendStoryGuideFile(7, 70, file, signal)).resolves.toEqual({ id: 4 })
    const [url, init] = api.mock.calls[0]!
    expect(url).toBe('/api/v1/story-guides/imports?bookId=7&fileId=70')
    expect(init).toMatchObject({ method: 'POST', signal })
    expect((init!.body as FormData).get('file')).toEqual(file)
    answer({ id: 5 }, 201)
    await files.sendStoryGuideFile(7, null, file, signal)
    expect(api.mock.calls[1]![0]).toBe('/api/v1/story-guides/imports?bookId=7')
  })

  it('answers null for an import that is gone, and throws for anything else', async () => {
    answer({ message: 'gone' }, 404)
    await expect(files.getStoryGuideImport(4)).resolves.toBeNull()
    answer({ message: 'broken' }, 500)
    await expect(files.getStoryGuideImport(4)).rejects.toMatchObject({ status: 500, message: "Couldn't load the imported guide." })
  })

  it('reads the status of a restore that a build was in the way of', async () => {
    answer({ canManage: true }, 409)
    await expect(files.restoreStoryGuide(7, 70, 'tag')).resolves.toEqual({ canManage: true })
    expect(api.mock.calls[0]![0]).toBe('/api/v1/books/7/story-guide/previous/restore')
    expect(JSON.parse(api.mock.calls[0]![1]!.body as string)).toEqual({ fileId: 70, tag: 'tag' })
    answer({ message: 'no' }, 403)
    await expect(files.restoreStoryGuide(7, null, 'tag')).rejects.toMatchObject({ status: 403 })
  })

  it('asks for the file with or without its fixes', async () => {
    api.mockResolvedValueOnce(new Response('packed'))
    expect(await (await files.downloadStoryGuideFile(7, 70, 'skip')).text()).toBe('packed')
    expect(api.mock.calls[0]![0]).toBe('/api/v1/books/7/story-guide/file?fixes=skip&fileId=70')
    answer({ errorCode: 'STORY_GUIDE_EXPORT_UNREADABLE' }, 409)
    await expect(files.downloadStoryGuideFile(7, null, 'include')).rejects.toMatchObject({
      message: "The book's file can't be read now, so its guide can't be exported.",
    })
  })
})
