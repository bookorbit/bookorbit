import { UploadErrorCode } from '@bookorbit/types'

import { formatBytes } from '@/lib/formatting'
import { PackagedEpubError } from '@/lib/packaged-epub'
import type { UploadFailure } from '@/lib/upload-session'

export type BookDockUploadFailure =
  | { kind: 'unsupported'; extension: string }
  /** The dock's library does not take this format, so the file was never sent. */
  | { kind: 'notAllowed'; extension: string; library: string }
  | { kind: 'tooLarge'; limitBytes: number }
  /** An EPUB folder, or the .zip made of one, without the files an EPUB needs. */
  | { kind: 'incompleteEpub' }
  | UploadFailure

/** A translation key, or server-authored text shown as-is when no translated reason fits. */
export type UploadFailureReason = { key: string; params?: Record<string, string> } | { text: string }

const REASON_KEY_BY_ERROR_CODE: Partial<Record<string, string>> = {
  [UploadErrorCode.TooLarge]: 'bookDock.uploadFailures.reason.tooLargeServer',
  [UploadErrorCode.StorageFull]: 'bookDock.uploadFailures.reason.storageFull',
  [UploadErrorCode.FormatNotAllowed]: 'bookDock.uploadFailures.reason.notAllowedServer',
  [UploadErrorCode.InvalidTarget]: 'bookDock.uploadFailures.reason.dockOff',
}

const RETRYABLE_STATUSES = new Set([401, 408, 429])

/** A retry can only help when the failure was transient; a rejected file fails the same way again. */
export function isRetryableUploadFailure(failure: BookDockUploadFailure): boolean {
  if (failure.kind === 'network' || failure.kind === 'unreadable') return true
  if (failure.kind !== 'server') return false
  return failure.status >= 500 || RETRYABLE_STATUSES.has(failure.status)
}

/** Why an EPUB folder could not be made into one file. */
export function packingFailure(error: unknown, limitBytes: number): BookDockUploadFailure {
  const problem = error instanceof PackagedEpubError ? error.problem : 'unreadable'
  if (problem === 'tooLarge') return { kind: 'tooLarge', limitBytes }
  if (problem === 'incomplete') return { kind: 'incompleteEpub' }
  return { kind: problem }
}

export function describeUploadFailure(failure: BookDockUploadFailure): UploadFailureReason {
  switch (failure.kind) {
    case 'unsupported':
      return failure.extension
        ? { key: 'bookDock.uploadFailures.reason.unsupported', params: { extension: failure.extension } }
        : { key: 'bookDock.uploadFailures.reason.noExtension' }
    case 'notAllowed':
      return { key: 'bookDock.uploadFailures.reason.notAllowed', params: { extension: failure.extension, library: failure.library } }
    case 'tooLarge':
      return { key: 'bookDock.uploadFailures.reason.tooLarge', params: { limit: formatBytes(failure.limitBytes) } }
    case 'network':
      return { key: 'bookDock.uploadFailures.reason.network' }
    case 'unreadable':
      return { key: 'common.uploadErrors.unreadable' }
    case 'incompleteEpub':
      return { key: 'common.uploadErrors.incompleteEpub' }
    case 'server': {
      const key = failure.errorCode ? REASON_KEY_BY_ERROR_CODE[failure.errorCode] : undefined
      if (key) return { key }
      if (failure.status === 413) {
        return { key: failure.fromBookOrbit ? 'bookDock.uploadFailures.reason.tooLargeServer' : 'bookDock.uploadFailures.reason.tooLargeProxy' }
      }
      if (failure.message) return { text: failure.message }
      return { key: 'bookDock.uploadFailures.reason.status', params: { status: String(failure.status) } }
    }
  }
}
