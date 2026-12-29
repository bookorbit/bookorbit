import { afterEach, describe, expect, it, vi } from 'vitest'
import { capturePdfPages } from '../lib/pdf-page-snapshot'

function setupSnapshot() {
  const container = document.createElement('div')
  const layer = document.createElement('div')
  layer.dataset.pdfRaster = '0'
  container.append(layer)
  const canvas = document.createElement('canvas')
  const context = {
    scale: vi.fn<CanvasRenderingContext2D['scale']>(),
    save: vi.fn<CanvasRenderingContext2D['save']>(),
    translate: vi.fn<CanvasRenderingContext2D['translate']>(),
    rotate: vi.fn<CanvasRenderingContext2D['rotate']>(),
    drawImage: vi.fn<CanvasRenderingContext2D['drawImage']>(),
    restore: vi.fn<CanvasRenderingContext2D['restore']>(),
  }
  Object.defineProperty(canvas, 'getContext', { value: () => context, configurable: true })
  container.getBoundingClientRect = () => new DOMRect(10, 40, 500, 400)
  function addImage(width = 600) {
    const image = document.createElement('img')
    Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: width } })
    image.getBoundingClientRect = () => new DOMRect(110, 20, 300, 200)
    layer.append(image)
    return image
  }
  return { container, canvas, layer, context, addImage }
}

describe('capturePdfPages', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('copies the base and decoded visible tiles in paint order, leaving the gutters transparent', () => {
    const { container, canvas, context, addImage } = setupSnapshot()
    vi.stubGlobal('devicePixelRatio', 2)
    const base = addImage()
    addImage().style.visibility = 'hidden'
    addImage(0)
    const tile = addImage()
    expect(capturePdfPages(container, canvas)).toBe(true)
    expect([canvas.width, canvas.height]).toEqual([1000, 800])
    expect(context.scale).toHaveBeenCalledWith(2, 2)
    expect(context.translate).toHaveBeenCalledWith(250, 80)
    expect(context.drawImage.mock.calls).toEqual([
      [base, -150, -100, 300, 200],
      [tile, -150, -100, 300, 200],
    ])
  })

  it('rotates the untransformed image and limits the backing store on large displays', () => {
    const { container, canvas, layer, context, addImage } = setupSnapshot()
    container.getBoundingClientRect = () => new DOMRect(0, 0, 4200, 2900)
    layer.dataset.pdfRaster = '90'
    const image = addImage()
    expect(capturePdfPages(container, canvas)).toBe(true)
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(8_000_000)
    expect(context.rotate).toHaveBeenCalledWith(Math.PI / 2)
    expect(context.drawImage).toHaveBeenCalledWith(image, -100, -150, 200, 300)
  })

  it('continues without a snapshot for missing images, discarded rasters or an unavailable canvas', () => {
    const { container, canvas, context, addImage } = setupSnapshot()
    expect(capturePdfPages(container, canvas)).toBe(false)
    expect(canvas.width).toBe(0)
    addImage()
    context.drawImage.mockImplementation(() => {
      throw new DOMException('Image unavailable', 'InvalidStateError')
    })
    expect(capturePdfPages(container, canvas)).toBe(false)
    expect(canvas.width).toBe(0)
    Object.defineProperty(canvas, 'getContext', { value: () => null })
    expect(capturePdfPages(container, canvas)).toBe(false)
  })
})
