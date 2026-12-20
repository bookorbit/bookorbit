// Bound the temporary backing store to the viewport even when a PDF page is zoomed far beyond it.
const MAX_PIXELS = 8_000_000

export function capturePdfPages(container: HTMLElement, canvas: HTMLCanvasElement): boolean {
  const bounds = container.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return false
  const context = canvas.getContext('2d')
  if (!context) return false
  const scale = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (bounds.width * bounds.height)))
  canvas.width = Math.floor(bounds.width * scale)
  canvas.height = Math.floor(bounds.height * scale)
  context.scale(scale, scale)

  // A discarded image or canvas must never interrupt the Stage's unmount.
  try {
    if (paintRasters(container, bounds, context)) return true
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
  }
  canvas.width = 0
  return false
}

function paintRasters(container: HTMLElement, bounds: DOMRect, context: CanvasRenderingContext2D): boolean {
  let painted = false
  for (const layer of container.querySelectorAll<HTMLElement>('[data-pdf-raster]')) {
    const rotation = Number(layer.dataset.pdfRaster)
    const quarterTurn = rotation === 90 || rotation === 270
    // EmbedPDF's base image and its loaded tiles share the page's CSS rotation.
    for (const image of layer.querySelectorAll('img')) {
      if (!image.complete || !image.naturalWidth || image.style.visibility === 'hidden') continue
      const rect = image.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      const width = quarterTurn ? rect.height : rect.width
      const height = quarterTurn ? rect.width : rect.height
      context.save()
      context.translate(rect.left - bounds.left + rect.width / 2, rect.top - bounds.top + rect.height / 2)
      context.rotate((rotation * Math.PI) / 180)
      context.drawImage(image, -width / 2, -height / 2, width, height)
      context.restore()
      painted = true
    }
  }
  return painted
}
