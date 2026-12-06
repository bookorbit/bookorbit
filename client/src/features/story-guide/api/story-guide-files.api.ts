import type {
  StoryGuideExport,
  StoryGuideExportFixes,
  StoryGuideImport,
  StoryGuideImportBookRequest,
  StoryGuideImportDecision,
  StoryGuideStatus,
} from '@bookorbit/types'

import { api } from '@/lib/api'
import { ApiError, apiError, apiJson, apiSend, jsonBody } from '@/lib/api-json'

const IMPORTS = '/api/v1/story-guides/imports'

function query(bookId: number, fileId: number | null): string {
  const params = new URLSearchParams({ bookId: String(bookId) })
  if (fileId !== null) params.set('fileId', String(fileId))
  return params.toString()
}

/** A file that cannot be used answers as an import too, `refused` with the reason. */
export function sendStoryGuideFile(bookId: number, fileId: number | null, file: File, signal: AbortSignal): Promise<StoryGuideImport> {
  const body = new FormData()
  body.append('file', file, file.name)
  return apiJson(`${IMPORTS}?${query(bookId, fileId)}`, { method: 'POST', body, signal }, 'book.detail.storyGuide.import.failed.send')
}

/** Null once the import is gone. */
export async function getStoryGuideImport(id: number): Promise<StoryGuideImport | null> {
  try {
    return await apiJson<StoryGuideImport>(`${IMPORTS}/${id}`, { cache: 'no-store' }, 'book.detail.storyGuide.import.failed.load')
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404) return null
    throw reason
  }
}

export function decideStoryGuideImport(id: number, decision: StoryGuideImportDecision): Promise<StoryGuideImport> {
  return apiJson(`${IMPORTS}/${id}/decide`, jsonBody('POST', decision), 'book.detail.storyGuide.import.failed.decide')
}

/** Tries a refused guide on another book, or on the same one again. */
export function moveStoryGuideImport(id: number, target: StoryGuideImportBookRequest): Promise<StoryGuideImport> {
  return apiJson(`${IMPORTS}/${id}/book`, jsonBody('POST', target), 'book.detail.storyGuide.import.failed.send')
}

/** One being checked ends without changing anything. */
export function removeStoryGuideImport(id: number): Promise<void> {
  return apiSend(`${IMPORTS}/${id}`, { method: 'DELETE' }, 'book.detail.storyGuide.import.failed.cancel')
}

/** What the exported file would hold. */
export function getStoryGuideExport(bookId: number, fileId: number | null): Promise<StoryGuideExport> {
  const suffix = fileId === null ? '' : `?fileId=${fileId}`
  return apiJson(`/api/v1/books/${bookId}/story-guide/export${suffix}`, { cache: 'no-store' }, 'book.detail.storyGuide.export.failed')
}

export async function downloadStoryGuideFile(
  bookId: number,
  fileId: number | null,
  fixes: StoryGuideExportFixes,
  signal?: AbortSignal,
): Promise<Blob> {
  const params = new URLSearchParams({ fixes })
  if (fileId !== null) params.set('fileId', String(fileId))
  const response = await api(`/api/v1/books/${bookId}/story-guide/file?${params.toString()}`, { cache: 'no-store', signal })
  if (!response.ok) throw await apiError(response, 'book.detail.storyGuide.export.failed')
  return await response.blob()
}

/** Puts back the guide an import replaced. Answers the status either way: `409` while a guide is being built. */
export async function restoreStoryGuide(bookId: number, fileId: number | null, tag: string): Promise<StoryGuideStatus> {
  const response = await api(
    `/api/v1/books/${bookId}/story-guide/previous/restore`,
    jsonBody('POST', { ...(fileId === null ? {} : { fileId }), tag }),
  )
  if (!response.ok && response.status !== 409) throw await apiError(response, 'book.detail.storyGuide.failed.restore')
  return (await response.json()) as StoryGuideStatus
}
