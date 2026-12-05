import type {
  AnnotationImportBookSearchResponse,
  AnnotationImportCandidate,
  AnnotationImportCheck,
  AnnotationImportCheckRequest,
  AnnotationImportFile,
  AnnotationImportRequest,
  AnnotationImportResult,
} from '@bookorbit/types'

import { apiJson, jsonBody } from '@/lib/api-json'

const BASE = '/api/v1/annotations/import'
const FAILED = 'annotations.import.readFailed'

export function readImportFile(file: File, signal?: AbortSignal): Promise<AnnotationImportFile> {
  const body = new FormData()
  body.append('file', file)
  return apiJson(`${BASE}/read`, { method: 'POST', body, signal }, FAILED)
}

export function checkImportBook(request: AnnotationImportCheckRequest, signal?: AbortSignal): Promise<AnnotationImportCheck> {
  return apiJson(`${BASE}/check`, { ...jsonBody('POST', request), signal }, FAILED)
}

export async function searchImportBooks(query: string, author: string | null, signal?: AbortSignal): Promise<AnnotationImportCandidate[]> {
  const params = new URLSearchParams({ q: query })
  if (author) params.set('author', author)
  const response = await apiJson<AnnotationImportBookSearchResponse>(`${BASE}/books?${params}`, { signal }, 'annotations.import.picker.failed')
  return response.items
}

export function importBookHighlights(request: AnnotationImportRequest): Promise<AnnotationImportResult> {
  return apiJson(BASE, jsonBody('POST', request), FAILED)
}
