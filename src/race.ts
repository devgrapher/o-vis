type TrackPoint = [east: number, south: number, altitude: number]
type Position = [east: number, south: number]

interface Result {
  overall: number
  split: number
  tied?: boolean
  // Seconds at the previous control and duration of this split. A missed
  // control can still leave a ranked split without a valid cumulative time.
  rivals: [previous: number | null, duration: number][]
}

interface RaceData {
  track: TrackPoint[]
  splits: number[]
  controls: Position[]
  mapToWorld: number[]
  distance: number
  ascent: number
}

export function clock(seconds: number) {
  const pad = (value: number) => String(Math.floor(value)).padStart(2, '0')
  return [pad(seconds / 3600), pad((seconds / 60) % 60), pad(seconds % 60)].join(':')
}

export function shortClock(seconds: number) {
  const value = clock(Math.round(seconds))
  return value.slice(value.startsWith('00:') ? 3 : 1)
}

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
export const mix = (a: number, b: number, fraction: number) => a + (b - a) * fraction

async function read(path: string) {
  const response = await fetch('./data/' + path)
  if (!response.ok) throw new Error('지도 데이터를 열 수 없습니다. ' + path)
  return response
}

export async function loadRace() {
  const [data, grid, trees, standings] = await Promise.all([
    read('race.json').then(response => response.json() as Promise<RaceData>),
    read('height.bin').then(response => response.arrayBuffer()),
    read('trees.bin').then(response => response.arrayBuffer()),
    read('standings.json').then(response => response.json()),
  ])
  return new Race(data, new Uint16Array(grid), new Int16Array(trees), standings.controls)
}

export class Race {
  readonly duration: number
  private distance: number[] = [0]

  constructor(
    readonly data: RaceData,
    readonly heights: Uint16Array,
    readonly trees: Int16Array,
    readonly results: (Result | null)[],
  ) {
    this.duration = data.splits.at(-1)!
    // GPX is sampled once per second. Scale cumulative horizontal distance to the watch total.
    for (let i = 1; i <= this.duration; i++) {
      const [x, z] = data.track[i]
      const [lastX, lastZ] = data.track[i - 1]
      this.distance.push(this.distance[i - 1] + Math.hypot(x - lastX, z - lastZ))
    }
  }

  at(time: number) {
    const t = clamp(time, 0, this.duration)
    const i = Math.min(Math.floor(t), this.duration - 1)
    const [x, z, alt] = this.data.track[i]
    const [nextX, nextZ, nextAlt] = this.data.track[i + 1]
    return {
      x: mix(x, nextX, t - i),
      z: mix(z, nextZ, t - i),
      alt: mix(alt, nextAlt, t - i),
      distance: mix(this.distance[i], this.distance[i + 1], t - i) * this.data.distance / this.distance[this.duration],
    }
  }

  nextControl(time: number) {
    return this.data.splits.findIndex(split => split > time)
  }

  private legProgress(second: number, start: number, end: number) {
    const track = this.data.track
    const [ax, az] = track[start]
    const [bx, bz] = track[end]
    // The two GPS punches anchor progress at 0 and 1. Backtracking can reduce it.
    // Keep the smoothing window inside this leg, including on the short finish run.
    const radius = Math.min(10, second - start, end - second)
    let sum = 0
    for (let i = second - radius; i <= second + radius; i++) {
      const [x, z] = track[i]
      const from = Math.hypot(x - ax, z - az)
      const to = Math.hypot(x - bx, z - bz)
      sum += from + to > 0 ? from / (from + to) : (i - start) / (end - start)
    }
    return sum / (radius * 2 + 1)
  }

  standingAt(time: number) {
    const second = Math.floor(clamp(time, 0, this.duration))
    if (second === 0) return null
    const destination = this.data.splits.findIndex(split => split >= second)
    const result = this.results[destination]
    if (!result) return null
    const start = this.data.splits[destination - 1]
    const end = this.data.splits[destination]
    const progress = this.legProgress(second, start, end)
    let rank = 1
    let ahead = Infinity
    let behind = Infinity
    for (const [previous, duration] of result.rivals) {
      if (previous === null) continue
      // Compare elapsed race times at the same fraction of the same leg.
      const difference = previous + duration * progress - second
      if (difference < 0) {
        rank++
        ahead = Math.min(ahead, -difference)
      } else if (difference > 0) {
        behind = Math.min(behind, difference)
      }
    }
    const official = second === end
    return {
      rank: official ? result.overall : rank,
      ahead: Number.isFinite(ahead) ? Math.round(ahead) : null,
      behind: Number.isFinite(behind) ? Math.round(behind) : null,
      official,
    }
  }

  // A straight leg in map coordinates follows the relief between its two controls.
  legVertices(destination: number) {
    const [startX, startZ] = this.data.controls[destination - 1]
    const [endX, endZ] = this.data.controls[destination]
    const steps = Math.max(1, Math.ceil(Math.hypot(endX - startX, endZ - startZ) / 5))
    const vertices: number[] = []
    for (let i = 0; i <= steps; i++) {
      const x = mix(startX, endX, i / steps)
      const z = mix(startZ, endZ, i / steps)
      vertices.push(x, this.terrain(x, z) + 2, z)
    }
    return vertices
  }

  // The mesh is sampled in decimetres on a 10 m grid. Match its two triangles per cell.
  terrain(x: number, z: number) {
    const col = clamp(x / 10 + 240, 0, 479.9999)
    const row = clamp(z / 10 + 240, 0, 479.9999)
    const u = col % 1
    const v = row % 1
    const i = Math.floor(row) * 481 + Math.floor(col)
    const h = this.heights
    const centre = h[i + 1] * u + h[i + 481] * v
    const value = u + v <= 1
      ? centre + h[i] * (1 - u - v)
      : h[i + 1] * (1 - v) + h[i + 481] * (1 - u) + h[i + 482] * (u + v - 1)
    return this.elevation(value)
  }

  elevation(decimetres: number) {
    return (decimetres / 10 - 60) * 1.8
  }

  mapUV(x: number, z: number) {
    const [a, b, c, d, e, f] = this.data.mapToWorld
    const det = a * e - b * d
    const px = (e * (x - c) - b * (z - f)) / det
    const py = (a * (z - f) - d * (x - c)) / det
    return [px / 750, 1 - py / 1500]
  }
}
