import test from 'node:test'
import assert from 'node:assert/strict'
import { traceContours } from '../src/scan/contours.ts'
import { recoverElevation } from '../src/scan/elevation.ts'
import { heightAt } from '../src/scan/model.ts'

const width = 300, height = 240, cols = 101, rows = 81
const brown = [184, 120, 56, 255], purple = [154, 39, 166, 255]
const middle = 40 * cols
const sample = (grid, x, y) => heightAt(grid, cols, rows, (x + .5) / width, (y + .5) / height)

function scan(colour) {
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255)
  for (let i = 0; i < width * height; i++) {
    const ink = colour(i % width, Math.floor(i / width))
    if (ink) rgba.set(ink, 4 * i)
  }
  return rgba
}

function recover(pixels, options = {}) {
  return recoverElevation(pixels, width, height, cols, rows,
    options.interval ?? 5, options.sensitivity ?? .5, options.dem)
}

test('course, clearings, black, blue, tiny marks, solid fills and transparent pixels stay flat', () => {
  const pixels = scan((x, y) => {
    if (x < 100) return purple
    if (x < 200) return [251, 197, 74, 255]
    if (y < 60) return [0, 156, 233, 255]
    if (y < 100) return [20, 20, 20, 255]
    if (y < 130) return [...brown.slice(0, 3), 0]
    if (y < 160 || x % 30 < 2 && y % 30 < 2) return brown
  })
  const result = recover(pixels)
  assert.equal(result.coverage, 0)
  assert.ok(result.heights.every(h => h === 0))
  const dem = Float32Array.from(result.heights, (_, i) => 100 + i % cols)
  const { heights } = recover(pixels, { dem })
  assert.ok(heights.every(h => h === heights[0]))
  assert.ok(heights[0] > 100 && heights[0] < 150, 'exclude the transparent patch on the high side')
})

test('black building outlines suppress blended edges but preserve nearby brown ink', () => {
  const edge = [175, 125, 78, 255]
  const pixels = scan((x, y) => {
    if (x >= 110 && x <= 114) return [206, 161, 119, 255] // an isolated, faded index contour
    if (y < 30 || y > 210) return
    if (x > 12 && x < 80) return [32, 29, 24, 255]
    if (x === 80) return edge
    if (x === 85) return brown
    if (x < 180) return
    if (y === 120) return brown
    if (y < 150) return [245, 189, 79, 255]
    if (y === 150) return [199, 148, 73, 255]
    if (y === 151) return [35, 34, 28, 255]
  })
  const original = pixels.slice()
  const { contours } = recover(pixels)
  for (let y = 32; y < 208; y++) {
    assert.equal(contours[y * width + 80], 0)
    assert.equal(contours[y * width + 85], 255)
    assert.equal(contours[y * width + 112], 255)
  }
  for (let x = 183; x < width - 3; x++) {
    assert.equal(contours[150 * width + x], 0)
    assert.equal(contours[120 * width + x], 255)
  }
  assert.deepEqual(pixels, original)
})

test('a contour can cross a broad paved road and a narrow lane without following either one', () => {
  const pixels = scan((x, y) => {
    if (y === 100) return brown
    const offset = x - Math.floor(y / 3)
    if (offset === 30 || offset === 54 || offset === 96 || offset === 99) return [33, 32, 34, 255]
    if ((offset > 30 && offset < 54) || (offset > 96 && offset < 99)) return [206, 161, 119, 255]
  })
  const { contours, heights } = recover(pixels)
  for (let x = 0; x < width; x++) assert.equal(contours[100 * width + x], 255)
  for (const y of [40, 60, 140, 180]) {
    for (const offset of [32, 45, 52, 97, 98]) {
      assert.equal(contours[y * width + Math.floor(y / 3) + offset], 0)
    }
  }
  assert.equal(traceContours(contours, width, height, 4).length, 1)
  assert.ok(Math.abs(sample(heights, 30, 100) - sample(heights, 240, 100)) < .1)
})

test('a cropped road does not leave a false contour along its transparent edge', () => {
  const pixels = scan((x, y) => {
    const edge = 120 + Math.floor(y / 3)
    if (x > edge) return [255, 255, 255, 0]
    if (x > edge - 18) return [206, 161, 119, 255]
    if (x >= edge - 20) return [26, 27, 25, 255]
  })
  const { coverage, heights } = recover(pixels)
  assert.equal(coverage, 0)
  assert.ok(heights.every(h => h === 0))
})

test('nested contours rise inward even when interrupted by printed course ink', () => {
  const pixels = scan((x, y) => {
    if (Math.abs(x - 150) <= 2) return purple
    const distance = Math.hypot(x - 150, y - 120)
    if (Math.abs(distance - 90) < 2 || Math.abs(distance - 50) < 1) return brown
  })
  const { heights, coverage, contours } = recover(pixels)
  const outer = heights[middle], saddle = heights[middle + 26], peak = heights[middle + 50]
  assert.ok(coverage > .01 && coverage < .08)
  assert.equal(contours[120 * width + 60], 255)
  assert.equal(contours[30 * width + 150], 0)
  const rings = traceContours(contours, width, height, 4)
  assert.equal(rings.length, 2)
  for (const ring of rings) {
    assert.ok(ring.some(p => p % width === 150))
    const values = ring.map(p => sample(heights, p % width, Math.floor(p / width)))
    assert.ok(Math.max(...values) - Math.min(...values) < .5)
  }
  assert.equal(contours[30 * width + 150], 0, 'the review mask must not include inferred bridges')
  assert.equal(Math.min(...heights), 0)
  assert.ok(saddle - outer > 3 && saddle - outer < 6)
  assert.ok(peak - saddle > 3 && peak - saddle < 6)
  assert.deepEqual(recover(pixels, { interval: 2.5 }).heights, heights.map(h => h / 2))
})

test('curved contours stay level across a course overprint and retain their interval', () => {
  const centre = y => 150 + Math.round(24 * Math.sin(.03 * y))
  const pixels = scan((x, y) => {
    if (Math.abs(y - 120) <= 2) return purple
    if ((x - centre(y)) % 30 === 0) return brown
  })
  const { heights } = recover(pixels)
  for (let y = 0; y < height; y++) {
    const x = centre(y)
    const h = sample(heights, x, y)
    assert.ok(Math.abs(h - sample(heights, centre(0), 0)) < .3)
    assert.ok(Math.abs(sample(heights, x + 30, y) - h - 5) < .3)
  }
})

test('a gap cannot join strokes across a third intact contour', () => {
  const pixels = scan((x, y) => x === 150 || y === 120 && Math.abs(x - 150) > 2 ? brown : undefined)
  const { contours } = recover(pixels)
  const lines = traceContours(contours, width, height, 4)
  assert.equal(lines.length, 3)
  assert.equal(lines.filter(line => line.includes(120 * width + 150)).length, 1)
})

test('a stream between adjacent contours makes both banks rise away from the water', () => {
  const pixels = scan((x, y) => {
    if (Math.abs(x - 150) <= 1 && y > 55 && y < 220) return [28, 140, 221, 255]
    if (x % 18 === 3) return brown
  })
  const { heights } = recover(pixels)
  const at = x => sample(heights, x, 100)
  assert.ok(Math.abs(at(147) - at(165)) < .3)
  assert.ok(Math.abs(at(129) - at(147) - 5) < .3)
  assert.ok(Math.abs(at(183) - at(165) - 5) < .3)

  // Even a DEM too coarse to show the stream should keep its banks level.
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => 100 + i % cols)
  const guided = recover(pixels, { dem }).heights
  assert.ok(Math.abs(sample(guided, 147, 100) - sample(guided, 165, 100)) < .1)
})

test('a compatible DEM supplies the datum without tilting individual contours', () => {
  const pixels = scan(x => x % 30 === 15 ? brown : undefined)
  const dem = Float32Array.from({ length: cols * rows },
    (_, i) => 150 + .5 * (i % cols) + 2 * Math.sin(.12 * Math.floor(i / cols)))
  const original = dem.slice()
  const { heights } = recover(pixels, { dem })
  for (let x = 15; x < width; x += 30) {
    const values = Array.from({ length: height }, (_, y) => sample(heights, x, y))
    assert.ok(Math.max(...values) - Math.min(...values) < .1)
  }
  assert.deepEqual(dem, original)
})

test('open lines crossing the sheet count once each regardless of stroke width', () => {
  const pixels = scan((x, y) => {
    if (y < 4 || y > height - 5) return
    if (x % 30 === 15 || Math.abs(x % 150 - 75) <= 2) return brown
  })
  const { heights } = recover(pixels)
  const rise = heights[middle + cols - 1] - heights[middle]
  assert.ok(Math.abs(rise - 50) < 1)
  assert.ok(heights.every(Number.isFinite))
  assert.deepEqual(heights, recover(pixels).heights)
})

test('diagonal parallel lines yield one slope with a constant DEM as datum', () => {
  const pixels = scan((x, y) => (x + y) % 30 === 15 ? brown : undefined)
  const dem = new Float32Array(cols * rows).fill(200)
  const { heights } = recover(pixels, { dem })
  assert.ok(heights[0] < heights[middle + 50])
  assert.ok(heights[middle + 50] < heights.at(-1))
  assert.ok(heights[middle] < heights[middle + 30])
  assert.ok(heights[middle + 70] < heights[middle + 100])
  assert.ok(Math.abs(heights.reduce((s, h) => s + h, 0) / heights.length - 200) < .01)
})

test('water at the top of the page orients an otherwise ambiguous slope', () => {
  const pixels = scan((_, y) => y < 9 ? [28, 140, 221, 255] : y % 30 === 15 ? brown : undefined)
  const { heights } = recover(pixels)
  assert.ok(heights.at(-1) - heights[0] > 35)
})

test('sensitivity recovers faded lines without counting opaque paper', () => {
  const pixels = scan(x => x === 80 ? [238, 198, 155, 255] : undefined)
  assert.equal(recover(pixels, { sensitivity: 0 }).coverage, 0)
  assert.equal(recover(pixels, { sensitivity: 1 }).coverage, 1 / width)
})

test('auto sensitivity uses surviving strokes and repeats the manual analysis at that threshold', () => {
  const faded = [240, 190, 145, 255]
  const sheet = ink => scan((x, y) => {
    if (x < 80 && y < 100) return faded // solid legend patch
    if (x < 100) return [...faded.slice(0, 3), 0]
    if (x % 30 === 15) return ink
    if (y % 9 === 0 && x % 30 === 3) return faded // speckle
  })
  for (const [ink, expected] of [[brown, 0], [faded, .8], [undefined, .5]]) {
    const pixels = sheet(ink)
    const original = pixels.slice()
    const auto = recover(pixels, { sensitivity: 'auto' })
    assert.equal(auto.sensitivity, expected)
    assert.deepEqual(auto, recover(pixels, { sensitivity: expected }))
    assert.deepEqual(pixels, original)
    if (ink) assert.ok(auto.heights[middle + cols - 1] - auto.heights[middle] > 20)
    else assert.equal(auto.coverage, 0)
  }
  assert.equal(recover(sheet(faded), { sensitivity: .5 }).coverage, 0)
})

test('auto sensitivity discounts a minority of faint edges and does not use DEM heights', () => {
  const pixels = scan(x => {
    if (x % 30 === 15) return x < 60 ? [245, 200, 155, 255] : [234, 180, 129, 255]
  })
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => i % cols)
  const plain = recover(pixels, { sensitivity: 'auto' })
  const guided = recover(pixels, { sensitivity: 'auto', dem })
  assert.equal(plain.sensitivity, .6)
  assert.equal(guided.sensitivity, plain.sensitivity)
  assert.deepEqual(guided.contours, plain.contours)
  assert.deepEqual(guided.scanHeights, plain.heights)
})

test('the DEM sets one datum and the direction, while the map sets every step', () => {
  const pixels = scan(x => x % 30 === 15 ? brown : undefined)
  const scanOnly = recover(pixels)
  const grid = (rise, base) => Float32Array.from({ length: cols * rows }, (_, i) =>
    base + rise * (i % cols) / (cols - 1))
  for (const direction of [1, -1]) {
    const dem = grid(direction * 15, 150)
    const { heights, scanHeights } = recover(pixels, { dem })
    const steep = recover(pixels, { dem: grid(direction * 100, 150) }).heights
    const shifted = recover(pixels, { dem: grid(direction * 15, 273) }).heights
    assert.deepEqual(scanHeights, scanOnly.heights)
    for (let x = 15; x < 285; x += 30) {
      const rise = sample(heights, x + 30, 120) - sample(heights, x, 120)
      assert.ok(Math.abs(rise - direction * 5) < .02)
    }
    const offset = steep[0] - heights[0]
    assert.ok(steep.every((h, i) => Math.abs(h - heights[i] - offset) < .001))
    assert.ok(shifted.every((h, i) => Math.abs(h - heights[i] - 123) < .001))
  }
})

test('a southward DEM descent lowers each horizontal contour by one interval', () => {
  const pixels = scan((_, y) => y % 30 === 15 ? brown : undefined)
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => 150 - 1.5 * Math.floor(i / cols))
  const { heights } = recover(pixels, { dem })
  for (let y = 15; y < 225; y += 30) {
    assert.ok(Math.abs(sample(heights, 150, y) - sample(heights, 150, y + 30) - 5) < .02)
  }
})

test('wide slopes interpolate between contours and ignore DEM bumps away from the ink', () => {
  const pixels = scan(x => x === 90 || x === 210 ? brown : undefined)
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => 100 + i % cols)
  const bump = dem.map((h, i) => h + (Math.abs(i % cols - 50) <= 8 ? 75 : 0))
  for (const interval of [5, 2.5]) {
    const { heights } = recover(pixels, { dem, interval })
    assert.deepEqual(recover(pixels, { dem: bump, interval }).heights, heights)
    const start = sample(heights, 90, 120)
    for (let t = 1; t <= 4; t++) {
      const rise = sample(heights, 90 + t * 30, 120) - start
      assert.ok(Math.abs(rise - interval * t / 4) < .05)
    }
  }
})

test('flat DEM patches and gaps in the middle contour do not erase steps', () => {
  const pixels = scan((x, y) => x % 30 === 15 && (x !== 45 || Math.abs(y - 120) >= 40) ? brown : undefined)
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => 100 + Math.min(i % cols, 20))
  const { heights } = recover(pixels, { dem })
  for (let x = 15; x < 285; x += 30) {
    assert.ok(Math.abs(sample(heights, x + 30, 20) - sample(heights, x, 20) - 5) < .05)
  }
})

test('nested contours can be a summit or a depression at the same printed interval', () => {
  const pixels = scan((x, y) => {
    const r = Math.hypot(x - 150, y - 120)
    if (Math.abs(r - 90) < 1 || Math.abs(r - 50) < 1) return brown
  })
  for (const direction of [-1, 1]) {
    const dem = Float32Array.from({ length: cols * rows },
      (_, i) => 150 - direction * Math.hypot(i % cols - 50, Math.floor(i / cols) - 40))
    const { heights } = recover(pixels, { dem })
    const inner = sample(heights, 100, 120), outer = sample(heights, 60, 120)
    assert.ok(Math.abs(inner - outer - direction * 5) < .1)
    assert.ok(Math.abs(inner - sample(heights, 200, 120)) < .1)
    assert.ok((heights[middle + 50] - inner) * direction > 0)
  }
})

test('blue lettering can change the scan low point but cannot orient a DEM-backed ridge', () => {
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => 200 - Math.abs(i % cols - 50))
  const sheet = left => scan(x => {
    if (x % 12 === 6) return brown
    if (left ? x < 5 : x >= width - 5) return [34, 85, 166, 255]
  })
  const a = recover(sheet(true), { dem })
  const b = recover(sheet(false), { dem })
  assert.notDeepEqual(a.scanHeights, b.scanHeights)
  assert.deepEqual(a.heights, b.heights)
  const ridge = a.heights[middle + 50]
  assert.ok(ridge - a.heights[middle + 10] > 40)
  assert.ok(ridge - a.heights[middle + 90] > 40)
})

test('a DEM sloping only along the ink supplies a datum without tilting the scan', () => {
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => Math.floor(i / cols))
  const pixels = scan(x => x % 12 === 6 ? brown : undefined)
  const { heights, scanHeights } = recover(pixels, { dem })
  const offset = heights[0] - scanHeights[0]
  assert.ok(heights.every((h, i) => Math.abs(h - scanHeights[i] - offset) < .001))
  assert.ok(Math.abs(heights.reduce((sum, h) => sum + h, 0) / heights.length - 40) < .001)
})
