import type { BookDockErrorCode } from '@bookorbit/types'
import { describe, expect, it } from 'vitest'

import { fileErrorText } from '../file-error'

const t = (key: string) => `t:${key}`

describe('fileErrorText', () => {
  it('uses translated words for a failure it knows', () => {
    expect(fileErrorText({ errorCode: 'stops_server', errorMessage: 'server words' }, t)).toBe('t:bookDock.fileError.stopsServer')
  })

  it('shows what the server said for any other failure, including from an older or newer server', () => {
    expect(fileErrorText({ errorMessage: 'server words' }, t)).toBe('server words')
    expect(fileErrorText({ errorCode: null, errorMessage: 'server words' }, t)).toBe('server words')
    expect(fileErrorText({ errorCode: 'from_the_future' as BookDockErrorCode, errorMessage: 'server words' }, t)).toBe('server words')
  })

  it('is null for a file that did not fail', () => {
    expect(fileErrorText({ errorCode: null, errorMessage: null }, t)).toBeNull()
  })
})
