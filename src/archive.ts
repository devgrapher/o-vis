import { selectedHeights, type ReplayMap, type TerrainMap } from './map.ts'

// v1 = JSON byte count, UTF-8 metadata padded to 4 bytes, then little-endian
// heights, objects, RGBA, two masks and the encoded paper texture, in that order.
interface Header extends Omit<TerrainMap, 'model'> {
  format: 'o-vis'
  version: 1
  widthM: number
  heightM: number
  cols: number
  rows: number
  width: number
  height: number
  objects: number
  textureType: string
  textureBytes: number
}

const maxHeaderBytes = 64 * 1024
const maxArchiveBytes = 160 * 1024 ** 2
const invalid = () => new Error('지원하지 않거나 손상된 o-vis 지도 파일입니다.')
const align = (n: number) => Math.ceil(n / 4) * 4

function validateHeader(h: Header) {
  if (!h || h.format !== 'o-vis' || h.version !== 1 || typeof h.name !== 'string' ||
      typeof h.relative !== 'boolean' || (h.attribution !== undefined && typeof h.attribution !== 'string') ||
      ![h.widthM, h.heightM].every(n => Number.isFinite(n) && n >= 10 && n <= 100000) ||
      ![h.width, h.height, h.cols, h.rows].every(n => Number.isInteger(n) && n >= 2 && n <= 2048) ||
      Math.max(h.cols, h.rows) > 1024 || !Number.isInteger(h.objects) || h.objects < 0 || h.objects > 500000 ||
      !Array.isArray(h.transform) || h.transform.length !== 6 || !h.transform.every(Number.isFinite) ||
      (h.origin !== undefined && (!Number.isFinite(h.origin?.lat) || !Number.isFinite(h.origin?.lon) ||
        Math.abs(h.origin.lat) > 85 || Math.abs(h.origin.lon) > 180)) ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(h.textureType) ||
      !Number.isSafeInteger(h.textureBytes) || h.textureBytes < 1 ||
      !['guided', 'scan', 'dem'].includes(h.options?.source) ||
      ![h.options.trees, h.options.landmarks, h.options.contours, h.options.course].every(b => typeof b === 'boolean') ||
      !Number.isFinite(h.options.exaggeration) || h.options.exaggeration < 0 || h.options.exaggeration > 10) throw invalid()
  const points = h.coursePoints
  if (points !== undefined) {
    if (!Array.isArray(points) || points.length < 3 || points.length > 256) throw invalid()
    for (const [i, point] of points.entries()) {
      if (!point || ![point.u, point.v].every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
          (i > 0 && point.u === points[i - 1].u && point.v === points[i - 1].v)) throw invalid()
    }
  }
  const [a, b, , d, e] = h.transform
  if (a * e - b * d < .5 * h.widthM * h.heightM ||
      Math.abs(Math.hypot(a, d) - h.widthM) > .01 || Math.abs(Math.hypot(b, e) - h.heightM) > .01) throw invalid()
}

function layout(h: Header, length: number) {
  const start = 4 + align(length)
  const size = (h.cols * h.rows + h.objects * 6) * 4 + h.width * h.height * 6
  const total = start + size + h.textureBytes
  if (length > maxHeaderBytes || total > maxArchiveBytes) throw invalid()
  return { start, size, total }
}

function validateTerrain(heights: Float32Array, objects: Float32Array) {
  if (!(heights instanceof Float32Array && objects instanceof Float32Array) ||
      !heights.every(Number.isFinite) || !objects.every(Number.isFinite)) throw invalid()
  for (let i = 4; i < objects.length; i += 6) {
    if (!Number.isInteger(objects[i]) || objects[i] < 0 || objects[i] > 4) throw invalid()
  }
}

export function packMap(map: TerrainMap, texture: Blob): Blob {
  const { name, attribution, transform, origin, relative, options, model, coursePoints } = map
  const { widthM, heightM, cols, rows, ground: { width, height, data }, objects, contours, course } = model
  const header: Header = {
    format: 'o-vis', version: 1, name, attribution, transform, origin, relative, options, coursePoints,
    widthM, heightM, cols, rows, width, height, objects: objects.length / 6,
    textureType: texture.type, textureBytes: texture.size,
  }
  validateHeader(header)
  header.coursePoints = coursePoints?.map(({ u, v }) => ({ u, v }))
  const heights = selectedHeights(model, options.source)
  if (!(data instanceof Uint8ClampedArray && contours instanceof Uint8Array && course instanceof Uint8Array) ||
      heights.length !== cols * rows || data.length !== width * height * 4 ||
      contours.length !== width * height || course.length !== contours.length) throw invalid()
  validateTerrain(heights, objects)
  const json = new TextEncoder().encode(JSON.stringify(header))
  const { start } = layout(header, json.length)
  const prefix = new Uint8Array(start)
  new DataView(prefix.buffer).setUint32(0, json.length, true)
  prefix.set(json, 4)
  const bytes = (array: Uint8Array | Float32Array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength) as Uint8Array<ArrayBuffer>
  return new Blob([prefix, bytes(heights), bytes(objects), data, bytes(contours), bytes(course), texture],
    { type: 'application/octet-stream' })
}

export async function unpackMap(blob: Blob): Promise<{ map: TerrainMap, texture: Blob }> {
  if (blob.size < 8 || blob.size > maxArchiveBytes) throw invalid()
  const length = new DataView(await blob.slice(0, 4).arrayBuffer()).getUint32(0, true)
  if (length > maxHeaderBytes || length + 4 > blob.size) throw invalid()
  let header: Header
  try { header = JSON.parse(await blob.slice(4, 4 + length).text()) } catch { throw invalid() }
  validateHeader(header)
  const { start, size, total } = layout(header, length)
  if (total !== blob.size) throw invalid()
  const { widthM, heightM, cols, rows, width, height, name, attribution, transform, origin, relative, options, coursePoints } = header
  const pixels = width * height
  const buffer = await blob.slice(start, start + size).arrayBuffer()
  const heights = new Float32Array(buffer, 0, cols * rows)
  const objects = new Float32Array(buffer, heights.byteLength, header.objects * 6)
  validateTerrain(heights, objects)
  const data = new Uint8ClampedArray(buffer, heights.byteLength + objects.byteLength, pixels * 4)
  const contours = new Uint8Array(buffer, size - pixels * 2, pixels)
  const course = new Uint8Array(buffer, size - pixels, pixels)
  const model = { widthM, heightM, cols, rows, heights, ground: { data, width, height }, objects, contours, course, coverage: 0 }
  return {
    map: { name, attribution, transform, origin, relative, options, model, coursePoints },
    texture: blob.slice(start + size, undefined, header.textureType),
  }
}

export async function saveMap(map: ReplayMap) {
  const texture = await new Promise<Blob>((resolve, reject) => {
    map.original.toBlob(blob => blob ? resolve(blob) : reject(invalid()), 'image/png')
  })
  return packMap(map, texture)
}

/** Pass an unpacked archive to keep its encoded texture when editing course metadata. */
export async function openMap(source: Blob | Awaited<ReturnType<typeof unpackMap>>): Promise<ReplayMap> {
  const { map, texture } = 'texture' in source ? source : await unpackMap(source)
  const bitmap = await createImageBitmap(texture)
  try {
    if (bitmap.width * bitmap.height > 20_000_000) throw invalid()
    const original = document.createElement('canvas')
    original.width = bitmap.width
    original.height = bitmap.height
    original.getContext('2d')!.drawImage(bitmap, 0, 0)
    return { ...map, original }
  } finally { bitmap.close() }
}
