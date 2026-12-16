import { contourSamples, uphillSides } from './contour-height.ts'
import { maxStrokeFor, traceContours } from './contours.ts'
import { heightAt, type Model } from './model.ts'

export type ReviewedContour = {
  pixels: number[]
  min: number
  max: number
  minPixel: number
  maxPixel: number
  mean: number
  spread: number
  neighbours: number[]
  status: 'good' | 'warn' | 'bad' | 'uncertain'
}

export type ContourReview = { lines: ReviewedContour[], datum: number }

// Paint edits can cut out part of a trace, including an inferred bridge.
function visibleContours({ contours, ground: { width, height, data } }: Model) {
  const stroke = maxStrokeFor(width, height)
  const traces: number[][] = []
  for (const line of traceContours(contours, width, height, stroke)) {
    let start = 0
    for (let k = 0; k <= line.length; k++) {
      if (k < line.length && data[4 * line[k] + 3] > 120) continue
      if (k - start >= stroke) traces.push(k - start === line.length ? line : line.slice(start, k))
      start = k + 1
    }
  }
  return traces
}

// Prefer repeated parallel contacts on each side, even where the contour
// doubles back. Two lines at the same height can still be neighbours.
function adjacent({ graph, wide }: ReturnType<typeof contourSamples>['pairs'], i: number) {
  const best = [-1, -1], scores = [0, 0]
  const contacts = new Map([...wide[i], ...graph[i]])
  for (const { line, side, opposite, weight } of contacts.values()) {
    const strength = Math.min(Math.abs(side), Math.abs(opposite))
    const k = Number(side > 0)
    if (strength < .5 * weight || strength <= scores[k]) continue
    scores[k] = strength
    best[k] = line
  }
  return best.filter(index => index >= 0)
}

// Estimate the offset in [0, interval) metres. The phase wraps at each
// interval, so heights just above and below a multiple should agree.
function contourDatum(lines: ReviewedContour[], interval: number) {
  let x = 0, y = 0, count = 0
  const angle = 2 * Math.PI / interval
  for (const { pixels, mean } of lines) {
    const phase = (mean % interval) * angle
    x += pixels.length * Math.cos(phase)
    y += pixels.length * Math.sin(phase)
    count += pixels.length
  }
  if (Math.hypot(x, y) <= count * 1e-12) return 0
  return (Math.atan2(y, x) / angle + interval) % interval
}

export function reviewContours(model: Model, heights: Float32Array, interval: number): ContourReview {
  const { contours, ground: { width, height }, cols, rows } = model
  const traces = visibleContours(model)
  if (!traces.length) return { lines: [], datum: 0 }
  const samples = contourSamples(traces, new Uint8Array(contours.length), width, height, cols, rows)
  const reference = heights === model.scanHeights ? heights : model.reference ?? heights
  const sides = uphillSides(reference, cols, rows, samples)
  const lines = traces.map((pixels, i): ReviewedContour => {
    let min = Infinity, max = -Infinity, total = 0
    let minPixel = pixels[0], maxPixel = pixels[0]
    for (const p of pixels) {
      const u = (p % width + .5) / width, v = (Math.floor(p / width) + .5) / height
      const h = heightAt(heights, cols, rows, u, v)
      if (h < min) { min = h; minPixel = p }
      if (h > max) { max = h; maxPixel = p }
      total += h
    }
    const spread = max - min
    const status = !sides[i] ? 'uncertain' : spread <= .5 ? 'good' : spread <= 1 ? 'warn' : 'bad'
    return {
      pixels, min, max, minPixel, maxPixel, mean: total / pixels.length, spread,
      neighbours: adjacent(samples.pairs, i), status,
    }
  })
  return { lines, datum: contourDatum(lines, interval) }
}
