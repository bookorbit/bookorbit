import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyToClipboard } from '../clipboard'

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
const originalExecCommandDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand')

function setClipboard(writeText: (value: string) => Promise<void>) {
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
}

function setExecCommand(execCommand: (command: string) => boolean) {
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    writable: true,
    value: vi.fn<(command: string) => boolean>(execCommand),
  })
}

/** Browsers fire a copy event from `execCommand('copy')`; jsdom does not. */
function dispatchCopy(): Map<string, string> {
  const data = new Map<string, string>()
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { setData: (type: string, value: string) => data.set(type, value) } })
  document.body.dispatchEvent(event)
  return data
}

function restoreProperty(target: object, key: PropertyKey, descriptor: PropertyDescriptor | undefined) {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor)
  } else {
    Reflect.deleteProperty(target, key)
  }
}

describe('copyToClipboard', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    restoreProperty(globalThis.navigator, 'clipboard', originalClipboardDescriptor)
    setExecCommand(() => true)
  })

  afterEach(() => {
    document.body.innerHTML = ''
    restoreProperty(globalThis.navigator, 'clipboard', originalClipboardDescriptor)
    restoreProperty(document, 'execCommand', originalExecCommandDescriptor)
    vi.restoreAllMocks()
  })

  it('uses the Clipboard API when it is available', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined)
    setClipboard(writeText)

    await expect(copyToClipboard('OPDS URL')).resolves.toBe(true)

    expect(writeText).toHaveBeenCalledWith('OPDS URL')
    expect(document.execCommand).not.toHaveBeenCalled()
  })

  it('falls back to execCommand when the Clipboard API is unavailable', async () => {
    restoreProperty(globalThis.navigator, 'clipboard', undefined)
    let copied: Map<string, string> | null = null
    setExecCommand((command) => {
      expect(command).toBe('copy')
      expect(document.getSelection()?.toString()).toBe('HTTP origin URL')
      copied = dispatchCopy()
      return true
    })

    await expect(copyToClipboard('HTTP origin URL')).resolves.toBe(true)

    expect(copied).toEqual(new Map([['text/plain', 'HTTP origin URL']]))
    expect(document.body.childElementCount).toBe(0)
    expect(dispatchCopy().size).toBe(0)
  })

  it('falls back to execCommand when the Clipboard API rejects', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>().mockRejectedValue(new DOMException('Blocked', 'NotAllowedError'))
    setClipboard(writeText)
    setExecCommand(() => dispatchCopy().size > 0)

    await expect(copyToClipboard('fallback text')).resolves.toBe(true)

    expect(writeText).toHaveBeenCalledWith('fallback text')
    expect(document.execCommand).toHaveBeenCalledWith('copy')
  })

  it('reports failure when the browser claims success without taking the text', async () => {
    restoreProperty(globalThis.navigator, 'clipboard', undefined)
    setExecCommand(() => true)

    await expect(copyToClipboard('lost text')).resolves.toBe(false)
  })

  it('leaves focus and the selection where they were, so a dialog cannot take the copy over', async () => {
    restoreProperty(globalThis.navigator, 'clipboard', undefined)
    document.body.innerHTML = '<p>Selected words</p><div role="dialog"><button type="button">Copy</button></div>'
    const button = document.querySelector('button')!
    button.focus()
    document.getSelection()?.selectAllChildren(document.querySelector('p')!)
    const focusMoved = vi.fn<() => void>()
    document.addEventListener('focusin', focusMoved)
    setExecCommand(() => dispatchCopy().get('text/plain') === 'the key')

    await expect(copyToClipboard('the key')).resolves.toBe(true)

    document.removeEventListener('focusin', focusMoved)
    expect(focusMoved).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(button)
    expect(document.getSelection()?.toString()).toBe('Selected words')
  })

  it('returns false when no copy strategy succeeds', async () => {
    restoreProperty(globalThis.navigator, 'clipboard', undefined)
    setExecCommand(() => false)

    await expect(copyToClipboard('blocked text')).resolves.toBe(false)
  })

  it('returns false and cleans up when fallback setup fails', async () => {
    restoreProperty(globalThis.navigator, 'clipboard', undefined)
    const appendChildSpy = vi.spyOn(document.body, 'appendChild').mockImplementation(() => {
      throw new Error('append failed')
    })

    await expect(copyToClipboard('blocked setup')).resolves.toBe(false)

    expect(appendChildSpy).toHaveBeenCalled()
    expect(document.body.childElementCount).toBe(0)
  })

  it('returns false for empty text', async () => {
    await expect(copyToClipboard('')).resolves.toBe(false)

    expect(document.execCommand).not.toHaveBeenCalled()
  })
})
