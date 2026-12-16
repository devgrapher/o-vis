import { triangleAt } from './model.ts'

type Contact = { line: number, side: number, opposite: number, weight: number }

// A contour has two sides. Use the local normal at each crossing to tell
// which side faces a neighbour, including where a stroke turns back on itself.
function neighbours(lines: number[][], water: Uint8Array, width: number, height: number, cols: number, rows: number) {
  const ids = new Int32Array(width * height)
  const nx = new Int8Array(ids.length), ny = new Int8Array(ids.length)
  for (let l = 0; l < lines.length; l++) {
    const line = lines[l]
    for (let k = 0; k < line.length; k++) {
      const p = line[k], a = line[Math.max(0, k - 4)], b = line[Math.min(line.length - 1, k + 4)]
      ids[p] = l + 1
      nx[p] = Math.floor(a / width) - Math.floor(b / width)
      ny[p] = b % width - a % width
    }
  }
  const direction = new Float64Array(lines.length)
  const graph = lines.map(() => new Map<number, Contact>())
  function link(i: number, j: number, side: number, opposite: number, w: number) {
    const contact = graph[i].get(j)
    if (contact) {
      contact.side += side * w
      contact.opposite += opposite * w
      contact.weight += w
    } else graph[i].set(j, { line: j, side: side * w, opposite: opposite * w, weight: w })
  }
  function scan(offset: number, stride: number, length: number, scale: number, normal: Int8Array) {
    let last = -1, blue = false
    for (let k = 0; k < length; k++) {
      const p = offset + stride * k
      if (water[p]) blue = true
      if (!ids[p]) continue
      if (last >= 0) {
        const d = (p - last) / stride / scale
        const a = normal[last], b = -normal[p]
        // A stream suggests both banks rise away from it. A line folding
        // back on itself suggests higher ground inside, absent other clues.
        if (blue && d < 8) {
          direction[ids[last] - 1] -= a * 2
          direction[ids[p] - 1] -= b * 2
        }
        if (ids[p] === ids[last]) {
          if (d > 1 && a * b > 0) direction[ids[p] - 1] += Math.sign(a) * Math.min(Math.abs(a), Math.abs(b))
        } else if (d < 16 && Math.min(Math.abs(a), Math.abs(b)) >= 3) {
          const w = Math.min(Math.abs(a), Math.abs(b)) / Math.max(1, d)
          link(ids[last] - 1, ids[p] - 1, Math.sign(a), Math.sign(b), w)
          link(ids[p] - 1, ids[last] - 1, Math.sign(b), Math.sign(a), w)
        }
      }
      last = p
      blue = false
    }
  }
  for (let y = 0; y < height; y++) scan(y * width, 1, width, width / (cols - 1), nx)
  for (let x = 0; x < width; x++) scan(x, width, height, height / (rows - 1), ny)
  return { graph, direction }
}

// Infer the uphill side from the scan, then propagate it along parallel
// neighbours. Facing uphill sides indicate a ridge between equal contours.
function reconcile(levels: Float64Array, { graph, direction }: ReturnType<typeof neighbours>, interval: number) {
  const initial = levels.slice()
  const uphill = new Float64Array(levels.length)
  for (let pass = 0; pass < 32; pass++) {
    for (let i = 0; i < levels.length; i++) {
      let vote = 0, w = 0
      for (const { line, side, opposite } of graph[i].values()) {
        vote += side * (.1 * Math.sign(initial[line] - initial[i]) - Math.sign(opposite) * uphill[line])
        w += Math.abs(side)
      }
      uphill[i] = Math.max(-1, Math.min(1, (vote + 2 * direction[i]) / (w || 1)))
    }
  }
  // Relax the signed interval constraints. A weak tie to the original
  // estimates gives each disconnected group a vertical datum.
  const anchor = .002
  for (let pass = 0; pass < 128; pass++) {
    for (let i = 0; i < levels.length; i++) {
      let sum = 0, w = 0
      for (const { line, side, opposite, weight } of graph[i].values()) {
        sum += weight * levels[line] - interval * (side * Math.sign(uphill[i]) - opposite * Math.sign(uphill[line])) / 2
        w += weight
      }
      if (w) levels[i] = (sum / w + anchor * initial[i]) / (1 + anchor)
    }
  }
  // The first crossing is half an interval above the low region.
  for (let i = 0; i < levels.length; i++) levels[i] = (Math.floor(levels[i] / interval) + .5) * interval
}

// Project pixel centres onto the same triangles used by heightAt. Keeping
// just the nearest vertex would make a diagonal stroke undulate on the mesh.
export function contourSamples(lines: number[][], water: Uint8Array, width: number, height: number, cols: number, rows: number) {
  const count = lines.reduce((sum, line) => sum + line.length, 0)
  const corner = new Int32Array(count), right = new Int32Array(count)
  const a = new Float32Array(count), b = new Float32Array(count), c = new Float32Array(count)
  const start = new Int32Array(lines.length + 1)
  let k = 0
  for (let l = 0; l < lines.length; l++) {
    start[l] = k
    for (const p of lines[l]) {
      const u = (p % width + .5) / width, v = (Math.floor(p / width) + .5) / height
      const t = triangleAt(cols, rows, u, v)
      corner[k] = t.corner
      right[k] = t.right
      a[k] = t.w0
      b[k] = t.w1
      c[k] = t.w2
      k++
    }
  }
  start[lines.length] = k
  return { corner, right, a, b, c, start, pairs: neighbours(lines, water, width, height, cols, rows) }
}

// Alternate between fitting one level per stroke and diffusing the correction
// between strokes. Where the grid cannot resolve two lines, share the residual
// by barycentric weight instead of letting whichever line ran last win.
export function levelContours(base: Float32Array, cols: number, interval: number,
                              samples: ReturnType<typeof contourSamples>, dem?: Float32Array) {
  const { corner, right, a, b, c, start } = samples
  if (start.length === 1) return base
  const levels = new Float64Array(start.length - 1)
  let fitted = 0
  const weights = new Float32Array(base.length)
  const sum = new Float32Array(base.length)
  const grid = base.slice()
  const limit = interval * 2
  function sample(h: Float32Array, k: number) {
    const j = right[k]
    return a[k] * h[corner[k]] + b[k] * h[j] + c[k] * h[j + cols - 1]
  }

  // Two contours nearer than a grid cell can demand incompatible vertex
  // heights. Don't introduce a cliff just to satisfy both interpolations.
  function limitEdge(i: number, j: number) {
    const rise = grid[i] - grid[j]
    const bound = Math.max(interval, Math.abs(base[i] - base[j]))
    if (Math.abs(rise) <= bound) return
    const delta = (rise - Math.sign(rise) * bound) / 2
    grid[i] -= delta
    grid[j] += delta
  }

  for (let l = 0; l < levels.length; l++) {
    let low = -Infinity, high = Infinity, total = 0
    for (let k = start[l]; k < start[l + 1]; k++) {
      total += sample(base, k)
      if (dem) {
        const h = sample(dem, k)
        low = Math.max(low, h - limit)
        high = Math.min(high, h + limit)
      }
    }
    // No shared height is compatible with the DEM. Keep its existing slope.
    if (low > high) {
      levels[l] = NaN
      continue
    }
    fitted++
    levels[l] = Math.min(high, Math.max(low, total / (start[l + 1] - start[l])))
    for (let k = start[l]; k < start[l + 1]; k++) {
      weights[corner[k]] += a[k]
      weights[right[k]] += b[k]
      weights[right[k] + cols - 1] += c[k]
    }
  }

  if (!fitted) return base
  if (!dem) reconcile(levels, samples.pairs, interval)
  // Spread the offsets first. Finish with a stronger fit to the ink so
  // unmarked areas stay smooth and don't pull the fitted strokes apart.
  for (let pass = 0; pass < 56; pass++) {
    const strength = pass < 48 ? .35 : 12
    sum.fill(0)
    for (let l = 0; l < levels.length; l++) {
      if (Number.isNaN(levels[l])) continue
      for (let k = start[l]; k < start[l + 1]; k++) {
        const delta = levels[l] - sample(grid, k)
        sum[corner[k]] += a[k] * delta
        sum[right[k]] += b[k] * delta
        sum[right[k] + cols - 1] += c[k] * delta
      }
    }
    for (let i = 0; i < grid.length; i++) {
      const x = i % cols
      let offset = 0, n = dem ? .25 : 0
      if (x) { offset += grid[i - 1] - base[i - 1]; n++ }
      if (x < cols - 1) { offset += grid[i + 1] - base[i + 1]; n++ }
      if (i >= cols) { offset += grid[i - cols] - base[i - cols]; n++ }
      if (i < grid.length - cols) { offset += grid[i + cols] - base[i + cols]; n++ }
      const smooth = base[i] + offset / n
      const w = strength * weights[i]
      const relaxation = !dem && !w ? 1.7 : 1
      const next = grid[i] + ((smooth - grid[i]) * relaxation + strength * sum[i]) / (1 + w)
      grid[i] = dem ? Math.max(dem[i] - limit, Math.min(dem[i] + limit, next)) : next
    }
  }
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < grid.length; i++) {
      if (i % cols) limitEdge(i, i - 1)
      if (i >= cols) limitEdge(i, i - cols)
    }
    if (dem) {
      for (let i = 0; i < grid.length; i++) grid[i] = Math.max(dem[i] - limit, Math.min(dem[i] + limit, grid[i]))
    }
  }
  if (!dem) {
    let min = Infinity
    for (const h of grid) min = Math.min(min, h)
    for (let i = 0; i < grid.length; i++) grid[i] -= min
  }
  return grid
}
