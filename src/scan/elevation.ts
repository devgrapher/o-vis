import { traceContours } from './contours.ts'
import { contourSamples, levelContours } from './contour-height.ts'

// Pixel and grid indices both start at the top left. Heights and contour
// intervals are metres. Vertical exaggeration belongs to the renderer.
function contourMask(pixels: Uint8ClampedArray, width: number, height: number, sensitivity: number) {
  const mask = new Uint8Array(width * height)
  const size = Math.max(width, height)
  const minSpan = Math.max(5, Math.round(size * .004))
  const maxStroke = Math.max(4, Math.ceil(size * .004))
  for (let i = 0; i < mask.length; i++) {
    const r = pixels[4 * i], g = pixels[4 * i + 1], b = pixels[4 * i + 2]
    // Keep the orange-brown ink, including diluted edges on printed green.
    // The upper bounds exclude golden clearings and pale paper.
    if (pixels[4 * i + 3] >= 128 && r > 60 && r < 219 + sensitivity * 28 &&
        g < 166 + sensitivity * 52 && r - g > 25 - sensitivity * 22 &&
        g - b > 17 - sensitivity * 14 && r - b > 69 - sensitivity * 50) mask[i] = 1
  }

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
  return { contours: mask, coverage: count / mask.length, maxStroke }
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

// Fit a local correction to the DEM. Each edge with contour evidence asks
// for the difference between the printed rise and the actual DEM rise.
// A level edge has no direction. Never infer one from the scan's low point.
function guidedHeight(dem: Float32Array, gx: Float32Array, gz: Float32Array,
                      cols: number, rows: number, interval: number) {
  const rhs = new Float32Array(dem.length)
  function edge(i: number, j: number, field: Float32Array) {
    const rise = dem[j] - dem[i]
    const count = (field[i] + field[j]) / 2
    if (!count || !rise) return
    // Fade out sparse ink and slopes that disagree by more than a factor of two.
    const printed = Math.sign(rise) * interval * count
    const ratio = rise / printed
    const weight = Math.min(1, count * 4, 2 * ratio, 2 / ratio)
    const residual = weight * (printed - rise)
    rhs[i] -= residual
    rhs[j] += residual
  }
  const anchor = new Float32Array(dem.length)
  for (let i = 0; i < dem.length; i++) {
    if (i % cols < cols - 1) edge(i, i + 1, gx)
    if (i < dem.length - cols) edge(i, i + cols, gz)
    // A screened Poisson solve damps offsets over two cells on blank paper.
    // Allow a longer slope on dense contours (one crossing per two cells).
    const density = gx[i] ** 2 + gz[i] ** 2
    const radius = 2 + 24 * Math.min(1, 4 * density)
    anchor[i] = 1 / (radius * radius)
  }

  // Projected successive over-relaxation. Even badly registered ink can
  // displace a sample by at most two contour intervals before manual edits.
  const correction = new Float32Array(dem.length)
  const limit = 2 * interval
  for (let pass = 0; pass < 64; pass++) {
    for (let i = 0; i < dem.length; i++) {
      const x = i % cols
      let sum = rhs[i], weight = anchor[i]
      if (x) { sum += correction[i - 1]; weight++ }
      if (x < cols - 1) { sum += correction[i + 1]; weight++ }
      if (i >= cols) { sum += correction[i - cols]; weight++ }
      if (i < dem.length - cols) { sum += correction[i + cols]; weight++ }
      const next = correction[i] + 1.8 * (sum / weight - correction[i])
      correction[i] = Math.max(-limit, Math.min(limit, next))
    }
  }
  return dem.map((height, i) => height + correction[i])
}

export function recoverElevation(pixels: Uint8ClampedArray, width: number, height: number,
                                 cols: number, rows: number, interval: number, sensitivity: number,
                                 dem?: Float32Array) {
  const { contours, coverage, maxStroke } = contourMask(pixels, width, height, sensitivity)
  if (!coverage) {
    const flat = new Float32Array(cols * rows)
    return { contours, coverage, heights: dem?.slice() ?? flat, scanHeights: flat }
  }
  const gx = crossings(contours, width, height, cols, rows, maxStroke, false)
  const gz = crossings(contours, width, height, cols, rows, maxStroke, true)
  function smooth(raw: Float32Array, vertical: boolean, radius: number) {
    const field = raw.slice()
    blur(field, cols, rows, radius)
    bridge(field, cols, rows, vertical)
    blur(field, cols, rows, radius)
    return field
  }
  // The scan-only comparison needs wider smoothing because it integrates
  // all the way from a low point. Preserve short slopes for DEM refinement.
  const radius = Math.max(1, Math.round(Math.max(cols, rows) * .006))
  const sx = smooth(gx, false, radius), sz = smooth(gz, true, radius)
  const slope = sx.map((dx, i) => interval * Math.hypot(dx, sz[i]))
  const { source, blue } = lowPoint(pixels, contours, width, height, cols, rows)
  const lines = traceContours(contours, width, height, maxStroke)
  const samples = contourSamples(lines, blue, width, height, cols, rows)
  const scanHeights = levelContours(relativeHeight(slope, cols, rows, source), cols, interval, samples)
  if (!dem) return { contours, coverage, heights: scanHeights, scanHeights }
  if (dem.some(h => h !== dem[0])) {
    const dx = radius === 1 ? sx : smooth(gx, false, 1)
    const dz = radius === 1 ? sz : smooth(gz, true, 1)
    const guided = guidedHeight(dem, dx, dz, cols, rows, interval)
    return { contours, coverage, scanHeights, heights: levelContours(guided, cols, interval, samples, dem) }
  }
  // A flat DEM supplies a datum but no slope information.
  const offset = dem[0] - scanHeights.reduce((sum, h) => sum + h, 0) / scanHeights.length
  return { contours, coverage, scanHeights, heights: scanHeights.map(h => h + offset) }
}
