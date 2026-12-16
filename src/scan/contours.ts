export function maxStrokeFor(width: number, height: number) {
  return Math.max(4, Math.ceil(Math.max(width, height) * .004))
}

// Topology-preserving thinning (Zhang–Suen). Work on a padded copy so that
// strokes ending on the edge of the page have the same neighbours as the rest.
function thin(mask: Uint8Array, width: number, height: number, maxStroke: number) {
  const stride = width + 2
  const ink = new Uint8Array(stride * (height + 2))
  const active = new Int32Array(mask.length)
  let count = 0
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    const p = i + 2 * Math.floor(i / width) + stride + 1
    ink[p] = 1
    active[count++] = p
  }
  const remove = new Int32Array(count)
  for (let pass = 0; pass < maxStroke; pass++) {
    const before = count
    for (let side = 0; side < 2; side++) {
      let n = 0, kept = 0
      for (let k = 0; k < count; k++) {
        const i = active[k]
        const a = ink[i - stride], b = ink[i - stride + 1], c = ink[i + 1], d = ink[i + stride + 1]
        const e = ink[i + stride], f = ink[i + stride - 1], g = ink[i - 1], h = ink[i - stride - 1]
        const neighbours = a + b + c + d + e + f + g + h
        const runs = neighbours - (a * b + b * c + c * d + d * e + e * f + f * g + g * h + h * a)
        const keep = side ? a * g * (c + e) : c * e * (a + g)
        if (neighbours >= 2 && neighbours <= 6 && runs === 1 && !keep) remove[n++] = i
        else active[kept++] = i
      }
      for (let k = 0; k < n; k++) ink[remove[k]] = 0
      count = kept
    }
    if (count === before) break
  }
  return { ink, points: active.subarray(0, count), stride }
}

// Ignore diagonal shortcuts round a right angle. Stop at junctions: two
// neighbouring contours joined by a brown symbol need not be the same line.
function skeleton(mask: Uint8Array, width: number, height: number, maxStroke: number) {
  const { ink, points, stride } = thin(mask, width, height, maxStroke)
  const offsets = [-stride, 1, stride, -1]
  const degree = new Uint8Array(ink.length)
  function neighbour(i: number, previous: number) {
    let result = 0, n = 0
    for (let d = 0; d < 4; d++) {
      const a = offsets[d], b = offsets[(d + 1) % 4]
      const j = ink[i + a] ? i + a : !ink[i + b] && ink[i + a + b] ? i + a + b : 0
      if (j) {
        if (j !== previous) result = j
        n++
      }
    }
    degree[i] = n
    return result
  }
  for (const p of points) neighbour(p, 0)
  return { ink, points, stride, degree, neighbour }
}

function matchEnds(strokes: ReturnType<typeof skeleton>, mask: Uint8Array, width: number,
                   height: number, maxStroke: number) {
  const { ink, points, stride, degree, neighbour } = strokes
  // Extend the ends back through their own ink. Thinning can otherwise
  // turn a narrow gap in a thick index contour into a much wider one.
  const gap = 2 * maxStroke
  const binSize = 2 * gap
  const buckets = Math.ceil(width / binSize) + 2
  const nearby = new Map<number, number[]>()
  const ends = new Map<number, { dx: number, dy: number, reach: number, match: number }>()
  const bucket = (p: number) => Math.floor(p % stride / binSize) + buckets * Math.floor(p / stride / binSize)
  for (const p of points) {
    if (degree[p] !== 1) continue
    let i = p, previous = 0
    for (let k = 0; k < maxStroke && (k === 0 || degree[i] === 2); k++) {
      const j = neighbour(i, previous)
      previous = i
      i = j
    }
    const x = p % stride, y = Math.floor(p / stride)
    const dx = x - i % stride, dy = y - Math.floor(i / stride)
    const length = Math.hypot(dx, dy)
    if (length < 2.5) continue
    let reach = 0
    for (let k = 1; k <= maxStroke; k++) {
      const u = x + Math.round(dx * k / length), v = y + Math.round(dy * k / length)
      if (u < 1 || u > width || v < 1 || v > height || !mask[(v - 1) * width + u - 1]) break
      reach = k
    }
    ends.set(p, { dx: dx / length, dy: dy / length, reach, match: 0 })
    const key = bucket(p)
    if (!nearby.has(key)) nearby.set(key, [])
    nearby.get(key)!.push(p)
  }

  function between(p: number, q: number) {
    const dx = q % stride - p % stride, dy = Math.floor(q / stride) - Math.floor(p / stride)
    const steps = Math.max(Math.abs(dx), Math.abs(dy))
    const path: number[] = []
    for (let k = 1; k < steps; k++) path.push(p + Math.round(dx * k / steps) + stride * Math.round(dy * k / steps))
    return path
  }

  // Require a mutual best match, aligned with both tangents and with
  // no intervening centreline. Parallel lines are often only pixels apart.
  for (const [p, end] of ends) {
    let best = Infinity
    const key = bucket(p)
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      for (const q of nearby.get(key + y * buckets + x) ?? []) {
        if (p === q) continue
        const other = ends.get(q)!
        const dx = q % stride - p % stride, dy = Math.floor(q / stride) - Math.floor(p / stride)
        const length = Math.hypot(dx, dy)
        if (length > gap + end.reach + other.reach) continue
        const alignment = Math.min(dx * end.dx + dy * end.dy, -dx * other.dx - dy * other.dy) / length
        const score = length * (3 - 2 * alignment)
        if (alignment < .85 || score >= best) continue
        if (between(p, q).some(k => ink[k])) continue
        end.match = q
        best = score
      }
    }
  }

  const bridges = new Map<number, number>()
  const occupied = new Set<number>()
  for (const [p, { match }] of ends) {
    if (match <= p || ends.get(match)?.match !== p) continue
    const path = between(p, match)
    if (path.some(i => occupied.has(i))) continue
    for (const i of path) occupied.add(i)
    bridges.set(p, match)
    bridges.set(match, p)
  }
  return { bridges, between }
}

// Each path is an ordered list of row-major source pixels. Keep inferred
// connections separate from the mask that the editor shows to the user.
export function traceContours(mask: Uint8Array, width: number, height: number, maxStroke: number) {
  const strokes = skeleton(mask, width, height, maxStroke)
  const { ink, points, stride, degree, neighbour } = strokes
  const { bridges, between } = matchEnds(strokes, mask, width, height, maxStroke)
  const pixel = (p: number) => p % stride - 1 + (Math.floor(p / stride) - 1) * width
  const seen = new Uint8Array(ink.length)
  const lines: number[][] = []
  // Start at open ends first. The second pass also visits closed loops.
  for (const cycles of [false, true]) {
    for (const p of points) {
      if (seen[p] || !degree[p] || degree[p] > 2) continue
      let i = p, previous = 0
      if (!cycles) {
        const j = neighbour(p, 0), k = neighbour(p, j) || bridges.get(p) || 0
        if (k && degree[j] <= 2 && degree[k] <= 2) continue
        previous = degree[j] > 2 ? j : k
      }
      const line: number[] = []
      while (i && degree[i] <= 2 && !seen[i]) {
        seen[i] = 1
        line.push(pixel(i))
        let j = neighbour(i, previous)
        if (!j && bridges.has(i)) {
          j = bridges.get(i)!
          for (const k of between(i, j)) line.push(pixel(k))
        }
        previous = i
        i = j
      }
      if (line.length >= maxStroke) lines.push(line)
    }
  }
  return lines
}
