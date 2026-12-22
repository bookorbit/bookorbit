import { computed, ref } from 'vue'
import { getValidToken } from '@/lib/api'
import { isSamePick, PackagedEpub, PackagedEpubError, packForUpload } from '@/lib/packaged-epub'
import { cancelUploadSession, explainUploadFailure, needsUploadSession, uploadWithSession, type UploadFailure } from '@/lib/upload-session'
import { createUuid } from '@/lib/uuid'
import { UPLOAD_SUPPORTED_FORMATS, type BookDockFile, type UploadResult, type UploadTarget } from '@bookorbit/types'
import { useAppInfo } from '@/features/settings/composables/useAppInfo'
import { i18n } from '@/i18n'

export const SUPPORTED_FORMATS: readonly string[] = UPLOAD_SUPPORTED_FORMATS
export const SUPPORTED_FORMATS_ACCEPT = SUPPORTED_FORMATS.map((f) => `.${f}`).join(',')
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024 // 500 MB

export type FileUploadStatus = 'pending' | 'uploading' | 'done' | 'error'

export interface FileUploadItem {
  id: string
  file: File
  /** The one file made of an EPUB folder, which is what gets sent. */
  packed?: File
  status: FileUploadStatus
  progress: number
  error?: string
  bookId?: number
  /** Set when the file went to the library's dock for review instead of into the library. */
  dockFileId?: number
  validationError?: boolean
  /** The chosen library does not take this format; it is held back and named in the list. */
  refusedFormat?: boolean
  /** Kept across retries, so a retried large file carries on from the bytes the server already has. */
  resumeKey: string
  /** A large file's unfinished session, cancelled when the file is removed from the list. */
  uploadSessionId?: string
}

function fileFormat(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? ''
}

const UPLOAD_CONCURRENCY = 3

function uploadLimitBytes(): number {
  return useAppInfo().maxUploadSizeMb.value * 1024 * 1024
}

function tooLargeMessage(): string {
  return `File exceeds the ${useAppInfo().maxUploadSizeMb.value} MB limit`
}

function validateFile(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (!SUPPORTED_FORMATS.includes(ext)) {
    return `Unsupported type .${ext}. Allowed: ${SUPPORTED_FORMATS.join(', ')}`
  }
  if (file.size > uploadLimitBytes()) return tooLargeMessage()
  return null
}

function failureMessage(failure: UploadFailure): string {
  if (failure.kind === 'network') return 'Network error'
  if (failure.kind === 'unreadable') return i18n.global.t('common.uploadErrors.unreadable')
  return failure.message ?? `Upload failed (${failure.status})`
}

/** Why an EPUB folder could not be made into one file. */
function packingMessage(error: unknown): string {
  const problem = error instanceof PackagedEpubError ? error.problem : 'unreadable'
  if (problem === 'tooLarge') return tooLargeMessage()
  if (problem === 'incomplete') return i18n.global.t('common.uploadErrors.incompleteEpub')
  return failureMessage({ kind: problem })
}

async function uploadInSession(item: FileUploadItem, file: File, target: UploadTarget): Promise<void> {
  item.status = 'uploading'
  item.progress = 0
  const outcome = await uploadWithSession({
    file,
    target,
    resumeKey: item.resumeKey,
    onProgress: (fraction) => {
      item.progress = Math.round(fraction * 100)
    },
  })
  if (outcome.ok) {
    item.status = 'done'
    item.progress = 100
    item.uploadSessionId = undefined
    if (outcome.session.bookId != null) item.bookId = outcome.session.bookId
    if (outcome.session.bookDockFileId != null) item.dockFileId = outcome.session.bookDockFileId
    return
  }
  item.status = 'error'
  item.error = failureMessage(outcome.failure)
  item.uploadSessionId = outcome.sessionId ?? undefined
}

function releaseSessions(items: FileUploadItem[]) {
  for (const item of items) {
    if (item.status === 'error' && item.uploadSessionId) cancelUploadSession(item.uploadSessionId)
  }
}

async function uploadSingle(item: FileUploadItem, url: string, target: UploadTarget): Promise<void> {
  let file = item.file
  if (file instanceof PackagedEpub) {
    item.status = 'uploading'
    item.progress = 0
    try {
      file = await packForUpload(item, uploadLimitBytes())
    } catch (error) {
      item.status = 'error'
      item.error = packingMessage(error)
      item.validationError = error instanceof PackagedEpubError && (error.problem === 'tooLarge' || error.problem === 'incomplete')
      return
    }
  }
  if (needsUploadSession(file)) return uploadInSession(item, file, target)
  const token = await getValidToken()
  return new Promise((resolve) => {
    const formData = new FormData()
    formData.append('file', file)

    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)

    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        item.progress = Math.round((e.loaded / e.total) * 100)
      }
    }

    xhr.onload = () => {
      if (xhr.status === 201) {
        const result = JSON.parse(xhr.responseText) as UploadResult | BookDockFile
        item.status = 'done'
        item.progress = 100
        if ('bookId' in result) item.bookId = result.bookId
        else item.dockFileId = result.id
      } else {
        item.status = 'error'
        try {
          const body = JSON.parse(xhr.responseText)
          item.error = body.message ?? 'Upload failed'
        } catch {
          item.error = `Upload failed (${xhr.status})`
        }
      }
      resolve()
    }

    xhr.onerror = () => {
      void explainUploadFailure({ kind: 'network' }, file).then((failure) => {
        item.status = 'error'
        item.error = failureMessage(failure)
        resolve()
      })
    }

    item.status = 'uploading'
    xhr.send(formData)
  })
}

export function useBookUpload() {
  const files = ref<FileUploadItem[]>([])

  const pendingCount = computed(() => files.value.filter((f) => f.status === 'pending').length)
  const isUploading = computed(() => files.value.some((f) => f.status === 'uploading'))
  const doneCount = computed(() => files.value.filter((f) => f.status === 'done').length)
  const errorCount = computed(() => files.value.filter((f) => f.status === 'error').length)
  const uploadedBookIds = computed(() => files.value.filter((f) => f.bookId !== undefined).map((f) => f.bookId!))

  function addFiles(incoming: File[]) {
    for (const file of incoming) {
      // Skip duplicates already in the queue
      if (files.value.some((f) => isSamePick(f.file, file))) continue

      const error = validateFile(file) ?? undefined
      files.value.push({
        id: createUuid(),
        file,
        status: error ? 'error' : 'pending',
        progress: 0,
        error,
        validationError: error !== undefined,
        resumeKey: createUuid(),
      })
    }
  }

  function removeFile(id: string) {
    releaseSessions(files.value.filter((f) => f.id === id))
    files.value = files.value.filter((f) => f.id !== id)
  }

  function retryFile(id: string) {
    const item = files.value.find((f) => f.id === id)
    if (!item || item.status !== 'error' || item.validationError || item.refusedFormat) return
    item.status = 'pending'
    item.error = undefined
    item.progress = 0
  }

  function reset() {
    releaseSessions(files.value)
    files.value = []
  }

  /** Holds back files the chosen library does not take, and lets them go again when it does. Empty takes every format. */
  function applyAllowedFormats(formats: readonly string[]) {
    for (const item of files.value) {
      const refused = formats.length > 0 && !formats.includes(fileFormat(item.file.name))
      if (refused && item.status === 'pending') {
        item.status = 'error'
        item.refusedFormat = true
      } else if (!refused && item.refusedFormat) {
        item.status = 'pending'
        item.refusedFormat = false
      }
    }
  }

  async function startUpload(libraryId: number, folderId?: number) {
    const baseUrl = `/api/v1/libraries/${libraryId}/upload`
    await uploadPending(
      folderId !== undefined ? `${baseUrl}?folderId=${folderId}` : baseUrl,
      folderId !== undefined ? { kind: 'library', libraryId, folderId } : { kind: 'library', libraryId },
    )
  }

  /** Sends the files to the library's dock, where metadata is fetched and they wait to be filed. */
  async function startDockUpload(libraryId: number) {
    await uploadPending(`/api/v1/book-dock/upload?libraryId=${libraryId}`, { kind: 'book_dock', libraryId })
  }

  async function uploadPending(url: string, target: UploadTarget) {
    const pending = files.value.filter((f) => f.status === 'pending')
    if (pending.length === 0) return

    // Process pending items with a concurrency limit of UPLOAD_CONCURRENCY
    let index = 0
    async function runNext(): Promise<void> {
      const item = pending[index++]
      if (!item) return
      await uploadSingle(item, url, target)
      await runNext()
    }

    const workers = Array.from({ length: Math.min(UPLOAD_CONCURRENCY, pending.length) }, () => runNext())
    await Promise.all(workers)
  }

  return {
    files,
    pendingCount,
    isUploading,
    doneCount,
    errorCount,
    uploadedBookIds,
    addFiles,
    removeFile,
    retryFile,
    reset,
    applyAllowedFormats,
    startUpload,
    startDockUpload,
  }
}
