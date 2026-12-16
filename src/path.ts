import { mix, type Race } from './race.ts'
import { selectedHeights, type ReplayMap } from './map.ts'
import { replaySurface } from './scan/replay-surface.ts'

export function mapSurface(map: ReplayMap) {
  return replaySurface(map.model, selectedHeights(map.model, map.options.source), map.transform,
    map.grid, map.options.exaggeration, map.relative, map.originHeightM)
}

export type Surface = ReturnType<typeof mapSurface>

// Long GPS intervals must follow the relief, and never bridge unmapped cells.
// Keep times on the resulting segments so the partial stroke can follow the runner.
export function tracePath(race: Race, surface: Pick<Surface, 'inside' | 'terrain'>, stepM: number) {
  const { track, times, breaks } = race.data
  const { inside, terrain } = surface
  const visible = track.map(([x, z]) => inside(x, z))
  if (visible.filter(Boolean).length < track.length / 2) {
    throw new Error('경로가 지도 범위를 벗어났습니다. 지도와 GPS 기준점을 확인하세요.')
  }
  const starts: number[] = [], ends: number[] = [], vertices: number[] = []
  const skipped = new Set(breaks)
  let samples = 0
  for (let i = 1; i < track.length; i++) {
    if (skipped.has(i) || !visible[i - 1] || !visible[i]) continue
    const [ax, az] = track[i - 1], [bx, bz] = track[i]
    const count = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / stepM))
    samples += count
    if (samples > 1_000_000) throw new Error('경로가 너무 깁니다. GPS 기록 범위를 확인하세요.')
    let x = ax, z = az, t = times[i - 1], mapped = true
    for (let k = 1; k <= count; k++) {
      const nextX = mix(ax, bx, k / count), nextZ = mix(az, bz, k / count)
      const end = k === count ? times[i] : mix(times[i - 1], times[i], k / count)
      const nextMapped = inside(nextX, nextZ)
      if (mapped && nextMapped && inside((x + nextX) / 2, (z + nextZ) / 2)) {
        vertices.push(x, terrain(x, z) + 2, z, nextX, terrain(nextX, nextZ) + 2, nextZ)
        starts.push(t)
        ends.push(end)
      }
      x = nextX
      z = nextZ
      t = end
      mapped = nextMapped
    }
  }
  if (!ends.length) throw new Error('지도 안에 이어지는 GPS 기록이 없습니다. 경로와 기준점을 확인하세요.')
  return { starts, ends, vertices }
}

export function preparePath(race: Race, map: ReplayMap, surface: Surface) {
  const { widthM, heightM, cols, rows } = map.model
  return tracePath(race, surface, Math.min(widthM / (cols - 1), heightM / (rows - 1)))
}

export type Path = ReturnType<typeof tracePath>
