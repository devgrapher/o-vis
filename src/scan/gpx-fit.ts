import { fitScan, projectGps } from './dem.ts'
import type { Point, Tie } from './model.ts'
import type { GpxPoint } from '../gpx.ts'

type Position = { x: number, z: number }
const distance2 = (a: Position, b: Position) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2

// Farthest-point sampling keeps bends and extremities even if a runner
// spends much more time in one small part of the course.
function spread<T extends Position>(points: T[], limit: number) {
  const distances = new Float64Array(points.length).fill(Infinity)
  const selected: T[] = []
  let next = points.reduce((p, q) => p.z < q.z ? p : q)
  while (selected.length < limit) {
    const point = next
    selected.push(point)
    let farthest = 0
    for (let i = 0; i < points.length; i++) {
      const d = distances[i] = Math.min(distances[i], distance2(points[i], point))
      if (d > farthest) {
        next = points[i]
        farthest = d
      }
    }
    if (!farthest) break
  }
  return selected
}

export function projectTrack(points: GpxPoint[]) {
  const track = points.map(({ lat, lon }) => projectGps(points[0], lat, lon))
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const { x, z } of track) {
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, z)
    bottom = Math.max(bottom, z)
  }
  return { track, left, top, width: right - left, height: bottom - top }
}

// Score many candidate placements against actual samples. Gaps between
// segments never create a fictional route through a control.
function sampleIndex({ track, left, top }: ReturnType<typeof projectTrack>, step: number) {
  const padding = 6, side = 401 + 2 * padding
  const nearest = new Int32Array(side * side).fill(-1)
  const distances = new Float32Array(nearest.length).fill(25)
  for (let i = 0; i < track.length; i++) {
    const x = (track[i].x - left) / step + padding, y = (track[i].z - top) / step + padding
    for (let row = Math.round(y) - 5; row <= y + 5; row++) {
      for (let col = Math.round(x) - 5; col <= x + 5; col++) {
        const j = row * side + col, d = (x - col) ** 2 + (y - row) ** 2
        if (d < distances[j]) {
          distances[j] = d
          nearest[j] = i
        }
      }
    }
  }
  return (x: number, z: number) => {
    const col = Math.round((x - left) / step) + padding, row = Math.round((z - top) / step) + padding
    return col < 0 || row < 0 || col >= side || row >= side ? -1 : nearest[row * side + col]
  }
}

type Placement = { a: number, b: number, tx: number, tz: number, score: number }

// No timing assumption: the printed start triangle has no punch. A runner
// may miss its centre and start recording before or after the start line.
export function matchGpx(circles: Point[], points: GpxPoint[], aspect: number): Tie[] {
  if (circles.length < 6 || circles.length > 40 || points.length < 6) return []
  const path = projectTrack(points)
  const span = Math.hypot(path.width, path.height)
  if (span < 30 || span > 140_000) return []
  // A grid cell is 0.25% of the GPS extent. Score nearby points within
  // five cells and only use samples within four cells for the final fit.
  const step = span / 400
  const nearest = sampleIndex(path, step)
  const samples = spread(path.track, 128)
  const rings = circles.map(({ u, v }) => ({ x: u * aspect, z: v, u, v }))
  const pairs = rings.flatMap((p, i) => rings.slice(i + 1).map(q => ({ p, q, d: distance2(p, q) })))
    .sort((a, b) => b.d - a.d)
  const diameter = Math.sqrt(pairs[0].d)
  const placements: Placement[] = []
  // The two seed rings match by construction. Keep all candidates that
  // could make even the lowest acceptable score ambiguous.
  const minScore = 2 + .6 * (rings.length - 2)
  const ambiguityRatio = .9
  // Two well separated correspondences determine rotation, scale and
  // translation. Test the remaining rings, allowing a few missed punches.
  for (const { p, q, d } of pairs.slice(0, 24)) {
    if (d < .36 * diameter ** 2) break
    const dx = q.x - p.x, dz = q.z - p.z
    for (const s of samples) for (const t of samples) {
      const scale = Math.sqrt(distance2(s, t) / d)
      if (scale * diameter < .7 * span || scale * diameter > 1.18 * span) continue
      const a = ((t.x - s.x) * dx + (t.z - s.z) * dz) / d
      const b = ((t.z - s.z) * dx - (t.x - s.x) * dz) / d
      const tx = s.x - a * p.x + b * p.z, tz = s.z - b * p.x - a * p.z
      let score = 0
      for (const ring of rings) {
        const x = a * ring.x - b * ring.z + tx, z = b * ring.x + a * ring.z + tz
        const i = nearest(x, z)
        if (i !== -1) score += 1 / (1 + distance2({ x, z }, path.track[i]) / (4 * step ** 2))
      }
      if (score >= ambiguityRatio * minScore) placements.push({ a, b, tx, tz, score })
    }
  }
  placements.sort((p, q) => q.score - p.score)
  const best = placements[0]
  if (!best || best.score < minScore) return []
  const locate = ({ a, b, tx, tz }: Placement, { x, z }: Position) => ({
    x: a * x - b * z + tx, z: b * x + a * z + tz,
  })
  // A symmetric or dense course can have two equally convincing answers.
  for (const other of placements) {
    if (other.score < ambiguityRatio * best.score) break
    if (rings.some(r => distance2(locate(best, r), locate(other, r)) > (10 * step) ** 2)) return []
  }
  const used = new Set<number>()
  const matches = rings.flatMap(r => {
    const { x, z } = locate(best, r)
    const i = nearest(x, z)
    if (i === -1 || used.has(i) || distance2({ x, z }, path.track[i]) > Math.min(20, 4 * step) ** 2) return []
    used.add(i)
    return [{ ...r, i }]
  })
  // On compact courses a few metres of GPS noise can depress every score.
  // Accept a weaker fit only if many distinct samples cover almost every ring.
  const precise = best.score - 2 >= .75 * (rings.length - 2)
  const required = precise ? Math.max(6, .75 * rings.length) : Math.max(12, .9 * rings.length)
  if (matches.length < required) return []
  const ties = spread(matches, 6).map(({ i, u, v }) => ({ u, v, lat: points[i].lat, lon: points[i].lon }))
  try {
    fitScan(ties, aspect)
    return ties
  } catch {
    return []
  }
}
