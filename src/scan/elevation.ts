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
  const water = new Uint32Array(cols * rows)
  let diagonal = 0
  for (let i = 0; i < contours.length; i++) {
    const x = i % width, p = i * 4
    if (contours[i] && x && x < width - 1 && i < contours.length - width) {
      diagonal += contours[i + width - 1] - contours[i + width + 1]
    }
    if (pixels[p + 3] < 128 || pixels[p + 2] < pixels[p] + 60 ||
        pixels[p + 1] < pixels[p] + 12 || pixels[p + 2] < pixels[p + 1] + 16) continue
    const z = Math.floor(i / width)
    water[Math.floor(z * rows / height) * cols + Math.floor(x * cols / width)]++
  }
  let source = diagonal > 0 ? 0 : (rows - 1) * cols
  const minimum = Math.max(2, .4 * width * height / water.length)
  for (let i = 0; i < water.length; i++) {
    if (water[i] >= minimum && water[i] > water[source]) source = i
  }
  return source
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

// Integrate signed rises by least squares over the whole sheet. A multigrid
// V-cycle corrects long slopes as well as local changes. Only differences
// between neighbours are constrained, so the datum can be set afterwards.
function integrate(h: Float32Array, rhs: Float32Array, cols: number, rows: number) {
  function relax(passes: number) {
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < h.length; i++) {
        const x = i % cols
        let sum = rhs[i], count = 0
        if (x) { sum += h[i - 1]; count++ }
        if (x < cols - 1) { sum += h[i + 1]; count++ }
        if (i >= cols) { sum += h[i - cols]; count++ }
        if (i < h.length - cols) { sum += h[i + cols]; count++ }
        h[i] = sum / count
      }
    }
  }
  if (Math.min(cols, rows) <= 3) {
    // Solve the mean along a narrow strip directly, including panoramic crops.
    const length = Math.max(cols, rows), width = Math.min(cols, rows)
    let rise = 0, level = 0
    for (let a = 0; a < length; a++) {
      for (let b = 0; b < width; b++) {
        const i = cols >= rows ? b * cols + a : a * cols + b
        rise -= rhs[i] / width
        h[i] = level
      }
      level += rise
    }
    relax(10)
    return
  }
  relax(3)
  const w = Math.ceil(cols / 2), d = Math.ceil(rows / 2)
  const residual = new Float32Array(w * d)
  for (let i = 0; i < h.length; i++) {
    const x = i % cols, z = Math.floor(i / cols)
    let r = rhs[i]
    if (x) r += h[i - 1] - h[i]
    if (x < cols - 1) r += h[i + 1] - h[i]
    if (z) r += h[i - cols] - h[i]
    if (z < rows - 1) r += h[i + cols] - h[i]
    residual[(z >> 1) * w + (x >> 1)] += r
  }
  const correction = new Float32Array(w * d)
  integrate(correction, residual, w, d)
  // Cell-centred interpolation from the four nearest coarse samples.
  for (let i = 0; i < h.length; i++) {
    const x = i % cols, z = Math.floor(i / cols)
    const u = x >> 1, v = z >> 1
    const a = Math.min(w - 1, Math.max(0, u + (x % 2 ? 1 : -1)))
    const b = Math.min(d - 1, Math.max(0, v + (z % 2 ? 1 : -1)))
    h[i] += (9 * correction[v * w + u] + 3 * correction[v * w + a]
      + 3 * correction[b * w + u] + correction[b * w + a]) / 16
  }
  relax(3)
}

function guidedHeight(dem: Float32Array, scan: Float32Array, gx: Float32Array, gz: Float32Array,
                      cols: number, rows: number, interval: number) {
  // A neighbourhood with at least half a crossing on average takes its
  // entire rise from the scan. Elsewhere fade into the DEM's local slope.
  const support = gx.map((x, i) => x + gz[i])
  const radius = Math.ceil(.06 * Math.max(cols, rows))
  blur(support, cols, rows, radius)
  const direction = dem.slice()
  blur(direction, cols, rows, Math.max(1, Math.round(Math.max(cols, rows) * .005)))
  const rhs = new Float32Array(dem.length)
  function edge(i: number, j: number, field: Float32Array) {
    const reference = dem[j] - dem[i]
    const confidence = Math.min(1, 2 * radius * (support[i] + support[j]))
    const sign = Math.sign(direction[j] - direction[i] || scan[j] - scan[i])
    const rise = sign * interval * (field[i] + field[j]) / 2
    const target = confidence * rise + (1 - confidence) * reference
    rhs[i] -= target
    rhs[j] += target
  }
  for (let i = 0; i < dem.length; i++) {
    if (i % cols < cols - 1) edge(i, i + 1, gx)
    if (i < dem.length - cols) edge(i, i + cols, gz)
  }
  const heights = new Float32Array(dem.length)
  for (let cycle = 0; cycle < 5; cycle++) integrate(heights, rhs, cols, rows)
  const offset = dem.reduce((sum, value, i) => sum + value - heights[i], 0) / dem.length
  for (let i = 0; i < heights.length; i++) heights[i] += offset
  return heights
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
  const radius = Math.max(1, Math.round(Math.max(cols, rows) * .006))
  for (const field of [gx, gz]) {
    blur(field, cols, rows, radius)
    bridge(field, cols, rows, field === gz)
    blur(field, cols, rows, radius)
  }
  const slope = gx.map((dx, i) => interval * Math.hypot(dx, gz[i]))
  const source = lowPoint(pixels, contours, width, height, cols, rows)
  const heights = relativeHeight(slope, cols, rows, source)
  if (dem && dem.some(h => h !== dem[0])) {
    return { contours, coverage, scanHeights: heights, heights: guidedHeight(dem, heights, gx, gz, cols, rows, interval) }
  }
  if (!dem) return { contours, coverage, heights, scanHeights: heights }
  // A flat DEM supplies a datum but no slope information.
  const offset = dem[0] - heights.reduce((sum, h) => sum + h, 0) / heights.length
  return { contours, coverage, scanHeights: heights, heights: heights.map(h => h + offset) }
}
