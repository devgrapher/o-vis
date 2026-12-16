import type { Point } from './model.ts'

type Ring = Point & { radius: number, score: number }

function addDistinct(rings: Ring[], candidates: Ring[], width: number, height: number) {
  for (const p of candidates.sort((a, b) => b.score - a.score)) {
    if (rings.length === 64) break
    if (rings.some(q => Math.hypot((p.u - q.u) * width, (p.v - q.v) * height) < Math.max(p.radius, q.radius))) continue
    rings.push(p)
  }
}

// A thick stroke can give several pixel centres the same vote. Use all
// the ink near the rim, even where only part of the ring is visible.
function refine({ u, v, radius }: Ring, course: Uint8Array, width: number, height: number): Point[] {
  const x = Math.floor(u * width), y = Math.floor(v * height)
  const band = Math.max(2, radius * .16), size = Math.ceil(radius + band)
  const core = radius / 2
  let inside = 0, n = 0, sx = 0, sy = 0, sr = 0
  let xx = 0, xy = 0, yy = 0, xr = 0, yr = 0
  for (let j = Math.max(-size, -y); j <= Math.min(size, height - y - 1); j++) {
    for (let i = Math.max(-size, -x); i <= Math.min(size, width - x - 1); i++) {
      if (!course[(y + j) * width + x + i]) continue
      const r = Math.hypot(i, j)
      if (r < core) inside++
      if (Math.abs(r - radius) > band) continue
      const nx = i / r, ny = j / r
      n++
      sx += nx
      sy += ny
      sr += r
      xx += nx * nx
      xy += nx * ny
      yy += ny * ny
      xr += i
      yr += j
    }
  }
  // A number can produce a convincing rim but has ink through the middle.
  if (!n || inside > .2 * Math.PI * core * core) return []
  // Fit r ≈ R + nx*dx + ny*dy. Subtract the means to eliminate R.
  xx -= sx * sx / n
  xy -= sx * sy / n
  yy -= sy * sy / n
  xr -= sx * sr / n
  yr -= sy * sr / n
  const det = xx * yy - xy * xy
  if (det > 0) {
    const dx = (xr * yy - yr * xy) / det
    const dy = (yr * xx - xr * xy) / det
    if (Math.hypot(dx, dy) < band) return [{ u: u + dx / width, v: v + dy / height }]
  }
  return [{ u, v }]
}

// Vote for circle centres using only the sparse course ink. Unlike a flood
// fill, a partial circumference still counts when the overprint has gaps.
export function courseCircles(course: Uint8Array, width: number, height: number): Point[] {
  const ink: number[] = []
  for (let i = 0; i < course.length; i++) {
    if (course[i]) ink.push(i)
    if (ink.length > 80_000) return []
  }
  if (!ink.length) return []
  const offsets = (r: number, count = 48) => Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * i / count
    return Math.round(r * Math.cos(angle)) + width * Math.round(r * Math.sin(angle))
  })
  const votes = new Uint8Array(course.length)
  function centres(circle: number[], threshold: number) {
    const peaks: number[] = []
    votes.fill(0)
    for (const delta of circle) {
      for (const i of ink) {
        const j = i + delta
        if (j >= 0 && j < votes.length && ++votes[j] === threshold) peaks.push(j)
      }
    }
    return peaks
  }

  const candidates: Ring[] = []
  const maxRadius = Math.min(Math.max(width, height) / 22, Math.min(width, height) / 4)
  for (let radius = 5; radius <= maxRadius; radius++) {
    const circle = offsets(radius), inner = offsets(.68 * radius), outer = offsets(1.32 * radius)
    // Reject solid blobs, text and nearby strokes of a thicker line.
    for (const j of centres(circle, 19)) {
      const x = j % width + .5, y = Math.floor(j / width) + .5
      if (Math.min(x, width - x, y, height - y) < radius) continue
      let score = votes[j]
      for (let k = 0; k < circle.length && score >= 19; k++) {
        if (course[j + inner[k]] || course[j + outer[k]]) score--
      }
      if (score >= 19) candidates.push({ u: x / width, v: y / height, radius, score })
      if (candidates.length > 50_000) return []
    }
  }

  const rings: Ring[] = []
  addDistinct(rings, candidates, width, height)
  // Repeated characters in a legend can outnumber the actual controls.
  // Choose the common radius with the most total circumference support.
  const group = (r: Ring) => rings.filter(p => Math.abs(r.radius - p.radius) <= Math.max(1, r.radius * .12))
  const support = (group: Ring[]) => group.length < 6 ? group.length : group.reduce((sum, p) => sum + p.score, 0)
  const controls = rings.map(group).sort((a, b) => support(b) - support(a))[0] ?? []

  // Recover broken overprints only at the radius established by clear rings.
  // Sample twice as densely and allow a one-pixel radial shift after resizing.
  if (controls.length >= 6) {
    const radii = controls.map(p => p.radius).sort((a, b) => a - b)
    const radius = radii[Math.floor(radii.length / 2)]
    const samples = 96
    const band = (r: number) => {
      const a = offsets(r - 1, samples), b = offsets(r, samples), c = offsets(r + 1, samples)
      return (j: number, k: number) => course[j + a[k]] || course[j + b[k]] || course[j + c[k]]
    }
    const rim = band(radius), inner = band(.82 * radius), outer = band(1.18 * radius)
    const finish = band(.68 * radius)
    const partial: Ring[] = []
    for (const j of centres(offsets(radius), 8)) {
      const x = j % width + .5, y = Math.floor(j / width) + .5
      if (Math.min(x, width - x, y, height - y) < 1.18 * radius + 1) continue
      let hits = 0, noise = 0, pairs = 0
      for (let k = 0; k < samples; k++) {
        if (rim(j, k)) {
          hits++
          if (k < samples / 2 && rim(j, k + samples / 2)) pairs++
        }
        if (inner(j, k) || outer(j, k) || finish(j, k)) noise++
      }
      // Require a quarter of the rim and ink on opposite sides. Allow a
      // few off-ring samples where a course leg joins a broken circle.
      const score = hits - noise
      if (hits >= samples / 4 && score >= samples / 5 && pairs >= 2) {
        partial.push({ u: x / width, v: y / height, radius, score })
      }
    }
    addDistinct(controls, partial, width, height)
  }
  return controls.flatMap(p => refine(p, course, width, height))
}
