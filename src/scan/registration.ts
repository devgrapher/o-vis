export type Match = { u: number, v: number, control: number }
// Top-left scan fractions (u, v) to race metres (east, south).
export type Transform = [number, number, number, number, number, number]

export function sampleTransform(mapToWorld: number[]): Transform {
  const [a, b, c, d, e, f] = mapToWorld
  return [a * 750, b * 1500, c, d * 750, e * 1500, f]
}

export function worldAt([a, b, c, d, e, f]: Transform, u: number, v: number) {
  return { x: a * u + b * v + c, z: d * u + e * v + f }
}

export function pageAt([a, b, c, d, e, f]: Transform, x: number, z: number) {
  const det = a * e - b * d
  if (!Number.isFinite(det) || det === 0) throw new Error('지도 좌표 변환을 확인하세요.')
  return { u: (e * (x - c) - b * (z - f)) / det, v: (a * (z - f) - d * (x - c)) / det }
}

export function registerScan(matches: Match[], controls: [number, number][], aspect: number) {
  if (!Number.isFinite(aspect) || aspect <= 0) throw new Error('지도의 가로세로 비율을 확인하세요.')
  if (matches.length < 2) throw new Error('지도에서 서로 다른 기준점을 두 곳 이상 선택하세요.')
  const seen = new Set<number>()
  let span = 0
  const points = matches.map(({ u, v, control }, i) => {
    if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || u > 1 || v < 0 || v > 1) {
      throw new Error('지도 안에 있는 지점을 선택하세요.')
    }
    const position = controls[control]
    if (!Number.isInteger(control) || !position || !Number.isFinite(position[0]) || !Number.isFinite(position[1])) {
      throw new Error('코스에 있는 지점 번호를 선택하세요.')
    }
    if (seen.has(control)) throw new Error('같은 번호를 두 번 사용할 수 없습니다.')
    seen.add(control)
    for (let j = 0; j < i; j++) {
      const distance = Math.hypot((u - matches[j].u) * aspect, v - matches[j].v)
      if (distance < .001 * Math.max(1, aspect)) throw new Error('기준점이 겹칩니다. 각 지점의 위치를 확인하세요.')
      span = Math.max(span, distance)
    }
    return { u, v, x: position[0], z: position[1] }
  })
  if (span < .02 * Math.max(1, aspect)) throw new Error('지도에서 더 멀리 떨어진 기준점을 선택하세요.')

  // Centre both point sets. Scaling u by the page aspect makes both scan
  // axes the same physical unit so the fit can rotate without mirroring.
  const mean = (key: keyof typeof points[number]) => points.reduce((sum, p) => sum + p[key], 0) / points.length
  const u0 = mean('u'), v0 = mean('v'), x0 = mean('x'), z0 = mean('z')
  let dot = 0, cross = 0, spread = 0
  for (const { u, v, x, z } of points) {
    const du = (u - u0) * aspect, dv = v - v0
    dot += du * (x - x0) + dv * (z - z0)
    cross += du * (z - z0) - dv * (x - x0)
    spread += du * du + dv * dv
  }
  const a = dot / spread, b = cross / spread
  const transform: Transform = [
    a * aspect, -b, x0 - a * aspect * u0 + b * v0,
    b * aspect, a, z0 - b * aspect * u0 - a * v0,
  ]
  const heightM = Math.hypot(a, b), widthM = heightM * aspect
  if (!(Math.min(widthM, heightM) >= 10 && Math.max(widthM, heightM) <= 10_000)) {
    throw new Error('계산한 지도 크기가 도솔산 코스와 맞지 않습니다. 기준점 번호와 위치를 확인하세요.')
  }
  const squared = points.reduce((sum, p) => {
    const { x, z } = worldAt(transform, p.u, p.v)
    return sum + (p.x - x) ** 2 + (p.z - z) ** 2
  }, 0)
  const errorM = Math.sqrt(squared / points.length)
  if (errorM > Math.min(40, Math.max(10, .02 * Math.hypot(widthM, heightM)))) {
    throw new Error('기준점 정렬 오차가 ' + Math.round(errorM) + ' m입니다. 지점 번호와 원의 중심을 확인하세요.')
  }
  return { transform, errorM, widthM, heightM }
}
