import { worldAt, type TerrainMap } from './map.ts'

export type TrackPoint = [east: number, south: number, altitude: number]
export type Position = [east: number, south: number]

export interface Result {
  overall: number
  /** Zero if the cumulative time is available but the preceding punch is missing. */
  split: number
  tied?: boolean
  // A missed control can leave a ranked split without a valid cumulative time.
  rivals?: [previous: number | null, duration: number][]
  /** All comparable cumulative times in seconds at this punch, including rivals without a timed leg. */
  pointRivals?: number[]
}

export interface RaceData {
  /** Local east, south and altitude in metres. */
  track: TrackPoint[]
  /** Elapsed seconds from zero. Omit for one sample per second. */
  times?: number[]
  /** Sample indices that begin a new, disconnected path. */
  breaks?: number[]
  timed?: boolean
  hasAltitude?: boolean
  /** Playback seconds for each visit, including start (0) and finish. */
  splits?: number[]
  /** Official cumulative seconds when GPS playback reaches the visits at different times. */
  resultSplits?: number[]
  /** One position per split. Omit to use the recorded positions. */
  controls?: Position[]
  distance?: number
  ascent?: number
}

export function clock(seconds: number) {
  const pad = (value: number) => String(Math.floor(value)).padStart(2, '0')
  return [pad(seconds / 3600), pad((seconds / 60) % 60), pad(seconds % 60)].join(':')
}

export function shortClock(seconds: number) {
  return clock(Math.round(seconds)).replace(/^00:|^0/, '')
}

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
export const mix = (a: number, b: number, fraction: number) => a + (b - a) * fraction

function validTimes(values: number[]) {
  return values.length >= 2 && values[0] === 0 &&
    values.every((time, i) => Number.isFinite(time) && (!i || time > values[i - 1]))
}

export function interpolatePoint(a: TrackPoint, b: TrackPoint, fraction: number): TrackPoint {
  return [mix(a[0], b[0], fraction), mix(a[1], b[1], fraction), mix(a[2], b[2], fraction)]
}

export class Race {
  readonly data: Required<Omit<RaceData, 'resultSplits'>> & Pick<RaceData, 'resultSplits'>
  readonly results: (Result | null)[]
  readonly duration: number
  readonly hasControls: boolean
  readonly visits: number[]
  private distance: number[] = [0]
  private gaps: Set<number>

  get timed() { return this.data.timed }
  get hasAltitude() { return this.data.hasAltitude }

  constructor(data: RaceData, results: (Result | null)[] = [], visits?: number[]) {
    const times = data.times?.slice() ?? data.track.map((_, i) => i)
    const track = data.track.slice()
    if (track.length !== times.length || !validTimes(times) ||
        track.some(point => point.length !== 3 || !point.every(Number.isFinite))) {
      throw new Error('이동 경로의 좌표와 기록 시각을 확인하세요.')
    }
    this.gaps = new Set(data.breaks)
    for (const index of this.gaps) {
      if (!Number.isInteger(index) || index <= 0 || index >= track.length) {
        throw new Error('경로의 구간 시작 위치를 확인하세요.')
      }
    }
    const splits = data.splits?.length ? data.splits.slice() : [0, times.at(-1)!]
    this.duration = splits.at(-1)!
    if (!validTimes(splits) || this.duration > times.at(-1)!) {
      throw new Error('출발(0초)부터 도착까지의 누적 구간 기록이 GPS 기록 범위 안에 있어야 합니다.')
    }
    if (data.resultSplits && (data.resultSplits.length !== splits.length || !validTimes(data.resultSplits))) {
      throw new Error('재생 지점별로 출발부터 도착까지의 누적 기록을 확인하세요.')
    }
    if (visits && (visits.length !== splits.length || !validTimes(visits) || !visits.every(Number.isSafeInteger))) {
      throw new Error('출발(0번)부터 도착까지 기록에 대응하는 방문 순서를 확인하세요.')
    }
    this.visits = visits?.slice() ?? splits.map((_, i) => i)

    // A recorder may continue past the official finish, even between samples.
    const end = times.findIndex(t => t >= this.duration)
    if (times[end] > this.duration) {
      if (this.gaps.has(end)) throw new Error('도착 시각에 GPS 기록이 끊겨 있습니다.')
      const fraction = (this.duration - times[end - 1]) / (times[end] - times[end - 1])
      track[end] = interpolatePoint(track[end - 1], track[end], fraction)
      times[end] = this.duration
    }
    track.length = times.length = end + 1
    let ascent = 0
    for (let i = 1; i < track.length; i++) {
      if (this.gaps.has(i)) {
        this.distance.push(this.distance[i - 1])
        continue
      }
      const [x, z, alt] = track[i]
      const [lastX, lastZ, lastAlt] = track[i - 1]
      this.distance.push(this.distance[i - 1] + Math.hypot(x - lastX, z - lastZ))
      ascent += Math.max(0, alt - lastAlt)
    }
    const controls = data.controls?.slice() ?? []
    this.hasControls = controls.length > 0
    const total = data.distance ?? this.distance.at(-1)!
    ascent = data.ascent ?? ascent
    if (![total, ascent].every(value => Number.isFinite(value) && value >= 0)) {
      throw new Error('거리와 누적 상승고도는 0 이상의 미터 단위 값이어야 합니다.')
    }
    const breaks = [...this.gaps].filter(index => index <= end).sort((a, b) => a - b)
    this.data = {
      track, times, splits, controls, distance: total, ascent, breaks,
      timed: data.timed ?? true, hasAltitude: data.hasAltitude ?? true,
    }
    if (data.resultSplits) this.data.resultSplits = data.resultSplits.slice()
    if (!controls.length) {
      for (const split of splits) {
        const { x, z } = this.at(split)
        controls.push([x, z])
      }
    } else if (controls.length !== splits.length || controls.some(p => p.length !== 2 || !p.every(Number.isFinite))) {
      throw new Error('출발과 도착을 포함해 각 구간 기록에 대응하는 지점 좌표를 확인하세요.')
    }
    this.results = results
  }

  segment(time: number) {
    const { times } = this.data
    let low = 0, high = times.length - 1
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2)
      if (times[mid] <= time) low = mid
      else high = mid
    }
    return low
  }

  inGap(time: number) {
    const i = this.segment(time)
    const { times } = this.data
    return this.gaps.has(i + 1) && time > times[i] && time < times[i + 1]
  }

  // The current uninterrupted recording, or the preceding one during a pause.
  continuousRange(time: number) {
    const { breaks, times } = this.data
    let low = 0, high = breaks.length
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (times[breaks[mid]] <= time) low = mid + 1
      else high = mid
    }
    return {
      start: low ? times[breaks[low - 1]] : 0,
      end: low < breaks.length ? times[breaks[low] - 1] : this.duration,
    }
  }

  at(time: number) {
    const { track, times, distance } = this.data
    const t = clamp(time, 0, this.duration)
    const i = this.segment(t)
    const fraction = this.gaps.has(i + 1) && t < times[i + 1]
      ? 0 : (t - times[i]) / (times[i + 1] - times[i])
    const [x, z, alt] = interpolatePoint(track[i], track[i + 1], fraction)
    const length = this.distance.at(-1)!
    const traveled = mix(this.distance[i], this.distance[i + 1], fraction)
    return { x, z, alt, distance: length ? traveled / length * distance : 0 }
  }

  hasLeg(index: number) {
    return this.visits[index] === this.visits[index - 1] + 1
  }

  // A split after a missing punch is a valid seek target, but not a known leg.
  nextControl(time: number) {
    const index = this.data.splits.findIndex(split => split > time)
    if (index < 0) return -1
    return this.hasLeg(index) ? this.visits[index] : null
  }

  private legProgress(time: number, start: number, end: number) {
    const a = this.at(start)
    const b = this.at(end)
    // The two GPS punches anchor progress at 0 and 1. Backtracking can reduce it.
    const radius = Math.floor(Math.min(10, time - start, end - time))
    let sum = 0
    for (let i = -radius; i <= radius; i++) {
      const { x, z } = this.at(time + i)
      const from = Math.hypot(x - a.x, z - a.z)
      const to = Math.hypot(x - b.x, z - b.z)
      sum += from + to > 0 ? from / (from + to) : (time + i - start) / (end - start)
    }
    return sum / (radius * 2 + 1)
  }

  standingAt(time: number) {
    const second = clamp(time, 0, this.duration)
    if (second === 0) return null
    const destination = this.data.splits.findIndex(split => split >= second)
    const result = this.results[destination]
    if (!result) return null
    const start = this.data.splits[destination - 1]
    const end = this.data.splits[destination]
    const official = second === end
    if (!official && (!this.hasLeg(destination) || !result.split || !result.rivals?.some(([t]) => t !== null) ||
        this.inGap(start) || this.inGap(second) || this.inGap(end))) return null
    let rank = 1
    let ahead = Infinity
    let behind = Infinity
    // The track and camera use GPS time. Compare rivals on the race clock.
    const { resultSplits } = this.data
    let runnerTime = second
    if (resultSplits) {
      runnerTime = official ? resultSplits[destination] :
        mix(resultSplits[destination - 1], resultSplits[destination], (second - start) / (end - start))
    }
    function compare(elapsed: number) {
      const difference = elapsed - runnerTime
      if (difference < 0) {
        rank++
        ahead = Math.min(ahead, -difference)
      } else if (difference > 0) {
        behind = Math.min(behind, difference)
      }
    }
    if (official && result.pointRivals) {
      for (const elapsed of result.pointRivals) compare(elapsed)
    } else {
      const progress = official ? 1 : this.legProgress(second, start, end)
      for (const [previous, duration] of result.rivals ?? []) {
        if (previous !== null) compare(previous + duration * progress)
      }
    }
    return {
      rank: official ? result.overall : rank,
      ahead: Number.isFinite(ahead) ? Math.round(ahead) : null,
      behind: Number.isFinite(behind) ? Math.round(behind) : null,
      official,
    }
  }

  legVertices(destination: number) {
    if (!this.hasLeg(destination)) return []
    return legVertices(this.data.controls[destination - 1], this.data.controls[destination], this.terrain)
  }

  // Bound to the currently displayed mesh so all overlays use the same height.
  terrain!: (east: number, south: number) => number
}

export type CoursePoint = { position: Position, visit: number, time?: number }

// Only match timestamps to a mapped course when both include the same finish visit.
export function coursePoints(map: Pick<TerrainMap, 'transform' | 'coursePoints'>, race?: Race): CoursePoint[] {
  if (map.coursePoints?.length) {
    const times = new Map<number, number>()
    if (race?.timed && race.visits.at(-1) === map.coursePoints.length - 1) {
      race.visits.forEach((visit, i) => times.set(visit, race.data.splits[i]))
    }
    return map.coursePoints.map(({ u, v }, visit) => {
      const { x, z } = worldAt(map.transform, u, v)
      return { position: [x, z], visit, time: times.get(visit) }
    })
  }
  if (!race?.hasControls) return []
  return race.data.controls.map((position, i) => ({
    position, visit: race.visits[i], time: race.timed ? race.data.splits[i] : undefined,
  }))
}

// A straight leg in map coordinates follows the relief between its two controls.
export function legVertices([startX, startZ]: Position, [endX, endZ]: Position,
                            terrain: (x: number, z: number) => number) {
  const length = Math.hypot(endX - startX, endZ - startZ)
  // A supported scan has at most 100 km along either edge.
  if (!Number.isFinite(length) || length > 200_000) throw new Error('구간 지점의 좌표와 미터 단위를 확인하세요.')
  const steps = clamp(Math.ceil(length / 5), 1, 4096)
  const vertices: number[] = []
  for (let i = 0; i <= steps; i++) {
    const x = mix(startX, endX, i / steps)
    const z = mix(startZ, endZ, i / steps)
    vertices.push(x, terrain(x, z) + 2, z)
  }
  return vertices
}
