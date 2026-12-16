import type { Point } from './model.ts'

type Ring = Point & { radius: number, score: number }

// Vote for circle centres using only the sparse course ink. Unlike a flood
// fill, a partial circumference still counts when the overprint has gaps.
export function courseCircles(course: Uint8Array, width: number, height: number): Point[] {
  const ink: number[] = []
  for (let i = 0; i < course.length; i++) {
    if (course[i]) ink.push(i)
    if (ink.length > 80_000) return []
  }
  if (!ink.length) return []
  const directions = Array.from({ length: 48 }, (_, i) => {
    const angle = 2 * Math.PI * i / 48
    return [Math.cos(angle), Math.sin(angle)]
  })
  const offsets = (r: number) => directions.map(([x, y]) => Math.round(r * x) + width * Math.round(r * y))
  const votes = new Uint8Array(course.length)
  const candidates: Ring[] = []
  const maxRadius = Math.min(Math.max(width, height) / 22, Math.min(width, height) / 4)
  for (let radius = 5; radius <= maxRadius; radius++) {
    const circle = offsets(radius), inner = offsets(.68 * radius), outer = offsets(1.32 * radius)
    const peaks: number[] = []
    votes.fill(0)
    for (const delta of circle) {
      for (const i of ink) {
        const j = i + delta
        if (j >= 0 && j < votes.length && ++votes[j] === 19) peaks.push(j)
      }
    }
    // Reject solid blobs, text and nearby strokes of a thicker line.
    for (const j of peaks) {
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
  for (const p of candidates.sort((a, b) => b.score - a.score)) {
    if (rings.some(q => Math.hypot((p.u - q.u) * width, (p.v - q.v) * height) < Math.max(p.radius, q.radius))) continue
    rings.push(p)
    if (rings.length === 64) break
  }
  // Controls on a course share a radius. This also filters the smaller
  // loops of printed numbers and the two different rings at the finish.
  const group = (r: Ring) => rings.filter(p => Math.abs(r.radius - p.radius) <= Math.max(1, r.radius * .12))
  return rings.map(group).sort((a, b) => b.length - a.length)[0]?.map(({ u, v }) => ({ u, v })) ?? []
}
