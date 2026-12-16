import { maxStrokeFor, traceContours } from './contours.ts'
import { contourSamples, guidedContours, levelContours } from './contour-height.ts'
import type { Settings } from './model.ts'

// Before thinning, look for tan road fills and antialiasing along black
// edges. Keep the context immutable while removing candidates from the mask.
function removePavementAndEdges(mask: Uint8Array, pixels: Uint8ClampedArray, width: number, height: number) {
  const dark = 1, tan = 2, yellow = 3, ink = 4, outside = 5
  const tones = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) {
    if (pixels[4 * i + 3] < 128) {
      tones[i] = outside
      continue
    }
    const r = pixels[4 * i], g = pixels[4 * i + 1], b = pixels[4 * i + 2]
    const high = Math.max(r, g, b)
    if (high < 100 && high - Math.min(r, g, b) < 46) tones[i] = dark
    else if (r > 210 && g >= 150 && g - b > 65 && r - g < g - b) tones[i] = yellow
    else if (r >= 160 && g >= 125 && b >= 85 && r - g > 18 && g - b > 10 && r - b < .55 * r) tones[i] = tan
    else if (mask[i]) tones[i] = ink
  }

  // Check opposite sides along each of the eight compass directions.
  // A solid building edge has a run of five dark pixels backed by three.
  const steps = [1, width + 1, width, width - 1, -1, -width - 1, -width, 1 - width]
  function darkRun(p: number, stride: number) {
    return tones[p - stride] === dark && tones[p] === dark && tones[p + stride] === dark
  }
  function onEdge(i: number, paving: number) {
    for (let k = 0; k < steps.length; k++) {
      const d = steps[k], back = i - d
      if (tones[back] !== dark && tones[back - d] !== dark) continue
      const along = steps[(k + 2) % 8]
      if (darkRun(back, along) && darkRun(back - d, along) &&
          tones[back - 2 * along] === dark && tones[back + 2 * along] === dark) return true

      const a = tones[i + d], b = tones[i + 2 * d]
      if (a === yellow || b === yellow) return true
      // A shoulder facing pavement, or a narrow road bordered on both sides.
      if (paving >= 14 && (a === tan || b === tan)) return true
      if (paving >= 3 && (a === dark || b === dark || tones[i + 3 * d] === dark)) return true
    }
    return false
  }

  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    const r = pixels[4 * i], g = pixels[4 * i + 1], b = pixels[4 * i + 2]
    // Preserve saturated orange-brown strokes across a road or building.
    if (r - g > .3 * r && r - b > .6 * r && r - g > .8 * (g - b)) continue
    const x = i % width, y = Math.floor(i / width)
    let visible = 0, paving = 0, background = 0
    const left = Math.max(0, x - 3), right = Math.min(width - 1, x + 3)
    for (let z = Math.max(0, y - 3); z <= Math.min(height - 1, y + 3); z++) {
      for (let p = z * width + left; p <= z * width + right; p++) {
        if (tones[p] === outside) continue
        visible++
        if (tones[p] === tan) paving++
        if (!tones[p]) background++
      }
    }
    // Compare only visible pixels in the 7×7 window, including at a crop.
    // A fill is mostly tan and has less than two rows' worth of background.
    // A faded line normally still has paper on both sides.
    const filled = paving >= 12 && 2 * paving > visible && 7 * background < 2 * visible
    const inside = x >= 3 && x < width - 3 && y >= 3 && y < height - 3
    if (filled || (inside && onEdge(i, paving))) mask[i] = 0
  }
}

// Keep orange-brown ink diluted by green. Upper bounds exclude golden clearings and pale paper.
function isBrown(r: number, g: number, b: number, sensitivity: number) {
  return r > 60 && r < 219 + sensitivity * 28 && g < 166 + sensitivity * 52 &&
    r - g > 25 - sensitivity * 22 && g - b > 17 - sensitivity * 14 && r - b > 69 - sensitivity * 50
}

function contourMask(pixels: Uint8ClampedArray, width: number, height: number, sensitivity: number) {
  const mask = new Uint8Array(width * height)
  const size = Math.max(width, height)
  const minSpan = Math.max(5, Math.round(size * .004))
  const maxStroke = maxStrokeFor(width, height)
  for (let i = 0; i < mask.length; i++) {
    const r = pixels[4 * i], g = pixels[4 * i + 1], b = pixels[4 * i + 2]
    if (pixels[4 * i + 3] >= 128 && isBrown(r, g, b, sensitivity)) mask[i] = 1
  }

  removePavementAndEdges(mask, pixels, width, height)

  // Discard small marks and filled swatches by connected component.
  const queue = new Int32Array(mask.length)
  let count = 0
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue
    queue[0] = start
    mask[start] = 255
    let left = width, right = 0, top = height, bottom = 0, length = 1
    for (let head = 0; head < length; head++) {
      const i = queue[head], x = i % width, y = (i - x) / width
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (let z = Math.max(0, y - 1); z <= Math.min(height - 1, y + 1); z++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const k = z * width + u
          if (mask[k] === 1) {
            queue[length++] = k
            mask[k] = 255
          }
        }
      }
    }
    const w = right - left + 1, h = bottom - top + 1
    const span = Math.max(w, h), thickness = Math.min(w, h)
    const solid = length > w * h * .72 && (thickness > maxStroke * 2 || (thickness > maxStroke && span < thickness * 8))
    if (span < minSpan || solid) {
      for (let i = 0; i < length; i++) mask[queue[i]] = 0
    } else count += length
  }
  return { contours: mask, coverage: count / mask.length, maxStroke, sensitivity }
}

function detectContours(pixels: Uint8ClampedArray, width: number, height: number, setting: Settings['sensitivity']) {
  if (setting !== 'auto') return contourMask(pixels, width, height, setting)

  // Only surviving strokes vote. A faded scan needs a wider colour range,
  // but chasing the palest edges also picks up road fills and paper noise.
  const probe = contourMask(pixels, width, height, 1)
  const bins = new Uint32Array(11)
  let total = 0
  for (let i = 0; i < probe.contours.length; i++) {
    if (!probe.contours[i]) continue
    const r = pixels[4 * i], g = pixels[4 * i + 1], b = pixels[4 * i + 2]
    let bin = 0
    while (bin < 10 && !isBrown(r, g, b, bin / 10)) bin++
    bins[bin]++
    total++
  }
  // Use the lowest decile retaining 80% of the candidate colours. Recheck
  // connectivity after narrowing the range, including on a blank probe.
  if (!total) return contourMask(pixels, width, height, .5)
  let retained = 0
  for (let bin = 0; bin < 10; bin++) {
    retained += bins[bin]
    if (retained >= .8 * total) return contourMask(pixels, width, height, bin / 10)
  }
  return probe
}

// One crossing per run of ink, regardless of the width of an index contour.
// Count on both axes before downsampling so tightly spaced lines still count.
function crossings(mask: Uint8Array, width: number, height: number, cols: number, rows: number,
                   maxStroke: number, vertical: boolean) {
  const field = new Float32Array(cols * rows)
  const rasterLines = vertical ? width : height
  const span = vertical ? height : width
  const samples = vertical ? cols : rows
  const lines = Math.max(samples, rasterLines)
  const steps = vertical ? rows : cols
  const stride = vertical ? width : 1
  for (let line = 0; line < lines; line++) {
    const source = Math.floor(line * rasterLines / lines)
    const offset = vertical ? source : source * width
    const k = Math.floor(line * samples / lines)
    const samplesInBin = Math.ceil((k + 1) * lines / samples) - Math.ceil(k * lines / samples)
    for (let i = 0; i < span; i++) {
      if (!mask[offset + stride * i]) continue
      const start = i
      while (i < span && mask[offset + stride * i]) i++
      if (i - start > maxStroke * 2) continue
      const centre = Math.floor((start + i) * steps / (2 * span))
      field[vertical ? centre * cols + k : k * cols + centre] += 1 / samplesInBin
    }
  }
  return field
}

// A separable moving average in each axis fills small gaps under course ink.
function blur(values: Float32Array, cols: number, rows: number, radius: number) {
  const temp = new Float32Array(values.length)
  function pass(input: Float32Array, output: Float32Array, length: number, stride: number, offset: number) {
    let sum = 0
    for (let i = -radius; i < length; i++) {
      if (i + radius < length) sum += input[offset + (i + radius) * stride]
      if (i < 0) continue
      if (i > radius) sum -= input[offset + (i - radius - 1) * stride]
      output[offset + i * stride] = sum / (1 + Math.min(radius, i) + Math.min(radius, length - 1 - i))
    }
  }
  for (let y = 0; y < rows; y++) pass(values, temp, cols, 1, y * cols)
  for (let x = 0; x < cols; x++) pass(temp, values, rows, cols, x)
}

// Bridge narrow interruptions along a stroke (purple overprint, trail, etc.).
// Do this on the crossing field only, so the review mask shows detected ink.
function bridge(field: Float32Array, cols: number, rows: number, vertical: boolean) {
  const raw = field.slice()
  const stride = vertical ? 1 : cols, length = vertical ? cols : rows
  const gap = 3
  for (let i = 0; i < raw.length; i++) {
    const n = vertical ? i % cols : Math.floor(i / cols)
    let lo = 0, hi = 0
    for (let k = 1; k <= gap; k++) {
      if (n >= k) lo = Math.max(lo, raw[i - k * stride])
      if (n + k < length) hi = Math.max(hi, raw[i + k * stride])
    }
    if (n < gap) lo = hi
    if (n >= length - gap) hi = lo
    field[i] = Math.max(raw[i], Math.min(lo, hi))
  }
}

// Prefer a patch of water as the low point. Otherwise start in a corner
// opposite the predominant diagonal so a parallel slope has one ascent.
function lowPoint(pixels: Uint8ClampedArray, contours: Uint8Array, width: number, height: number,
                  cols: number, rows: number) {
  const blue = new Uint8Array(contours.length)
  const water = new Uint32Array(cols * rows)
  let diagonal = 0
  for (let i = 0; i < contours.length; i++) {
    const x = i % width, p = i * 4
    if (contours[i] && x && x < width - 1 && i < contours.length - width) {
      diagonal += contours[i + width - 1] - contours[i + width + 1]
    }
    if (pixels[p + 3] < 128 || pixels[p + 2] < pixels[p] + 60 ||
        pixels[p + 1] < pixels[p] + 12 || pixels[p + 2] < pixels[p + 1] + 16) continue
    blue[i] = 1
    const z = Math.floor(i / width)
    water[Math.floor(z * rows / height) * cols + Math.floor(x * cols / width)]++
  }
  let source = diagonal > 0 ? 0 : (rows - 1) * cols
  const minimum = Math.max(2, .4 * width * height / water.length)
  for (let i = 0; i < water.length; i++) {
    if (water[i] >= minimum && water[i] > water[source]) source = i
  }
  return { source, blue }
}

// Solve |grad h| = interval * crossings per cell by fast sweeping. Closed
// contours rise inwards. Without a DEM this is only one possible surface.
function relativeHeight(slope: Float32Array, cols: number, rows: number, source: number) {
  const heights = new Float32Array(slope.length).fill(Infinity)
  heights[source] = 0
  for (let sweep = 0; sweep < 12; sweep++) {
    const dx = sweep & 1 ? -1 : 1, dz = sweep & 2 ? -1 : 1
    for (let z = dz > 0 ? 0 : rows - 1; z >= 0 && z < rows; z += dz) {
      for (let x = dx > 0 ? 0 : cols - 1; x >= 0 && x < cols; x += dx) {
        const i = z * cols + x
        const a = Math.min(x ? heights[i - 1] : Infinity, x < cols - 1 ? heights[i + 1] : Infinity)
        const b = Math.min(z ? heights[i - cols] : Infinity, z < rows - 1 ? heights[i + cols] : Infinity)
        const diff = Math.abs(a - b), s = slope[i]
        const cost = diff < s ? (a + b + Math.sqrt(2 * s * s - diff * diff)) / 2 : Math.min(a, b) + s
        heights[i] = Math.min(heights[i], cost)
      }
    }
  }
  blur(heights, cols, rows, 2)
  let min = Infinity
  for (const h of heights) min = Math.min(min, h)
  for (let i = 0; i < heights.length; i++) heights[i] -= min
  return heights
}

export function recoverElevation(pixels: Uint8ClampedArray, width: number, height: number,
                                 cols: number, rows: number, interval: number, setting: Settings['sensitivity'],
                                 dem?: Float32Array) {
  const { contours, coverage, maxStroke, sensitivity } = detectContours(pixels, width, height, setting)
  // Without a cross-contour direction keep the scan's relief. Only the
  // visible area sets the datum, so cropped margins cannot shift the map.
  function withDatum(scan: Float32Array) {
    if (!dem) return scan
    let offset = 0, count = 0
    for (let i = 0; i < scan.length; i++) {
      const x = Math.round(i % cols * (width - 1) / (cols - 1))
      const y = Math.round(Math.floor(i / cols) * (height - 1) / (rows - 1))
      if (pixels[4 * (y * width + x) + 3] < 128) continue
      offset += dem[i] - scan[i]
      count++
    }
    return count ? scan.map(h => h + offset / count) : scan
  }
  if (!coverage) {
    const scanHeights = new Float32Array(cols * rows)
    return { contours, coverage, sensitivity, heights: withDatum(scanHeights), scanHeights }
  }
  // Smooth the contour density before integrating from a low point.
  const radius = Math.max(1, Math.round(Math.max(cols, rows) * .006))
  function smooth(vertical: boolean) {
    const field = crossings(contours, width, height, cols, rows, maxStroke, vertical)
    blur(field, cols, rows, radius)
    bridge(field, cols, rows, vertical)
    blur(field, cols, rows, radius)
    return field
  }
  const sx = smooth(false), sz = smooth(true)
  const slope = sx.map((dx, i) => interval * Math.hypot(dx, sz[i]))
  const { source, blue } = lowPoint(pixels, contours, width, height, cols, rows)
  const lines = traceContours(contours, width, height, maxStroke)
  const samples = contourSamples(lines, blue, width, height, cols, rows)
  const scanHeights = levelContours(relativeHeight(slope, cols, rows, source), cols, interval, samples)
  const guided = dem && guidedContours(dem, scanHeights, cols, rows, interval, samples)
  return { contours, coverage, sensitivity, scanHeights, heights: guided ?? withDatum(scanHeights) }
}
