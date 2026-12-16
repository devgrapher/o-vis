import { heightAt, triangleAt } from './model.ts'

type Contact = { line: number, side: number, opposite: number, weight: number, water: number }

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
  const wide = lines.map(() => new Map<number, Contact>())
  function link(contacts: Map<number, Contact>, j: number, side: number, opposite: number, w: number, blue: boolean) {
    const contact = contacts.get(j)
    if (contact) {
      contact.side += side * w
      contact.opposite += opposite * w
      contact.weight += w
      if (blue) contact.water += w
    } else contacts.set(j, { line: j, side: side * w, opposite: opposite * w, weight: w, water: blue ? w : 0 })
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
        } else if (Math.min(Math.abs(a), Math.abs(b)) >= 3) {
          const w = Math.min(Math.abs(a), Math.abs(b)) / Math.max(1, d)
          // A long gap is useful for sparse slopes with known uphill sides,
          // but too ambiguous for propagating the direction in a scan alone.
          const contacts = d < 16 ? graph : wide
          const i = ids[last] - 1, j = ids[p] - 1
          link(contacts[i], j, Math.sign(a), Math.sign(b), w, blue && d < 8)
          link(contacts[j], i, Math.sign(b), Math.sign(a), w, blue && d < 8)
        }
      }
      last = p
      blue = false
    }
  }
  for (let y = 0; y < height; y++) scan(y * width, 1, width, width / (cols - 1), nx)
  for (let x = 0; x < width; x++) scan(x, width, height, height / (rows - 1), ny)
  return { graph, wide, direction }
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
  const x = new Float32Array(count), z = new Float32Array(count)
  const corner = new Int32Array(count), right = new Int32Array(count)
  const a = new Float32Array(count), b = new Float32Array(count), c = new Float32Array(count)
  const start = new Int32Array(lines.length + 1)
  let k = 0
  for (let l = 0; l < lines.length; l++) {
    start[l] = k
    for (const p of lines[l]) {
      const u = (p % width + .5) / width, v = (Math.floor(p / width) + .5) / height
      const t = triangleAt(cols, rows, u, v)
      x[k] = u * (cols - 1)
      z[k] = v * (rows - 1)
      corner[k] = t.corner
      right[k] = t.right
      a[k] = t.w0
      b[k] = t.w1
      c[k] = t.w2
      k++
    }
  }
  start[lines.length] = k
  return { corner, right, a, b, c, start, x, z, pairs: neighbours(lines, water, width, height, cols, rows) }
}

type Samples = ReturnType<typeof contourSamples>

function sample(grid: Float32Array, cols: number, s: Samples, k: number) {
  const j = s.right[k]
  return s.a[k] * grid[s.corner[k]] + s.b[k] * grid[j] + s.c[k] * grid[j + cols - 1]
}

function lineMeans(grid: Float32Array, cols: number, samples: Samples) {
  const { start } = samples
  const means = new Float64Array(start.length - 1)
  for (let i = 0; i < means.length; i++) {
    for (let k = start[i]; k < start[i + 1]; k++) means[i] += sample(grid, cols, samples, k)
    means[i] /= start[i + 1] - start[i]
  }
  return means
}

function normal({ start, x, z }: Samples, i: number, k: number) {
  const a = Math.max(start[i], k - 4), b = Math.min(start[i + 1] - 1, k + 4)
  return { nx: z[a] - z[b], nz: x[b] - x[a] }
}

// Choose the uphill side once for each trace. Count signs across the
// stroke, so the steepness of the reference never sets the printed rise.
export function uphillSides(grid: Float32Array, cols: number, rows: number, samples: Samples) {
  const { start, x, z } = samples
  const sides = new Int8Array(start.length - 1)
  const at = (u: number, v: number) => heightAt(grid, cols, rows, u / (cols - 1), v / (rows - 1))
  for (let i = 0; i < sides.length; i++) {
    let votes = 0, count = 0
    for (let k = start[i]; k < start[i + 1]; k++) {
      const { nx, nz } = normal(samples, i, k)
      const length = Math.hypot(nx, nz)
      if (!length) continue
      const dx = 2 * nx / length, dz = 2 * nz / length
      const drop = at(x[k] + dx, z[k] + dz) - at(x[k] - dx, z[k] - dz)
      if (Math.abs(drop) <= 1e-5) continue
      votes += Math.sign(drop)
      count++
    }
    // A broad slope beneath a closed line can give nearly equal votes.
    if (Math.abs(votes) > .05 * count) sides[i] = Math.sign(votes)
  }
  return sides
}

// Retain repeated parallel contacts over short accidental contacts across
// missing ink. Along a slope every step is one map interval. Opposing
// slopes meet at equal levels on either side of a ridge or stream.
function connections({ graph, wide }: Samples['pairs']) {
  const best = new Float64Array(2 * graph.length)
  const edges = []
  for (let i = 0; i < graph.length; i++) {
    const contacts = new Map([...wide[i], ...graph[i]])
    for (const contact of contacts.values()) {
      const { line: j, side, opposite, weight } = contact
      if (j <= i || !side || !opposite) continue
      const a = Math.sign(side), b = Math.sign(opposite)
      const strength = Math.min(Math.abs(side), Math.abs(opposite))
      if (strength < .5 * weight) continue
      const left = 2 * i + Number(a > 0), right = 2 * j + Number(b > 0)
      best[left] = Math.max(best[left], strength)
      best[right] = Math.max(best[right], strength)
      edges.push({ i, j, left, right, strength, contact })
    }
  }
  // Build a maximum spanning forest. A shortcut through a break in the
  // ink must not override the two stronger steps via the interrupted line.
  const parent = graph.map((_, i) => i)
  function root(i: number) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const links: Contact[][] = graph.map(() => [])
  for (const { i, j, left, right, strength, contact } of edges.sort((a, b) => b.strength - a.strength)) {
    if (strength < Math.max(best[left], best[right])) continue
    const u = root(i), v = root(j)
    if (u === v) continue
    parent[v] = u
    links[i].push(contact)
    links[j].push({ ...contact, line: i, side: contact.opposite, opposite: contact.side })
  }
  return links
}

// Repeated blue crossings suggest opposing banks even if a narrow stream
// is invisible in the DEM.
function banks(contact: Contact) {
  return contact.water > .15 * contact.weight
}

function step(i: number, contact: Contact, uphill: Int8Array) {
  if (banks(contact)) return 0
  const { line, side, opposite } = contact
  return Math.sign(Math.sign(side) * uphill[i] - Math.sign(opposite) * uphill[line])
}

function fillDirections(uphill: Int8Array, links: Contact[][], samples: Samples,
                        scan: Float32Array, cols: number, rows: number) {
  // On flat DEM cells continue the slope of a neighbour with a clear vote.
  const known = []
  for (let i = 0; i < uphill.length; i++) if (uphill[i]) known.push(i)
  for (const i of known) {
    for (const contact of links[i]) {
      const { line: to, side, opposite } = contact
      if (uphill[to]) continue
      uphill[to] = (banks(contact) ? -1 : -Math.sign(side) * uphill[i]) * Math.sign(opposite)
      known.push(to)
    }
  }
  if (known.length < uphill.length) {
    const fallback = uphillSides(scan, cols, rows, samples)
    for (let i = 0; i < uphill.length; i++) uphill[i] ||= fallback[i]
  }
}

function guidedLevels(absolute: Float64Array, uphill: Int8Array, links: Contact[][], samples: Samples, interval: number) {
  // Only a common vertical offset is unknown within a connected group.
  const levels = new Float64Array(links.length).fill(NaN)
  const groups: { lines: number[], count: number }[] = []
  const groupId = new Int32Array(links.length)
  for (let i = 0; i < links.length; i++) {
    if (!Number.isNaN(levels[i])) continue
    const group = [i]
    levels[i] = 0
    let offset = 0, count = 0
    for (const j of group) {
      const size = samples.start[j + 1] - samples.start[j]
      offset += size * (absolute[j] - levels[j])
      count += size
      for (const contact of links[j]) {
        const to = contact.line
        if (!Number.isNaN(levels[to])) continue
        levels[to] = levels[j] + interval * step(j, contact, uphill)
        group.push(to)
      }
    }
    for (const j of group) {
      levels[j] += offset / count
      groupId[j] = i
    }
    groups.push({ lines: group, count })
  }

  // A weak contact across missing ink can align two groups without
  // changing the printed steps in either one. Longer traces hold their
  // absolute datum more strongly than short, isolated fragments.
  const shifts = new Float64Array(links.length)
  for (let pass = 0; pass < 24; pass++) {
    for (const { lines, count } of groups) {
      const id = lines[0]
      let sum = 0, w = .1 * count
      for (const i of lines) {
        for (const contact of samples.pairs.graph[i].values()) {
          const { line: j, weight } = contact
          if (groupId[j] === id) continue
          const diff = levels[j] + shifts[groupId[j]] - levels[i]
          sum += weight * (diff - step(i, contact, uphill) * interval)
          w += weight
        }
      }
      shifts[id] = sum / w
    }
  }
  for (let i = 0; i < levels.length; i++) levels[i] += shifts[groupId[i]]
  return levels
}

export function levelContours(base: Float32Array, cols: number, interval: number, samples: Samples) {
  const levels = lineMeans(base, cols, samples)
  if (!levels.length) return base
  reconcile(levels, samples.pairs, interval)
  return interpolate(levels, cols, interval, samples, base)
}

export function guidedContours(dem: Float32Array, scan: Float32Array, cols: number, rows: number,
                               interval: number, samples: Samples) {
  const uphill = uphillSides(dem, cols, rows, samples)
  if (!uphill.some(Boolean)) return
  const links = connections(samples.pairs)
  fillDirections(uphill, links, samples, scan, cols, rows)
  const levels = guidedLevels(lineMeans(dem, cols, samples), uphill, links, samples, interval)
  const initial = initialSurface(levels, uphill, samples, cols, rows, interval)
  return interpolate(levels, cols, interval, samples, initial, true)
}

// Start with the nearest contour. Beyond the last line the only inferred
// relief is the remaining half interval on its uphill or downhill side.
function initialSurface(levels: Float64Array, sides: Int8Array, samples: Samples,
                        cols: number, rows: number, interval: number) {
  const { start, x, z } = samples
  const grid = new Float32Array(cols * rows)
  const nearest = new Int32Array(grid.length).fill(-1)
  const distance = new Float32Array(grid.length).fill(Infinity)
  const line = new Int32Array(x.length)
  function visit(i: number, k: number) {
    if (k < 0) return
    const d = (i % cols - x[k]) ** 2 + (Math.floor(i / cols) - z[k]) ** 2
    if (d < distance[i]) {
      distance[i] = d
      nearest[i] = k
    }
  }
  for (let l = 0; l < levels.length; l++) {
    for (let k = start[l]; k < start[l + 1]; k++) {
      line[k] = l
      visit(Math.round(z[k]) * cols + Math.round(x[k]), k)
    }
  }
  for (const dir of [1, -1]) {
    for (let i = dir > 0 ? 0 : grid.length - 1; i >= 0 && i < grid.length; i += dir) {
      if (i % cols !== (dir > 0 ? 0 : cols - 1)) visit(i, nearest[i - dir])
      if (i - dir * cols >= 0 && i - dir * cols < grid.length) visit(i, nearest[i - dir * cols])
    }
  }
  for (let i = 0; i < grid.length; i++) {
    const k = nearest[i], l = line[k]
    const { nx, nz } = normal(samples, l, k)
    const dx = i % cols - x[k], dz = Math.floor(i / cols) - z[k]
    const side = Math.sign(dx * nx + dz * nz)
    grid[i] = levels[l] + side * sides[l] * interval / 2
  }
  // Interpolate wide slopes across their full span. Prefer the shorter
  // span through a cell when both axes cross a pair of contours.
  const span = new Float32Array(grid.length).fill(Infinity)
  function ramp(offset: number, stride: number, length: number, axis: Float32Array) {
    let last = -1
    for (let n = 0; n < length; n++) {
      const i = offset + n * stride
      if (distance[i] > .5) continue
      if (last >= 0 && n > last + 1) {
        const a = nearest[offset + last * stride], b = nearest[i]
        const h = levels[line[a]], rise = levels[line[b]] - h
        const width = axis[b] - axis[a]
        if (Math.abs(Math.abs(rise) - interval) < .001) {
          for (let t = last + 1; t < n; t++) {
            const j = offset + t * stride
            if (width >= span[j]) continue
            grid[j] = h + rise * (t - axis[a]) / width
            span[j] = width
          }
        }
      }
      last = n
    }
  }
  for (let row = 0; row < rows; row++) ramp(row * cols, 1, cols, x)
  for (let col = 0; col < cols; col++) ramp(col, cols, rows, z)
  return grid
}

// Alternate between fitting one level per stroke and diffusing the correction
// between strokes. Where the grid cannot resolve two lines, share the residual
// by barycentric weight instead of letting whichever line ran last win.
function interpolate(levels: Float64Array, cols: number, interval: number, samples: Samples, initial: Float32Array, guided = false) {
  const { corner, right, a, b, c, start } = samples
  // For a scan alone smooth corrections to its integrated slope. With
  // known levels smooth the height itself, weakly retaining the ramps.
  const base = guided ? new Float32Array(initial.length) : initial
  const weights = new Float32Array(base.length)
  const sum = new Float32Array(base.length)
  const grid = initial.slice()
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
    for (let k = start[l]; k < start[l + 1]; k++) {
      weights[corner[k]] += a[k]
      weights[right[k]] += b[k]
      weights[right[k] + cols - 1] += c[k]
    }
  }

  // Spread the offsets first. Finish with a stronger fit to the ink so
  // unmarked areas stay smooth and don't pull the fitted strokes apart.
  for (let pass = 0; pass < 56; pass++) {
    const strength = pass < 48 ? .35 : 12
    sum.fill(0)
    for (let l = 0; l < levels.length; l++) {
      for (let k = start[l]; k < start[l + 1]; k++) {
        const delta = levels[l] - sample(grid, cols, samples, k)
        sum[corner[k]] += a[k] * delta
        sum[right[k]] += b[k] * delta
        sum[right[k] + cols - 1] += c[k] * delta
      }
    }
    for (let i = 0; i < grid.length; i++) {
      const x = i % cols
      let n = guided ? .1 : 0, offset = initial[i] * n
      if (x) { offset += grid[i - 1] - base[i - 1]; n++ }
      if (x < cols - 1) { offset += grid[i + 1] - base[i + 1]; n++ }
      if (i >= cols) { offset += grid[i - cols] - base[i - cols]; n++ }
      if (i < grid.length - cols) { offset += grid[i + cols] - base[i + cols]; n++ }
      const smooth = base[i] + offset / n
      const w = strength * weights[i]
      const relaxation = !w ? 1.7 : 1
      const next = grid[i] + ((smooth - grid[i]) * relaxation + strength * sum[i]) / (1 + w)
      grid[i] = next
    }
  }
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < grid.length; i++) {
      if (i % cols) limitEdge(i, i - 1)
      if (i >= cols) limitEdge(i, i - cols)
    }
  }
  if (guided) {
    // Suppress single-vertex spikes while leaving linear slopes intact.
    sum.set(grid)
    for (let i = cols + 1; i < grid.length - cols - 1; i++) {
      if (!(i % cols) || i % cols === cols - 1) continue
      const change = (sum[i - 1] + sum[i + 1] + sum[i - cols] + sum[i + cols]) / 4 - grid[i]
      const excess = Math.abs(change) - interval / 8
      if (excess > 0) grid[i] += Math.sign(change) * excess * .75
    }
  } else {
    let min = Infinity
    for (const h of grid) min = Math.min(min, h)
    for (let i = 0; i < grid.length; i++) grid[i] -= min
  }
  return grid
}
