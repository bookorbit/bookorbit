export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to legacy API below.
    }
  }

  return copyWithSelection(text)
}

/**
 * For addresses without the async clipboard, such as a server opened over plain http. Never moves
 * focus: an open dialog pulls focus straight back, and `execCommand` then reports success after
 * copying whatever is selected there, or nothing. The copy event carries the text itself, so only
 * its delivery counts as success.
 */
function copyWithSelection(text: string): boolean {
  const selection = typeof document === 'undefined' ? null : document.getSelection()
  if (!selection || !document.body) return false

  const focused = document.activeElement
  const previousRanges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
  const holder = document.createElement('span')
  let delivered = false

  function handleCopy(event: ClipboardEvent) {
    if (!event.clipboardData) return
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()
    event.stopImmediatePropagation()
    delivered = true
  }

  window.addEventListener('copy', handleCopy, true)
  try {
    holder.textContent = text
    holder.setAttribute('aria-hidden', 'true')
    holder.style.position = 'fixed'
    holder.style.top = '0'
    holder.style.clipPath = 'inset(50%)'
    holder.style.whiteSpace = 'pre'
    holder.style.setProperty('-webkit-user-select', 'text')
    holder.style.userSelect = 'text'
    document.body.appendChild(holder)
    selection.removeAllRanges()
    const range = document.createRange()
    range.selectNodeContents(holder)
    selection.addRange(range)
    return document.execCommand('copy') && delivered
  } catch {
    return false
  } finally {
    window.removeEventListener('copy', handleCopy, true)
    selection.removeAllRanges()
    holder.remove()
    for (const range of previousRanges) selection.addRange(range)
    if (focused instanceof HTMLElement && document.activeElement !== focused) focused.focus({ preventScroll: true })
  }
}

/** Images have no legacy fallback: they copy only where the async clipboard and `ClipboardItem` exist (secure origins). */
export function canCopyImages(): boolean {
  return canWriteClipboardItem()
}

function canWriteClipboardItem(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write
}

/**
 * Copies a PNG. Takes the blob as a promise so the `ClipboardItem` is made inside the click that
 * asked for it, which Safari requires; resolves false when the browser refuses.
 */
export async function copyImageToClipboard(png: Promise<Blob>): Promise<boolean> {
  if (!canCopyImages()) return false
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    return true
  } catch {
    return false
  }
}

export async function copyDeferredText(link: Promise<string | null>): Promise<boolean> {
  if (!canWriteClipboardItem()) return false
  const text = link.then((value) => {
    if (!value) throw new Error('No text to copy')
    return new Blob([value], { type: 'text/plain' })
  })
  // A delayed value keeps the browser's clipboard request inside the publishing click.
  void text.catch(() => {})
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })])
    return true
  } catch {
    return false
  }
}
