import type { Model } from './model'

export function mapCanvas(model: Model, paper: HTMLCanvasElement | undefined, contours: boolean, course: boolean) {
  if (paper && !contours) return paper
  const { width, height } = model.ground
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  if (paper) ctx.drawImage(paper, 0, 0, width, height)
  else ctx.putImageData(new ImageData(model.ground.data, width, height), 0, 0)
  if (!contours && !course) return canvas
  const image = ctx.getImageData(0, 0, width, height)
  const pixels = image.data
  for (let i = 0; i < model.contours.length; i++) {
    const j = i * 4
    if (contours && model.contours[i]) {
      pixels[j] = paper ? 232 : 139
      pixels[j + 1] = paper ? 55 : 73
      pixels[j + 2] = 28
    }
    if (!paper && course && model.course[i] > 80) {
      pixels[j] = 145
      pixels[j + 1] = 14
      pixels[j + 2] = 154
    }
  }
  ctx.putImageData(image, 0, 0)
  return canvas
}
