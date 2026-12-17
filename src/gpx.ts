import { interpolatePoint, mix, Race, type Position, type Result, type TrackPoint } from './race.ts'

export interface GpxPoint {
  lat: number
  lon: number
  elevation?: number
  timeMs?: number
  segment: number
}

export interface GpxOptions {
  /** ISO 8601 instant with a timezone. Defaults to the first sample. */
  startTime?: string
  splits?: number[]
  /** Original visit numbers for the supplied splits, including start (0) and finish. */
  visits?: number[]
  controls?: Position[]
  standings?: (Result | null)[]
  /** Elevation in metres for samples lacking an elevation reading. */
  altitude?: (x: number, z: number) => number
  /** A longer recording pause starts a new path. Defaults to 120 seconds. */
  maxGapSeconds?: number
}

type Project = (lat: number, lon: number) => { x: number, z: number }

function checkPointCount(count: number) {
  if (count > 100_000) throw new Error('경로 지점이 10만 개 이하인 GPX를 선택하세요.')
}

function instant(text: string) {
  const time = Date.parse(text)
  if (!Number.isFinite(time) || !/T.*(Z|[+-]\d\d:\d\d)$/i.test(text)) {
    throw new Error('시간대가 포함된 GPX 기록 시각과 출발 시각을 확인하세요.')
  }
  return time
}

export function parseGpx(xml: string): GpxPoint[] {
  if (xml.length > 32 * 1024 ** 2) throw new Error('32 MB 이내의 GPX를 선택하세요.')
  if (/<!DOCTYPE/i.test(xml)) throw new Error('GPX 파일 형식을 확인하세요.')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.documentElement.localName !== 'gpx' || doc.querySelector('parsererror')) {
    throw new Error('GPX 파일 형식을 확인하세요.')
  }
  const points: GpxPoint[] = []
  const tracks = doc.getElementsByTagNameNS('*', 'trkseg')
  const segments = tracks.length ? tracks : doc.getElementsByTagNameNS('*', 'rte')
  const pointName = tracks.length ? 'trkpt' : 'rtept'
  let segment = 0
  for (const group of segments) {
    for (const point of group.children) {
      if (point.localName !== pointName) continue
      checkPointCount(points.length + 1)
      const lat = Number(point.getAttribute('lat')?.trim() || NaN)
      const lon = Number(point.getAttribute('lon')?.trim() || NaN)
      const children = Array.from(point.children)
      const field = (name: string) => children.find(child => child.localName === name)?.textContent?.trim()
      const time = field('time'), elevation = field('ele')
      points.push({
        lat, lon, segment,
        timeMs: time === undefined ? undefined : instant(time),
        elevation: elevation === undefined ? undefined : Number(elevation || NaN),
      })
    }
    segment++
  }
  validate(points)
  return points
}

function validate(points: GpxPoint[]) {
  if (points.length < 2) throw new Error('GPX에 경로 지점이 두 개 이상 있어야 합니다.')
  checkPointCount(points.length)
  const timed = points[0].timeMs !== undefined
  for (const [i, point] of points.entries()) {
    const { lat, lon, timeMs, elevation } = point
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180 ||
        (elevation !== undefined && !Number.isFinite(elevation))) {
      throw new Error('GPX의 위도, 경도와 고도 값을 확인하세요.')
    }
    if (timed !== (timeMs !== undefined) || timed && !Number.isFinite(timeMs)) {
      throw new Error('GPX 기록 시각이 일부 누락되었거나 잘못되었습니다.')
    }
    if (i && timed && timeMs! <= points[i - 1].timeMs!) throw new Error('GPX 기록 시각이 중복되거나 순서가 잘못되었습니다.')
  }
}

// Fill isolated missing readings within the same path, without inventing a
// climb from sea level at the start or joining separate recording segments.
function fillAltitudes(track: TrackPoint[], times: number[], breaks: number[]) {
  let start = 0
  let hasAltitude = true
  for (const end of [...breaks, track.length]) {
    let previous = -1
    for (let i = start; i < end; i++) {
      if (Number.isNaN(track[i][2])) continue
      for (let j = previous === -1 ? start : previous + 1; j < i; j++) {
        track[j][2] = previous === -1 ? track[i][2] :
          mix(track[previous][2], track[i][2], (times[j] - times[previous]) / (times[i] - times[previous]))
      }
      previous = i
    }
    if (previous === -1) hasAltitude = false
    for (let j = previous === -1 ? start : previous + 1; j < end; j++) {
      track[j][2] = previous === -1 ? 0 : track[previous][2]
    }
    start = end
  }
  return hasAltitude
}

function projectPoints(points: GpxPoint[], project: Project, options: GpxOptions) {
  const timed = points[0].timeMs !== undefined
  const start = timed && options.startTime !== undefined ? instant(options.startTime) : points[0].timeMs
  const gap = options.maxGapSeconds ?? 120
  if (!(gap > 0)) throw new Error('GPS 기록 간격은 0초보다 커야 합니다.')
  const track: TrackPoint[] = [], times: number[] = [], breaks: number[] = []
  for (const [i, point] of points.entries()) {
    const { lat, lon, timeMs, elevation } = point
    const time = timed ? (timeMs! - start!) / 1000 : i
    if (i && (points[i - 1].segment !== point.segment || timed && time - times[i - 1] > gap)) {
      breaks.push(i)
    }
    const { x, z } = project(lat, lon)
    const alt = elevation ?? options.altitude?.(x, z)
    track.push([x, z, alt ?? NaN])
    times.push(time)
  }

  if (times[0] > 0 || times.at(-1)! <= 0) {
    throw new Error('출발 시각이 GPX 기록 범위 안에 있어야 합니다.')
  }
  const hasAltitude = fillAltitudes(track, times, breaks)
  const first = times.findIndex(t => t >= 0)
  let offset = first
  if (times[first] > 0) {
    if (breaks.includes(first)) throw new Error('출발 시각에 GPS 기록이 끊겨 있습니다.')
    offset--
    const fraction = -times[offset] / (times[first] - times[offset])
    track[offset] = interpolatePoint(track[offset], track[first], fraction)
    times[offset] = 0
  }
  return new Race({
    track: track.slice(offset), times: times.slice(offset), timed, hasAltitude,
    breaks: breaks.filter(i => i > offset).map(i => i - offset),
    splits: timed ? options.splits : undefined, controls: timed ? options.controls : undefined,
  }, timed ? options.standings : undefined, timed ? options.visits : undefined)
}

export function raceFromPoints(points: GpxPoint[], project: Project, options: GpxOptions = {}) {
  validate(points)
  return projectPoints(points, project, options)
}

export function raceFromGpx(xml: string, project: Project, options: GpxOptions = {}) {
  return projectPoints(parseGpx(xml), project, options)
}
