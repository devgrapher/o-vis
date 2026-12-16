import { pageAt, sampleTransform, worldAt, type Transform } from './registration.ts'

export type Point = { u: number, v: number }
export type Tie = Point & { lat: number, lon: number }
export type Edit =
  | { kind: 'height', point: Point, meters: number }
  | { kind: 'paint', points: Point[], radius: number, cover: number }
  | { kind: 'tie', point: Tie }

export interface Settings {
  widthM: number
  heightM: number
  interval: number
  sensitivity: number
  sample: boolean
  dem?: File
  edits: Edit[]
  invert: boolean
}

export interface Job extends Settings {
  image: ImageData
  raceGrid?: { transform: Transform, dem: Uint16Array }
}

export interface Model {
  widthM: number
  heightM: number
  cols: number
  rows: number
  reference?: Float32Array
  scanHeights?: Float32Array
  residual?: number
  heights: Float32Array
  ground: ImageData
  contours: Uint8Array
  course: Uint8Array
  objects: Float32Array
  coverage: number
}

export type Response = { progress: string } | { error: string } | { model: Model }

// Same diagonal as the rotated PlaneGeometry. Positive v points down the page (+Z).
export function heightAt(grid: Float32Array | Uint16Array, cols: number, rows: number, u: number, v: number) {
  const x = Math.min(1, Math.max(0, u)) * (cols - 1)
  const z = Math.min(1, Math.max(0, v)) * (rows - 1)
  const c = Math.min(cols - 2, Math.floor(x))
  const r = Math.min(rows - 2, Math.floor(z))
  const i = r * cols + c
  const a = x - c, b = z - r
  return a + b <= 1
    ? grid[i] * (1 - a - b) + grid[i + 1] * a + grid[i + cols] * b
    : grid[i + 1] * (1 - b) + grid[i + cols] * (1 - a) + grid[i + cols + 1] * (a + b - 1)
}

export function extent(grid: Float32Array) {
  let min = Infinity, max = -Infinity
  for (const h of grid) {
    min = Math.min(min, h)
    max = Math.max(max, h)
  }
  return { min, max }
}

export function raceDimensions([a, b, , d, e]: Transform) {
  return { widthM: Math.hypot(a, d), heightM: Math.hypot(b, e) }
}

export function sampleRaceGrid(transform: Transform, dem: Uint16Array, cols: number, rows: number) {
  if (dem.length !== 481 * 481) throw new Error('대회 표고 자료의 크기가 맞지 않습니다.')
  // An affine page fits inside the 4.8 km square iff all four corners fit.
  // Partial coverage would otherwise extend the last DEM sample into a plateau.
  for (const u of [0, 1]) for (const v of [0, 1]) {
    const { x, z } = worldAt(transform, u, v)
    if (!(Math.abs(x) <= 2400 && Math.abs(z) <= 2400)) return undefined
  }
  const reference = new Float32Array(cols * rows)
  for (let i = 0; i < reference.length; i++) {
    const { x, z } = worldAt(transform, i % cols / (cols - 1), Math.floor(i / cols) / (rows - 1))
    reference[i] = heightAt(dem, 481, 481, .5 + x / 4800, .5 + z / 4800) / 10
  }
  return reference
}

export function alignSample(mapToWorld: number[], data: Uint16Array, cols: number, rows: number) {
  const transform = sampleTransform(mapToWorld)
  const reference = sampleRaceGrid(transform, data, cols, rows)
  if (!reference) throw new Error('도솔산 지도가 표고 자료 범위를 벗어났습니다.')
  return {
    reference, ...raceDimensions(transform),
    toPage: (x: number, z: number) => pageAt(transform, x, z),
  }
}

// Interpolate only the correction to the estimated surface. The original local
// relief survives between anchors, and a single point sets the vertical datum.
export function adjustHeights(source: Float32Array, cols: number, rows: number, aspect: number, invert: boolean, edits: Edit[]) {
  const grid = source.slice()
  if (invert) {
    const { min, max } = extent(grid)
    for (let i = 0; i < grid.length; i++) grid[i] = max + min - grid[i]
  }
  const anchors = new Map<number, Point & { offset: number, meters: number }>()
  for (const e of edits) {
    if (e.kind !== 'height') continue
    const { u, v } = e.point
    const cell = Math.round(v * (rows - 1)) * cols + Math.round(u * (cols - 1))
    anchors.set(cell, { u, v, meters: e.meters, offset: e.meters - heightAt(grid, cols, rows, u, v) })
  }
  if (!anchors.size) return grid
  const offsets = Array.from(anchors.values())
  for (let i = 0; i < grid.length; i++) {
    const u = i % cols / (cols - 1), v = Math.floor(i / cols) / (rows - 1)
    let sum = 0, weights = 0
    for (const p of offsets) {
      const w = 1 / (1e-12 + ((u - p.u) * aspect) ** 2 + (v - p.v) ** 2)
      sum += p.offset * w
      weights += w
    }
    grid[i] += sum / weights
  }
  // Match a clicked point on the actual triangle, even between sample nodes.
  // Repeated projections also handle two adjacent triangles sharing vertices.
  for (let pass = 0; pass < 12; pass++) {
    for (const { u, v, meters } of offsets) {
      const delta = meters - heightAt(grid, cols, rows, u, v)
      if (Math.abs(delta) < .0005) continue
      const x = u * (cols - 1), z = v * (rows - 1)
      const c = Math.min(cols - 2, Math.floor(x)), r = Math.min(rows - 2, Math.floor(z))
      const a = x - c, b = z - r, i = r * cols + c
      const corner = a + b <= 1 ? i : i + cols + 1
      const w0 = Math.abs(1 - a - b), w1 = a + b <= 1 ? a : 1 - b, w2 = 1 - w0 - w1
      const shift = delta / (w0 * w0 + w1 * w1 + w2 * w2)
      grid[corner] += shift * w0
      grid[i + 1] += shift * w1
      grid[i + cols] += shift * w2
    }
  }
  return grid
}

export function paint(classes: Uint8Array, w: number, h: number, edits: Edit[]) {
  for (const edit of edits) {
    if (edit.kind !== 'paint') continue
    const r = Math.max(1, edit.radius * w)
    let last = edit.points[0]
    for (const p of edit.points) {
      const steps = Math.max(1, Math.ceil(Math.hypot((p.u - last.u) * w, (p.v - last.v) * h) * 2 / r))
      for (let k = 1; k <= steps; k++) {
        const x = Math.round((last.u + (p.u - last.u) * k / steps) * (w - 1))
        const y = Math.round((last.v + (p.v - last.v) * k / steps) * (h - 1))
        for (let j = Math.max(0, Math.ceil(y - r)); j <= Math.min(h - 1, y + r); j++) {
          const dx = Math.sqrt(Math.max(0, r * r - (y - j) ** 2))
          classes.fill(edit.cover, j * w + Math.max(0, Math.ceil(x - dx)), j * w + Math.min(w, Math.floor(x + dx) + 1))
        }
      }
      last = p
    }
  }
}
