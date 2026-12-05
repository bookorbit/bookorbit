import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoryGuideExport } from '@bookorbit/types'
import type * as FilesApi from '../../api/story-guide-files.api'

vi.mock('../../api/story-guide-files.api', () => ({
  getStoryGuideExport: vi.fn<typeof FilesApi.getStoryGuideExport>(),
  downloadStoryGuideFile: vi.fn<typeof FilesApi.downloadStoryGuideFile>(),
}))

import { ApiError } from '@/lib/api-json'
import { downloadStoryGuideFile, getStoryGuideExport } from '../../api/story-guide-files.api'
import StoryGuideExportDialog from './StoryGuideExportDialog.vue'

const FACTS: StoryGuideExport = {
  fileName: 'Emma - Jane Austen.storyguide',
  bytes: 106 * 1024,
  guide: { builtAt: '2026-11-28T12:00:00.000Z', models: ['m'], people: 29, places: 24, terms: 16, ties: 31, summaries: 14, fixes: 6 },
}

const body = () => document.body.querySelector<HTMLElement>('[data-testid="story-guide-dialog"]')!
const button = (label: string) => [...body().querySelectorAll('button')].find((element) => element.textContent?.trim() === label)!

async function open() {
  const wrapper = mount(StoryGuideExportDialog, {
    props: { open: true, bookId: 7, fileId: 70, bookTitle: 'Emma' },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

describe('StoryGuideExportDialog', () => {
  enableAutoUnmount(afterEach)
  const saved: { name: string; href: string }[] = []

  beforeEach(() => {
    vi.resetAllMocks()
    saved.length = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:guide', revokeObjectURL: () => undefined }))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, href: this.href })
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('says what the file holds and what it does not, then saves it under its name', async () => {
    vi.mocked(getStoryGuideExport).mockResolvedValue(FACTS)
    vi.mocked(downloadStoryGuideFile).mockResolvedValue(new Blob(['x']))
    const wrapper = await open()
    expect([...body().querySelectorAll('li')].map((item) => item.textContent)).toEqual([
      '29 people, 24 places, 16 terms, 31 ties, and 14 chapter summaries',
      "The book's title, author and ISBN, the AI models and the day it was built",
      'No text from the book, no names from this server, no costs',
    ])
    expect(body().textContent).toContain('.storyguide file, 106 kB')
    button('Download').click()
    await flushPromises()
    expect(downloadStoryGuideFile).toHaveBeenCalledExactlyOnceWith(7, 70, 'include')
    expect(saved).toEqual([{ name: 'Emma - Jane Austen.storyguide', href: 'blob:guide' }])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('leaves the fixes out when asked, and asks nothing when there are none', async () => {
    vi.mocked(getStoryGuideExport).mockResolvedValue(FACTS)
    vi.mocked(downloadStoryGuideFile).mockResolvedValue(new Blob(['x']))
    const wrapper = await open()
    const toggle = body().querySelector<HTMLButtonElement>('[role="switch"]')!
    expect(toggle.labels?.[0]?.textContent).toContain('Include the 6 fixes made for everyone')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    toggle.click()
    await flushPromises()
    expect(body().textContent).not.toContain('106')
    button('Download').click()
    await flushPromises()
    expect(downloadStoryGuideFile).toHaveBeenCalledExactlyOnceWith(7, 70, 'skip')
    wrapper.unmount()
    vi.mocked(getStoryGuideExport).mockResolvedValue({ ...FACTS, guide: { ...FACTS.guide, fixes: 0 } })
    await open()
    expect(body().querySelector('[role="switch"]')).toBeNull()
  })

  it('says why a guide cannot be exported, and tries again', async () => {
    vi.mocked(getStoryGuideExport).mockRejectedValueOnce(
      new ApiError("The book's file can't be read now.", 409, 'STORY_GUIDE_EXPORT_UNREADABLE', null),
    )
    await open()
    expect(body().querySelector('[role="alert"]')?.textContent).toBe("The book's file can't be read now.")
    vi.mocked(getStoryGuideExport).mockResolvedValue(FACTS)
    button('Retry').click()
    await flushPromises()
    expect(body().querySelector('[role="alert"]')).toBeNull()
    vi.mocked(downloadStoryGuideFile).mockRejectedValue(new ApiError('x', 500, null, 'Internal'))
    button('Download').click()
    await flushPromises()
    expect(body().querySelector('[role="alert"]')?.textContent).toBe("Couldn't export the story guide.")
    expect(button('Download').disabled).toBe(false)
    expect(saved).toEqual([])
  })

  it('saves nothing once it was closed', async () => {
    vi.mocked(getStoryGuideExport).mockResolvedValue(FACTS)
    let finish!: (file: Blob) => void
    vi.mocked(downloadStoryGuideFile).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const wrapper = await open()
    button('Download').click()
    await wrapper.setProps({ open: false })
    finish(new Blob(['x']))
    await flushPromises()
    expect(saved).toEqual([])
  })
})
