import type {
  StoryGuideExportManyRequest,
  StoryGuideExportPreview,
  StoryGuideImport,
  StoryGuideImportGroup,
  StoryGuideImportList,
  StoryGuideImportsChanged,
} from '@bookorbit/types'

import { api } from '@/lib/api'
import { apiError, apiJson, jsonBody } from '@/lib/api-json'
import { fileNameFromContentDisposition } from '@/lib/download'

const IMPORTS = '/api/v1/story-guides/imports'
const EXPORT = '/api/v1/story-guides/export'

/** How many imports there are of each kind, and with a group a page of it. */
export function listStoryGuideImports(page?: { group: StoryGuideImportGroup; offset: number; limit: number }): Promise<StoryGuideImportList> {
  const suffix = page ? `?${new URLSearchParams({ group: page.group, offset: String(page.offset), limit: String(page.limit) }).toString()}` : ''
  return apiJson(`${IMPORTS}${suffix}`, { cache: 'no-store' }, 'storyGuideImports.failed.load')
}

/** Sends one of the files that are sent together. The server finds its book. */
export function sendStoryGuideToShelves(
  batch: { id: string; files: number },
  name: string,
  guide: Blob,
  signal: AbortSignal,
): Promise<StoryGuideImport> {
  const body = new FormData()
  body.append('file', guide, name)
  const params = new URLSearchParams({ batchId: batch.id, files: String(batch.files) })
  return apiJson(`${IMPORTS}?${params.toString()}`, { method: 'POST', body, signal }, 'storyGuideImports.failed.send')
}

/** The same choice about every import that waited for one when the list was read. */
export function decideStoryGuideImports(use: boolean, asOf: string): Promise<StoryGuideImportsChanged> {
  return apiJson(`${IMPORTS}/decide`, jsonBody('POST', { use, asOf }), 'storyGuideImports.failed.decide')
}

export function removeStoryGuideImports(group: StoryGuideImportGroup): Promise<StoryGuideImportsChanged> {
  return apiJson(`${IMPORTS}?group=${group}`, { method: 'DELETE' }, 'storyGuideImports.failed.remove')
}

/** Keeps a guide that its book did not take until the right one is here. */
export function keepStoryGuideImport(id: number): Promise<StoryGuideImport> {
  return apiJson(`${IMPORTS}/${id}/wait`, { method: 'POST' }, 'book.detail.storyGuide.import.failed.keep')
}

/** What a ZIP of these guides would hold. */
export function previewStoryGuideExport(request: StoryGuideExportManyRequest): Promise<StoryGuideExportPreview> {
  return apiJson(`${EXPORT}/preview`, jsonBody('POST', request), 'storyGuideImports.export.failed')
}

export async function downloadStoryGuides(request: StoryGuideExportManyRequest): Promise<{ file: Blob; name: string }> {
  const response = await api(EXPORT, jsonBody('POST', request))
  if (!response.ok) throw await apiError(response, 'storyGuideImports.export.failed')
  const name = fileNameFromContentDisposition(response.headers.get('Content-Disposition'), 'story-guides.zip')
  return { file: await response.blob(), name }
}
