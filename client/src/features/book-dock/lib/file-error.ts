import type { BookDockErrorCode, BookDockFile } from '@bookorbit/types'

const MESSAGE_KEY_BY_CODE: Partial<Record<string, string>> = {
  stops_server: 'bookDock.fileError.stopsServer',
} satisfies Record<BookDockErrorCode, string>

/** Why a file failed, or null when it did not. A failure without words of its own shows what the server said. */
export function fileErrorText(file: Pick<BookDockFile, 'errorCode' | 'errorMessage'>, t: (key: string) => string): string | null {
  const key = file.errorCode ? MESSAGE_KEY_BY_CODE[file.errorCode] : undefined
  return key ? t(key) : file.errorMessage
}
