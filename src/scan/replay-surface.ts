import { heightAt, type Model } from './model.ts'
import { pageAt, worldAt, type Transform } from './registration.ts'

// Preserve every sample of the scan. Beyond the page use 15 m cells to
// cover the corners of the original race terrain even on a rotated map.
function axis(samples: number, metres: number, corners: number[]) {
  const step = 15 / metres
  const before = Math.ceil(-Math.min(0, ...corners) / step)
  const after = Math.ceil((Math.max(1, ...corners) - 1) / step)
  const size = before + samples + after
  const coordinate = (i: number) => {
    const k = i - before
    if (k < 0) return k * step
    if (k >= samples) return 1 + (k - samples + 1) * step
    return k / (samples - 1)
  }
  const fraction = (u: number) => {
    const k = u < 0 ? u / step : u > 1 ? samples - 1 + (u - 1) / step : u * (samples - 1)
    return (before + k) / (size - 1)
  }
  return { before, size, coordinate, fraction, metres }
}

// Extend the scan-minus-DEM difference into transparent margins. Propagating
// from actual mapped vertices also works for holes and nonrectangular scans.
function blend(delta: Float32Array, horizontal: ReturnType<typeof axis>, vertical: ReturnType<typeof axis>) {
  const { size: cols } = horizontal, { size: rows } = vertical
  const distance = new Float32Array(delta.length)
  for (let i = 0; i < delta.length; i++) {
    if (Number.isNaN(delta[i])) distance[i] = Infinity
  }
  function extend(i: number, j: number, step: number) {
    if (distance[j] + step >= distance[i]) return
    distance[i] = distance[j] + step
    delta[i] = delta[j]
  }
  for (const dir of [1, -1]) {
    const firstRow = dir > 0 ? 0 : rows - 1, firstCol = dir > 0 ? 0 : cols - 1
    for (let z = firstRow; z >= 0 && z < rows; z += dir) {
      const dz = Math.abs(vertical.coordinate(z) - vertical.coordinate(z - dir)) * vertical.metres
      for (let x = firstCol; x >= 0 && x < cols; x += dir) {
        const i = z * cols + x
        if (!distance[i]) continue
        const dx = Math.abs(horizontal.coordinate(x) - horizontal.coordinate(x - dir)) * horizontal.metres
        if (x !== firstCol) extend(i, i - dir, dx)
        if (z !== firstRow) {
          extend(i, i - dir * cols, dz)
          if (x !== firstCol) extend(i, i - dir * (cols + 1), Math.hypot(dx, dz))
          if (x + dir >= 0 && x + dir < cols) {
            const opposite = Math.abs(horizontal.coordinate(x) - horizontal.coordinate(x + dir)) * horizontal.metres
            extend(i, i - dir * (cols - 1), Math.hypot(opposite, dz))
          }
        }
      }
    }
  }
  const margin: number[] = []
  for (let i = 0; i < delta.length; i++) {
    if (!distance[i]) continue
    // Larger datum discrepancies need a longer transition to avoid a cliff.
    const width = Math.min(1600, 90 + 3 * Math.abs(delta[i]))
    const t = Math.min(1, distance[i] / width)
    delta[i] *= 1 - t * t * (3 - 2 * t)
    if (t < 1 && i >= cols && i < delta.length - cols && i % cols && i % cols !== cols - 1) margin.push(i)
  }
  for (let pass = 0; pass < 8; pass++) {
    for (const i of margin) {
      delta[i] = (delta[i - 1] + delta[i + 1] + delta[i - cols] + delta[i + cols]) / 4
    }
  }
}

export function replaySurface(model: Model, heights: Float32Array, transform: Transform, dem: Uint16Array,
                              exaggeration: number, relative: boolean) {
  const { cols, rows, ground } = model
  const [a, b, , d, e] = transform
  const width = Math.hypot(a, d), depth = Math.hypot(b, e)
  if (!transform.every(Number.isFinite) || Math.min(width, depth) < 10 || Math.max(width, depth) > 10_000 ||
      a * e - b * d < .5 * width * depth) throw new Error('도솔산 지도와 기준점의 위치를 확인하세요.')
  if (![cols, rows].every(n => Number.isInteger(n) && n >= 2 && n <= 1024) ||
      heights.length !== cols * rows || dem.length !== 481 * 481 || !heights.every(Number.isFinite) ||
      !Number.isFinite(exaggeration) || exaggeration <= 0) throw new Error('지형 격자와 고도값을 확인하세요.')
  const corners = [-2400, 2400].flatMap(x => [-2400, 2400].map(z => pageAt(transform, x, z)))
  const h = axis(cols, width, corners.map(p => p.u))
  const v = axis(rows, depth, corners.map(p => p.v))
  const count = h.size * v.size
  if (!Number.isFinite(count) || count > 1_200_000) throw new Error('지도 범위가 너무 큽니다. 기준점을 확인하세요.')

  // The cell-centre test matches the standalone cutaway. Protect all four
  // vertices of each visible cell so even the outermost triangles agree.
  const mapped = new Uint8Array(cols * rows)
  const fixed = new Uint8Array(cols * rows)
  for (let z = 0; z < rows - 1; z++) {
    const py = Math.floor((z + .5) * ground.height / (rows - 1))
    for (let x = 0; x < cols - 1; x++) {
      const px = Math.floor((x + .5) * ground.width / (cols - 1))
      if (!(ground.data[4 * (py * ground.width + px) + 3] > 120)) continue
      const i = z * cols + x
      mapped[i] = fixed[i] = fixed[i + 1] = fixed[i + cols] = fixed[i + cols + 1] = 1
    }
  }
  const positions = new Float32Array(count * 3)
  const uv = new Float32Array(count * 2)
  const mapUV = new Float32Array(count * 2)
  const indices = new Uint32Array((h.size - 1) * (v.size - 1) * 6)
  const mapIndices = new Uint32Array((cols - 1) * (rows - 1) * 6)
  const y = new Float32Array(count)
  const delta = new Float32Array(count).fill(NaN)
  let face = 0, sum = 0, samples = 0
  for (let row = 0; row < v.size; row++) {
    const pageV = v.coordinate(row), r = row - v.before
    for (let col = 0; col < h.size; col++) {
      const pageU = h.coordinate(col), c = col - h.before
      const i = row * h.size + col
      const { x, z } = worldAt(transform, pageU, pageV)
      positions[3 * i] = x
      positions[3 * i + 2] = z
      uv[2 * i] = .5 + x / 4800
      uv[2 * i + 1] = .5 - z / 4800
      mapUV[2 * i] = pageU
      mapUV[2 * i + 1] = 1 - pageV
      y[i] = heightAt(dem, 481, 481, .5 + x / 4800, .5 + z / 4800) / 10
      const j = r * cols + c
      if (r >= 0 && r < rows && c >= 0 && c < cols && fixed[j]) {
        delta[i] = heights[j] - y[i]
        if (Math.abs(x) <= 2400 && Math.abs(z) <= 2400) {
          sum += delta[i]
          samples++
        }
      }
      if (row < v.size - 1 && col < h.size - 1) {
        const below = i + h.size
        indices[face++] = i
        indices[face++] = below
        indices[face++] = i + 1
        indices[face++] = below
        indices[face++] = below + 1
        indices[face++] = i + 1
      }
    }
    // Clip opaque scans to the page so their edge colours cannot repeat outside.
    if (r >= 0 && r < rows - 1) {
      const start = (row * (h.size - 1) + h.before) * 6
      const length = (cols - 1) * 6
      mapIndices.set(indices.subarray(start, start + length), r * length)
    }
  }
  if (!samples) throw new Error('복원한 지도가 도솔산 경기장과 겹치지 않습니다.')
  if (relative) {
    const offset = sum / samples
    for (let i = 0; i < count; i++) delta[i] -= offset
  }
  blend(delta, h, v)
  for (let i = 0; i < count; i++) positions[3 * i + 1] = y[i] = (y[i] + delta[i] - 60) * exaggeration

  function terrain(x: number, z: number) {
    const page = pageAt(transform, x, z)
    return heightAt(y, h.size, v.size, h.fraction(page.u), v.fraction(page.v))
  }
  function inside(x: number, z: number) {
    const { u, v } = pageAt(transform, x, z)
    if (u < -1e-8 || v < -1e-8 || u > 1 + 1e-8 || v > 1 + 1e-8) return false
    const col = Math.max(0, Math.min(cols - 2, Math.floor(u * (cols - 1))))
    const row = Math.max(0, Math.min(rows - 2, Math.floor(v * (rows - 1))))
    return !!mapped[row * cols + col]
  }
  return { positions, uv, mapUV, indices, mapIndices, terrain, inside }
}
