export interface SelectionAnchor {
  x: number
  top: number
  bottom: number
}

export interface SelectionDetail {
  text: string
  cfi: string | null
  range: Range | null
  getAnchor: () => SelectionAnchor
}

export function getSelectionAnchor(range?: Range, doc = range?.startContainer.ownerDocument): SelectionAnchor {
  if (!range) return { x: window.innerWidth / 2, top: 0, bottom: 100 }

  const rect = range.getBoundingClientRect()
  const frame = doc?.defaultView?.frameElement as HTMLIFrameElement | null | undefined
  if (!frame) return { x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom }

  const frameRect = frame.getBoundingClientRect()
  // Foliate scales the iframe itself in fixed-layout EPUBs.
  const scaleX = frame.offsetWidth ? frameRect.width / frame.offsetWidth : 1
  const scaleY = frame.offsetHeight ? frameRect.height / frame.offsetHeight : 1
  return {
    x: frameRect.left + (rect.left + rect.width / 2) * scaleX,
    top: frameRect.top + rect.top * scaleY,
    bottom: frameRect.top + rect.bottom * scaleY,
  }
}

export function useFoliateSelection(getView: () => unknown) {
  let onTextSelected: ((detail: SelectionDetail) => void) | undefined
  let onInteractionStart: (() => void) | undefined
  let selectionChangeTimeout: ReturnType<typeof setTimeout> | null = null
  const interactingDocs = new WeakSet<Document>()
  const changedDocs = new WeakSet<Document>()

  function setHandler(fn: (detail: SelectionDetail) => void) {
    onTextSelected = fn
  }

  function setInteractionStartHandler(fn: () => void) {
    onInteractionStart = fn
  }

  function clearSelectionTimer() {
    if (selectionChangeTimeout) clearTimeout(selectionChangeTimeout)
    selectionChangeTimeout = null
  }

  function emitSelection(doc: Document) {
    const selection = doc.defaultView?.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    const text = range.toString().trim()
    if (!text) return

    const view = getView() as {
      renderer?: { getContents?: () => { index: number }[] }
      getCFI?: (index: number, range: Range) => string | null
    } | null
    const contents = view?.renderer?.getContents?.()
    const content = contents?.[0]
    const selectionCfi = content ? (view?.getCFI?.(content.index, range) ?? null) : null

    const selectionRange = range.cloneRange()
    onTextSelected?.({ text, cfi: selectionCfi, range: selectionRange, getAnchor: () => getSelectionAnchor(selectionRange, doc) })
  }

  function scheduleSelection(doc: Document, delay: number) {
    clearSelectionTimer()
    selectionChangeTimeout = setTimeout(() => {
      selectionChangeTimeout = null
      emitSelection(doc)
    }, delay)
  }

  function handleSelectionEnd(doc: Document) {
    scheduleSelection(doc, 10)
  }

  function handleInteractionStart(doc: Document) {
    clearSelectionTimer()
    interactingDocs.add(doc)
    const selection = doc.defaultView?.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
    changedDocs.add(doc)
    onInteractionStart?.()
  }

  function handleInteractionEnd(doc: Document) {
    if (!interactingDocs.has(doc)) return
    interactingDocs.delete(doc)

    const selection = doc.defaultView?.getSelection()
    const hasSelection = Boolean(selection && !selection.isCollapsed && selection.rangeCount > 0)
    const selectionChanged = changedDocs.has(doc)
    changedDocs.delete(doc)
    if (selectionChanged || hasSelection) scheduleSelection(doc, 50)
  }

  function handleSelectionChange(doc: Document) {
    clearSelectionTimer()
    if (interactingDocs.has(doc)) {
      changedDocs.add(doc)
      return
    }
    if ('ontouchstart' in window || navigator.maxTouchPoints > 0) scheduleSelection(doc, 300)
  }

  return { setHandler, setInteractionStartHandler, handleSelectionEnd, handleSelectionChange, handleInteractionStart, handleInteractionEnd }
}
