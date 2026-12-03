import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STORY_GUIDE_EXPORT_MAX, type BookSelectionPayload, type StoryGuideExportPreview } from '@bookorbit/types'
import type * as ImportsApi from '../../api/story-guide-imports.api'
import type * as Download from '@/lib/download'

vi.mock('../../api/story-guide-imports.api', () => ({
  downloadStoryGuides: vi.fn<typeof ImportsApi.downloadStoryGuides>(),
  previewStoryGuideExport: vi.fn<typeof ImportsApi.previewStoryGuideExport>(),
}))
vi.mock('@/lib/download', () => ({ triggerBlobDownload: vi.fn<typeof Download.triggerBlobDownload>() }))

import { ApiError } from '@/lib/api-json'
import { triggerBlobDownload } from '@/lib/download'
import * as importsApi from '../../api/story-guide-imports.api'
import StoryGuideBulkExportDialog from './StoryGuideBulkExportDialog.vue'

const { previewStoryGuideExport, downloadStoryGuides } = vi.mocked(importsApi)
const FOUND: StoryGuideExportPreview = { books: 40, guides: 12, unreadable: 0, bytes: 1_300_000 }
const ZIP = { file: new Blob(['zip']), name: 'guides.zip' }

const body = () => document.body.querySelector<HTMLElement>('[data-testid="story-guide-dialog"]')!
const button = (label: string) => [...body().querySelectorAll('button')].find((element) => element.textContent?.trim() === label)!
const facts = () => [...body().querySelectorAll('li')].map((item) => item.textContent)

async function open(found: StoryGuideExportPreview | Error, selection: BookSelectionPayload | 'all' = { bookIds: [1, 2] }) {
  if (found instanceof Error) previewStoryGuideExport.mockRejectedValueOnce(found)
  else previewStoryGuideExport.mockResolvedValueOnce(found)
  const wrapper = mount(StoryGuideBulkExportDialog, { props: { open: true, selection }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

describe('StoryGuideBulkExportDialog', () => {
  enableAutoUnmount(afterEach)

  beforeEach(() => {
    vi.resetAllMocks()
    downloadStoryGuides.mockResolvedValue(ZIP)
  })

  it('says how many of the selected books have a guide, then saves the ZIP', async () => {
    const wrapper = await open(FOUND)
    expect(previewStoryGuideExport).toHaveBeenCalledExactlyOnceWith({ bookIds: [1, 2] })
    expect(facts()).toEqual(['12 story guides for 40 selected books', 'No text from the books, no names from this server, no costs'])
    expect(body().textContent).toContain('ZIP file, about 1.2 MB')
    button('Download').click()
    await flushPromises()
    expect(downloadStoryGuides).toHaveBeenCalledExactlyOnceWith({ bookIds: [1, 2], fixes: 'include' })
    expect(triggerBlobDownload).toHaveBeenCalledExactlyOnceWith(ZIP.file, 'guides.zip')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('leaves the fixes out when asked', async () => {
    await open(FOUND)
    body().querySelector<HTMLElement>('[role="switch"]')!.click()
    await flushPromises()
    button('Download').click()
    expect(downloadStoryGuides).toHaveBeenCalledExactlyOnceWith({ bookIds: [1, 2], fixes: 'skip' })
  })

  it('exports every guide on the server, and says which it cannot', async () => {
    await open({ books: null, guides: 19, unreadable: 2, bytes: 660_000 }, 'all')
    expect(previewStoryGuideExport).toHaveBeenCalledExactlyOnceWith({ all: true })
    expect(facts().slice(0, 2)).toEqual([
      '19 guides, one .storyguide file each, in a ZIP',
      "2 guides can't be exported now, because their books' files can't be read. The ZIP lists them.",
    ])
  })

  it('has nothing to download when no book has a guide, or too many do', async () => {
    const wrapper = await open({ books: 2, guides: 0, unreadable: 0, bytes: 0 })
    expect(facts()).toEqual(['None of the 2 selected books has a story guide.'])
    expect([button('Download'), button('Close')]).toEqual([undefined, expect.any(HTMLElement)])
    wrapper.unmount()
    await open({ books: 9_000, guides: STORY_GUIDE_EXPORT_MAX + 1, unreadable: 0, bytes: 1 })
    expect(body().querySelector('[role="alert"]')?.textContent).toBe('One ZIP holds 5,000 guides at most. Select fewer books.')
    expect(button('Download')).toBeUndefined()
  })

  it('can be tried again after it failed', async () => {
    await open(new ApiError('x', 503, null, null))
    expect(body().querySelector('[role="alert"]')?.textContent).toBe("Couldn't export the story guides.")
    previewStoryGuideExport.mockResolvedValueOnce(FOUND)
    button('Retry').click()
    await flushPromises()
    expect(facts()).toHaveLength(2)
    downloadStoryGuides.mockRejectedValueOnce(new ApiError('x', 503, null, null))
    button('Download').click()
    await flushPromises()
    expect(body().querySelector('[role="alert"]')?.textContent).toBe("Couldn't export the story guides.")
    expect(button('Download').disabled).toBe(false)
  })

  it('saves nothing once it was closed', async () => {
    const wrapper = await open(FOUND)
    let answer!: () => void
    downloadStoryGuides.mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(ZIP))))
    button('Download').click()
    await wrapper.setProps({ open: false })
    answer()
    await flushPromises()
    expect(triggerBlobDownload).not.toHaveBeenCalled()
  })
})
