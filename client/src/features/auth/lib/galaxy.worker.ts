import { createGalaxyLight, drawGalaxy, scatterTwinkles, type GalaxyLight, type GalaxyScene, type Twinkle } from './galaxy'

export interface GalaxyRequest {
  id: number
  scene: GalaxyScene
}

export interface GalaxyPicture {
  image: ImageBitmap
  twinkles: Twinkle[]
}

export interface GalaxyResult {
  id: number
  picture: GalaxyPicture
}

// Typed by hand: the app compiles against the DOM library, where `self` is a window.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<GalaxyRequest>) => void) | null
  postMessage: (result: GalaxyResult, transfer: Transferable[]) => void
}

let light: GalaxyLight | undefined

scope.onmessage = ({ data: { id, scene } }) => {
  light ??= createGalaxyLight()
  const canvas = new OffscreenCanvas(Math.round(scene.width * scene.pixelRatio), Math.round(scene.height * scene.pixelRatio))
  const context = canvas.getContext('2d')
  if (!context) return
  drawGalaxy(context, light, scene)
  const image = canvas.transferToImageBitmap()
  scope.postMessage({ id, picture: { image, twinkles: scatterTwinkles(light, scene) } }, [image])
}
