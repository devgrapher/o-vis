type TrackPoint = [east: number, south: number, altitude: number]
type Position = [east: number, south: number]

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

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
export const mix = (a: number, b: number, fraction: number) => a + (b - a) * fraction

async function read(path: string) {
  const response = await fetch('./data/' + path)
  if (!response.ok) throw new Error('지도 데이터를 열 수 없습니다. ' + path)
  return response
}

export async function loadRace() {
  const [data, grid, trees] = await Promise.all([
    read('race.json').then(response => response.json() as Promise<RaceData>),
    read('height.bin').then(response => response.arrayBuffer()),
    read('trees.bin').then(response => response.arrayBuffer()),
  ])
  return new Race(data, new Uint16Array(grid), new Int16Array(trees))
}

export class Race {
  readonly duration: number
  private distance: number[] = [0]

  constructor(readonly data: RaceData, readonly heights: Uint16Array, readonly trees: Int16Array) {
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
