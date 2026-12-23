import { fitScan, projectGps } from './dem.ts'
import type { Point, Tie } from './model.ts'
import type { GpxPoint } from '../gpx.ts'
import { punchSamples, startOffsets, validTiming, type PunchTiming } from './punches.ts'

type Position = { x: number, z: number }
const distance2 = (a: Position, b: Position) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2

// Farthest-point sampling keeps bends and extremities even if a runner
// spends much more time in one small part of the course.
function spread<T extends Position>(points: T[], limit: number, separation = 0) {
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
    if (farthest <= separation ** 2) break
  }
  return selected
}

export function projectTrack(points: GpxPoint[], origin = points[0]) {
  const track = points.map(({ lat, lon }) => projectGps(origin, lat, lon))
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
export type GpxMatch = {
  ties: Tie[]
  failure?: 'circles' | 'track' | 'ambiguous' | 'unmatched' | 'timing' | 'timestamps' | 'offset' | 'punches'
  punches?: { offset: number, visits: number[], count: number }
}

function indexTrack(points: GpxPoint[], mode: 'route' | 'punches' | 'ordered' = 'route', origin = points[0]) {
  if (points.length < (mode === 'ordered' ? 4 : mode === 'punches' ? 5 : 6)) return
  const path = projectTrack(points, origin)
  const span = Math.hypot(path.width, path.height)
  if (span < 30 || span > 140_000) return
  // A grid cell is 0.25% of the GPS extent. Score nearby points within
  // five cells and only use samples within four cells for the final fit.
  // A timed sample can be several metres from the nearest pass even on a
  // small course. Keep the final 20 m cap and require independent visits.
  const step = mode === 'route' ? span / 400 : Math.max(3, span / 400)
  return {
    mode, points, track: path.track, step, span, toleranceM: 10 * step,
    nearest: mode === 'ordered' ? undefined : sampleIndex(path, step),
    samples: mode === 'route' ? spread(path.track, 128) : path.track,
  }
}

function locate({ a, b, tx, tz }: Placement, { x, z }: Position) {
  return { x: a * x - b * z + tx, z: b * x + a * z + tz }
}

function disagree(first: Placement, second: Placement, rings: Position[], toleranceM: number) {
  return rings.some(r => distance2(locate(first, r), locate(second, r)) > toleranceM ** 2)
}

function matchGroup(circles: Point[], path: NonNullable<ReturnType<typeof indexTrack>>, aspect: number) {
  const { step, span, nearest, samples, points, mode } = path
  const rings = circles.map(({ u, v }, index) => ({ x: u * aspect, z: v, u, v, index }))
  const pairs = rings.flatMap((p, i) => rings.slice(i + 1).map(q => ({ p, q, d: distance2(p, q) })))
    .sort((a, b) => b.d - a.d)
  const diameter = Math.sqrt(pairs[0].d)
  if (!diameter) return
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
    // Only a confirmed course gives the ring-to-visit correspondence.
    // Detector output is unordered, even when punch times are available.
    const starts = mode === 'ordered' ? [samples[p.index]] : samples
    const ends = mode === 'ordered' ? [samples[q.index]] : samples
    for (const s of starts) for (const t of ends) {
      const scale = Math.sqrt(distance2(s, t) / d)
      if (scale * diameter < .7 * span || scale * diameter > 1.18 * span) continue
      const a = ((t.x - s.x) * dx + (t.z - s.z) * dz) / d
      const b = ((t.z - s.z) * dx - (t.x - s.x) * dz) / d
      const tx = s.x - a * p.x + b * p.z, tz = s.z - b * p.x - a * p.z
      let score = 0
      for (const ring of rings) {
        const x = a * ring.x - b * ring.z + tx, z = b * ring.x + a * ring.z + tz
        const i = nearest ? nearest(x, z) : ring.index
        if (i !== -1) score += 1 / (1 + distance2({ x, z }, path.track[i]) / (4 * step ** 2))
      }
      if (score >= ambiguityRatio * minScore) placements.push({ a, b, tx, tz, score })
    }
  }
  placements.sort((p, q) => q.score - p.score)
  const best = placements[0]
  if (!best || best.score < minScore) return
  const used = new Set<number>()
  const nearby = rings.flatMap(r => {
    const { x, z } = locate(best, r)
    const i = nearest ? nearest(x, z) : r.index
    if (i === -1 || used.has(i) || distance2({ x, z }, path.track[i]) > Math.min(20, 4 * step) ** 2) return []
    used.add(i)
    return [{ ...r, i }]
  })
  // On compact courses a few metres of GPS noise can depress every score.
  // Accept a weaker fit only if many distinct samples cover almost every ring.
  const precise = best.score - 2 >= .75 * (rings.length - 2)
  const required = mode === 'ordered' ? Math.max(4, .75 * rings.length)
    : mode === 'punches' ? Math.max(5, .8 * rings.length)
    : precise ? Math.max(6, .75 * rings.length) : Math.max(12, .9 * rings.length)
  if (nearby.length < required) return
  // Several adjacent hatch cells can hit different samples of one short
  // track section. Convert the placement tolerance to scan units.
  const separation = Math.min(20, path.toleranceM) / Math.hypot(best.a, best.b)
  const matches = spread(nearby, nearby.length, separation)
  // On a confirmed course repeated visits help check the time shift, but
  // only spatially independent locations can serve as anchors.
  if (matches.length < (mode === 'ordered' ? 4 : required)) return
  // Only a group with enough distinct matches can veto another group.
  // Within it, even a runner-up below minScore may be too close to call.
  const ambiguous = placements.some(other => other.score >= ambiguityRatio * best.score &&
    disagree(best, other, rings, path.toleranceM))
  const anchors = matches.slice(0, 6)
  const ties = anchors.map(({ i, u, v }) => ({ u, v, lat: points[i].lat, lon: points[i].lon }))
  try {
    const { errorM } = fitScan(ties, aspect)
    return { ties, best, rings, ambiguous, matches, errorM }
  } catch {
    return
  }
}

function matchTimed(groups: Point[][], points: GpxPoint[], aspect: number, timing: PunchTiming): GpxMatch {
  if (!validTiming(timing)) return { ties: [], failure: 'timing' }
  if (!points.length || points.some(p => !Number.isFinite(p.timeMs))) return { ties: [], failure: 'timestamps' }
  const offsets = startOffsets(points, timing)
  if (!offsets.length) return { ties: [], failure: 'offset' }
  const { coursePoints } = timing
  const punchCount = timing.splits.length - 2
  if (!coursePoints && (punchCount < 5 || punchCount > 40)) return { ties: [], failure: 'punches' }
  const candidates = groups.filter(g => g.length >= 5 && g.length <= 40)
  if (!coursePoints && !candidates.length) return { ties: [], failure: 'circles' }

  const results = []
  for (const offset of offsets) {
    const punches = punchSamples(points, timing, offset)
    if (punches.length < .75 * punchCount) continue
    const path = indexTrack(punches.map(p => points[p.index]), coursePoints ? 'ordered' : 'punches', points[0])
    if (!path) continue
    const sets = coursePoints ? [punches.map(p => coursePoints[p.visit])] : candidates
    for (const group of sets) {
      const match = matchGroup(group, path, aspect)
      if (match) results.push({ ...match, offset, toleranceM: path.toleranceM, punches, group })
    }
  }
  results.sort((a, b) => b.best.score - a.best.score)
  const winner = results[0]
  if (!winner) return { ties: [], failure: 'punches' }
  for (const other of results) {
    if (other.best.score < .9 * winner.best.score) break
    if (other.ambiguous || disagree(winner.best, other.best, [...winner.rings, ...other.rings], winner.toleranceM)) {
      return { ties: [], failure: 'ambiguous' }
    }
  }
  const { ties, offset, punches, matches, group } = winner
  const count = matches.length
  // The full track can give a tighter fit than single watch samples. Keep
  // it only if every anchor independently agrees with its timed visit.
  if (!coursePoints && group.length >= 6) {
    const path = indexTrack(points)
    const route = path && matchGroup(group, path, aspect)
    if (route && !route.ambiguous && route.errorM < winner.errorM) {
      const visits = route.matches.slice(0, route.ties.length).flatMap(({ index, i }) => {
        const match = matches.find(m => m.index === index)
        if (!match) return []
        const punch = punches[match.i]
        const split = timing.visits?.indexOf(punch.visit) ?? punch.visit
        const time = points[0].timeMs! + (offset + timing.splits[split]) * 1000
        if (points[punch.index].segment !== points[i].segment || Math.abs(time - points[i].timeMs!) > 2500) return []
        return [punch.visit]
      })
      if (visits.length === route.ties.length) return { ties: route.ties, punches: { offset, visits, count } }
    }
  }
  const visits = matches.slice(0, ties.length).map(m => punches[m.i].visit)
  return { ties, punches: { offset, visits, count } }
}

export function matchGpxGroups(groups: Point[][], points: GpxPoint[], aspect: number, timing?: PunchTiming): GpxMatch {
  if (timing) return matchTimed(groups, points, aspect, timing)
  const candidates = groups.filter(group => group.length >= 6 && group.length <= 40)
  if (!candidates.length) return { ties: [], failure: 'circles' }
  const path = indexTrack(points)
  if (!path) return { ties: [], failure: 'track' }

  // Compare each radius independently. Mixing symbols of different sizes
  // would distort both the estimated extent and the required match count.
  let accepted
  for (const group of candidates) {
    const match = matchGroup(group, path, aspect)
    if (!match) continue
    if (match.ambiguous) return { ties: [], failure: 'ambiguous' }
    if (!accepted) {
      accepted = match
      continue
    }
    const { best, rings } = accepted
    if (disagree(best, match.best, [...rings, ...match.rings], path.toleranceM)) {
      return { ties: [], failure: 'ambiguous' }
    }
  }
  return accepted ? { ties: accepted.ties } : { ties: [], failure: 'unmatched' }
}

export function matchGpx(circles: Point[], points: GpxPoint[], aspect: number): Tie[] {
  return matchGpxGroups([circles], points, aspect).ties
}
