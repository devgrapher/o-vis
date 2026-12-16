import { worldAt, type Transform } from './registration.ts'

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
  dem?: File
  edits: Edit[]
  invert: boolean
}

// Unpremultiplied RGBA bytes in row order. Accepts browser ImageData as well.
export interface Raster {
  width: number
  height: number
  data: Uint8ClampedArray<ArrayBuffer>
}

// North-up, centred at (0, 0). Width and height span the outer sample centres.
export interface ElevationGrid {
  data: Uint16Array | Float32Array
  cols: number
  rows: number
  widthM: number
  heightM: number
  unitM: number
}

export interface Job extends Settings {
  image: Raster
  aspect?: number
  transform?: Transform
  grid?: ElevationGrid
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
  ground: Raster
  contours: Uint8Array
  course: Uint8Array
  objects: Float32Array
  coverage: number
}

export type Response = { progress: string } | { error: string } | { model: Model }

export function mapped(model: Model, x: number, z: number) {
  const { ground, cols, rows } = model
  if (x < 0 || x >= cols - 1 || z < 0 || z >= rows - 1) return false
  const u = Math.floor((x + .5) / (cols - 1) * ground.width)
  const v = Math.floor((z + .5) / (rows - 1) * ground.height)
  return ground.data[(v * ground.width + u) * 4 + 3] > 120
}

// Same diagonal as the rotated PlaneGeometry. Positive v points down the page (+Z).
export function triangleAt(cols: number, rows: number, u: number, v: number) {
  const x = Math.min(1, Math.max(0, u)) * (cols - 1)
  const z = Math.min(1, Math.max(0, v)) * (rows - 1)
  const c = Math.min(cols - 2, Math.floor(x))
  const r = Math.min(rows - 2, Math.floor(z))
  const i = r * cols + c
  const a = x - c, b = z - r
  return a + b <= 1
    ? { corner: i, right: i + 1, below: i + cols, w0: 1 - a - b, w1: a, w2: b }
    : { corner: i + cols + 1, right: i + 1, below: i + cols, w0: a + b - 1, w1: 1 - b, w2: 1 - a }
}

export function heightAt(grid: Float32Array | Uint16Array, cols: number, rows: number, u: number, v: number) {
  const { corner, right, below, w0, w1, w2 } = triangleAt(cols, rows, u, v)
  return grid[corner] * w0 + grid[right] * w1 + grid[below] * w2
}

export function extent(grid: Float32Array) {
  let min = Infinity, max = -Infinity
  for (const h of grid) {
    min = Math.min(min, h)
    max = Math.max(max, h)
  }
  return { min, max }
}

export function raceDimensions(transform: Transform) {
  const [a, b, , d, e] = transform
  const widthM = Math.hypot(a, d), heightM = Math.hypot(b, e)
  if (transform.length !== 6 || !transform.every(Number.isFinite) || Math.min(widthM, heightM) < 10 ||
      Math.max(widthM, heightM) > 100_000 || a * e - b * d < .5 * widthM * heightM) {
    throw new Error('지도 크기와 기준점의 위치를 확인하세요.')
  }
  return { widthM, heightM }
}

export function validateGrid({ cols, rows, data, widthM, heightM, unitM }: ElevationGrid) {
  if (![cols, rows].every(n => Number.isInteger(n) && n >= 2) || data.length !== cols * rows ||
      ![widthM, heightM, unitM].every(n => Number.isFinite(n) && n > 0) || !data.every(Number.isFinite)) {
    throw new Error('표고 자료의 크기와 고도값을 확인하세요.')
  }
}

export function gridHeight(grid: ElevationGrid, x: number, z: number) {
  return heightAt(grid.data, grid.cols, grid.rows, .5 + x / grid.widthM, .5 + z / grid.heightM) * grid.unitM
}

export function sampleRaceGrid(transform: Transform, grid: ElevationGrid, cols: number, rows: number) {
  validateGrid(grid)
  // An affine page fits inside the grid iff all four corners fit.
  // Partial coverage would otherwise extend the last DEM sample into a plateau.
  for (const u of [0, 1]) for (const v of [0, 1]) {
    const { x, z } = worldAt(transform, u, v)
    if (Math.abs(x) > grid.widthM / 2 || Math.abs(z) > grid.heightM / 2) return undefined
  }
  const reference = new Float32Array(cols * rows)
  for (let i = 0; i < reference.length; i++) {
    const { x, z } = worldAt(transform, i % cols / (cols - 1), Math.floor(i / cols) / (rows - 1))
    reference[i] = gridHeight(grid, x, z)
  }
  return reference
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
      const { corner, right, below, w0, w1, w2 } = triangleAt(cols, rows, u, v)
      const shift = delta / (w0 * w0 + w1 * w1 + w2 * w2)
      grid[corner] += shift * w0
      grid[right] += shift * w1
      grid[below] += shift * w2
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
