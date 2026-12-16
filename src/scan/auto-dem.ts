import { fitScan } from './dem.ts'
import type { Settings } from './model.ts'
import type { Project } from './setup.ts'

type Fit = ReturnType<typeof fitScan>
const size = 256
const radians = Math.PI / 180
const mercatorY = (lat: number) => (1 - Math.asinh(Math.tan(lat * radians)) / Math.PI) / 2
const latitude = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / radians

// Include the interpolation neighbours of all four corners, even on a rotated sheet.
// Reduce zoom for large maps to bound both requests and decoded memory.
export function tileWindow(fit: Fit) {
  const corners = [fit.locate(0, 0), fit.locate(1, 0), fit.locate(0, 1), fit.locate(1, 1)]
  if (corners.some(({ lat, lon }) => Math.abs(lat) > 85 || Math.abs(lon) > 180)) {
    throw new Error('자동 표고 범위를 벗어났습니다. 표고 파일을 직접 선택하세요.')
  }
  for (let zoom = 13; zoom >= 1; zoom--) {
    const world = size * 2 ** zoom
    const xs = corners.map(p => (p.lon / 360 + .5) * world - .5)
    const ys = corners.map(p => mercatorY(p.lat) * world - .5)
    const left = Math.floor(Math.min(...xs)), right = Math.ceil(Math.max(...xs))
    const top = Math.floor(Math.min(...ys)), bottom = Math.ceil(Math.max(...ys))
    const x0 = Math.floor(left / size), x1 = Math.floor(right / size)
    const y0 = Math.floor(top / size), y1 = Math.floor(bottom / size)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 16) continue
    if (left < 0 || right >= world || top < 0 || bottom >= world) break
    const tiles = []
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) tiles.push({ x, y })
    }
    return { zoom, world, left, top, width: right - left + 1, height: bottom - top + 1, tiles }
  }
  throw new Error('자동 표고 범위를 벗어났습니다. 표고 파일을 직접 선택하세요.')
}

type TileWindow = ReturnType<typeof tileWindow>

async function readTile(zoom: number, x: number, y: number, signal: AbortSignal) {
  const url = `https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${zoom}/${x}/${y}.png`
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error('Terrain tile unavailable')
  const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' })
  try {
    if (image.width !== size || image.height !== size) throw new Error('Unexpected terrain tile size')
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    return ctx.getImageData(0, 0, size, size).data
  } finally {
    image.close()
  }
}

export function copyTile(area: TileWindow, data: Float32Array, x: number, y: number, pixels: Uint8ClampedArray) {
  const dx = x * size - area.left, dy = y * size - area.top
  for (let j = Math.max(0, dy); j < Math.min(area.height, dy + size); j++) {
    for (let i = Math.max(0, dx); i < Math.min(area.width, dx + size); i++) {
      const p = ((j - dy) * size + i - dx) * 4
      const h = (pixels[p] - 128) * 256 + pixels[p + 1] + pixels[p + 2] / 256
      if (pixels[p + 3] !== 255 || h < -1000 || h > 9000) throw new Error('Invalid terrain sample')
      data[j * area.width + i] = h
    }
  }
}

// Terrarium columns are uniform in longitude, but rows are uniform in Web Mercator.
// Resample north to south on a latitude grid and keep sample centres as PixelIsPoint.
export async function elevationFile(area: TileWindow, data: Float32Array) {
  const { left, top, width, height, world } = area
  const west = ((left + .5) / world - .5) * 360
  const north = latitude((top + .5) / world)
  const dy = (north - latitude((top + height - .5) / world)) / (height - 1)
  const heights = new Float32Array(data.length)
  for (let row = 0; row < height; row++) {
    const y = Math.max(0, Math.min(height - 1, mercatorY(north - dy * row) * world - .5 - top))
    const a = Math.floor(y), b = Math.ceil(y), f = y - a
    for (let i = 0; i < width; i++) {
      heights[row * width + i] = data[a * width + i] * (1 - f) + data[b * width + i] * f
    }
  }
  if (!heights.some(h => h !== heights[0])) throw new Error('No relief in terrain tiles')
  const { writeArrayBuffer } = await import('geotiff')
  const buffer = writeArrayBuffer(heights, {
    width, height, GeographicTypeGeoKey: 4326, GTRasterTypeGeoKey: 2,
    ModelPixelScale: [360 / world, dy, 0], ModelTiepoint: [0, 0, 0, west, north, 0],
  })
  return new File([buffer], 'Mapzen-Terrain.tif', { type: 'image/tiff' })
}

export async function automaticDEM(fit: Fit, signal: AbortSignal): Promise<File> {
  signal.throwIfAborted()
  const area = tileWindow(fit)
  const data = new Float32Array(area.width * area.height)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, 20000)
  try {
    const queue = area.tiles.values()
    async function download() {
      for (const { x, y } of queue) {
        const pixels = await readTile(area.zoom, x, y, controller.signal)
        controller.signal.throwIfAborted()
        copyTile(area, data, x, y, pixels)
      }
    }
    await Promise.all(Array.from({ length: Math.min(area.tiles.length, 4) }, download))
    const file = await elevationFile(area, data)
    controller.signal.throwIfAborted()
    return file
  } catch {
    cancel()
    signal.throwIfAborted()
    throw new Error('자동 표고를 가져오지 못했습니다. 보정 적용을 다시 누르거나 표고 파일을 선택하세요. 자동 표고를 끄면 등고선만 사용합니다.')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

const credit = 'Mapzen Terrain Tiles · USGS SRTM / GMTED2010 · https://github.com/tilezen/joerd/blob/master/docs/attribution.md'

export async function applyElevation(previous: Project, settings: Settings, enabled: boolean,
                                     signal: AbortSignal, progress: (text: string) => void): Promise<Project> {
  const attribution = previous.autoDEM ? previous.autoDEM.mapAttribution : previous.attribution
  const project: Project = { ...previous, settings, attribution, autoDEM: enabled ? undefined : false }
  const ties = settings.edits.filter(edit => edit.kind === 'tie')
  if (!enabled || settings.dem || previous.grid || previous.transform || ties.length < 2) return project

  // The editor copies the edit list but keeps individual, immutable tie objects.
  const old = previous.settings.edits.filter(edit => edit.kind === 'tie')
  let dem = previous.autoDEM && old.length === ties.length && ties.every((e, i) => e === old[i])
    ? previous.settings.dem : undefined
  if (!dem) {
    const { width, height } = previous.scan.crop
    const fit = fitScan(ties.map(edit => edit.point), width / height)
    progress('지도 범위의 표고를 가져오는 중…')
    dem = await automaticDEM(fit, signal)
  }
  return {
    ...project, settings: { ...settings, dem }, autoDEM: { mapAttribution: attribution },
    attribution: [attribution, credit].filter(Boolean).join(' · '),
  }
}
