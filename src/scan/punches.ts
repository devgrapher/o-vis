import type { GpxPoint } from '../gpx.ts'
import type { Point } from './model.ts'

export interface PunchTiming {
  /** Official cumulative seconds, including 0 and the finish. */
  splits: number[]
  /** Original visit numbers including start and finish, for missing punches. */
  visits?: number[]
  /** Official start minus the first GPX timestamp in seconds. Negative for a late recording. */
  startOffsetSeconds?: number
  /** Confirmed positions in the current crop, including triangle and finish. */
  coursePoints?: Point[]
}

export type PunchSample = { visit: number, index: number }

export function validTiming({ splits, visits, startOffsetSeconds, coursePoints }: PunchTiming) {
  const increasing = (values: number[]) => values[0] === 0 &&
    values.every((v, i) => Number.isFinite(v) && (!i || v > values[i - 1]))
  if (!Array.isArray(splits) || splits.length < 3 || splits.length > 256 || !increasing(splits)) return false
  if (visits && (!Array.isArray(visits) || visits.length !== splits.length || !increasing(visits) ||
      !visits.every(Number.isSafeInteger) || visits.at(-1)! > 255)) return false
  if (startOffsetSeconds !== undefined && !Number.isFinite(startOffsetSeconds)) return false
  const finish = visits?.at(-1) ?? splits.length - 1
  return !coursePoints || (Array.isArray(coursePoints) && coursePoints.length === finish + 1 &&
    coursePoints.every(p => p && Number.isFinite(p.u) && p.u >= 0 && p.u <= 1 &&
      Number.isFinite(p.v) && p.v >= 0 && p.v <= 1))
}

// A result clock and a watch can have different time zones. Search only a
// small amount of lead-in/out and apply one constant shift to every punch.
export function startOffsets(points: GpxPoint[], timing: PunchTiming) {
  const { startOffsetSeconds, splits } = timing
  if (startOffsetSeconds !== undefined) return [startOffsetSeconds]
  const extra = (points.at(-1)!.timeMs! - points[0].timeMs!) / 1000 - splits.at(-1)!
  if (Math.abs(extra) > 60) return []
  const low = Math.min(0, Math.floor(extra)) - 5
  const high = Math.max(0, Math.ceil(extra)) + 5
  return Array.from({ length: high - low + 1 }, (_, i) => low + i)
}

// Only intermediate visits are printed control circles. Never use the start
// triangle, assume the track begins at the start line, or bridge a GPX gap.
export function punchSamples(points: GpxPoint[], { splits, visits }: PunchTiming, offset: number) {
  const samples: PunchSample[] = []
  for (let i = 1; i < splits.length - 1; i++) {
    const time = points[0].timeMs! + (offset + splits[i]) * 1000
    if (time < points[0].timeMs! || time > points.at(-1)!.timeMs!) continue
    let lo = 0, hi = points.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (points[mid].timeMs! < time) lo = mid + 1
      else hi = mid
    }
    const next = points[lo], prev = points[lo - 1]
    if (next.timeMs !== time && prev && (prev.segment !== next.segment || next.timeMs! - prev.timeMs! > 120_000)) continue
    const index = prev && time - prev.timeMs! < next.timeMs! - time ? lo - 1 : lo
    if (Math.abs(points[index].timeMs! - time) > 2500 || index === samples.at(-1)?.index) continue
    samples.push({ visit: visits?.[i] ?? i, index })
  }
  return samples
}
