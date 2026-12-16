import test from 'node:test'
import assert from 'node:assert/strict'
import { recoverElevation } from '../src/scan/elevation.ts'

const width = 300, height = 240, cols = 101, rows = 81
const brown = [184, 120, 56, 255], purple = [154, 39, 166, 255]
const middle = 40 * cols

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
  const dem = Float32Array.from(result.heights, (_, i) => 100 + i * .01)
  assert.deepEqual(recover(pixels, { dem }).heights, dem)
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
  assert.equal(Math.min(...heights), 0)
  assert.ok(saddle - outer > 3 && saddle - outer < 6)
  assert.ok(peak - saddle > 3 && peak - saddle < 6)
  assert.deepEqual(recover(pixels, { interval: 2.5 }).heights, heights.map(h => h / 2))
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

test('the DEM retains its long slope and datum even when ten crossings suggest 50 m', () => {
  const pixels = scan(x => x % 30 === 15 ? brown : undefined)
  const scanOnly = recover(pixels)
  for (const rise of [15, 100, -15, -100]) {
    const dem = Float32Array.from({ length: cols * rows }, (_, i) => 150 + rise * (i % cols) / (cols - 1))
    const { heights, scanHeights } = recover(pixels, { dem })
    assert.deepEqual(scanHeights, scanOnly.heights)
    const corrected = heights[middle + cols - 1] - heights[middle]
    assert.ok(Math.abs(corrected - rise) < 1, `DEM ${rise} m, corrected ${corrected} m`)
    for (let x = 1; x < cols; x++) {
      assert.ok((heights[middle + x] - heights[middle + x - 1]) * rise > 0)
    }
    assert.equal(dem[middle + cols - 1], 150 + rise)
    const offset = heights.reduce((sum, h, i) => sum + h - dem[i], 0) / heights.length
    assert.ok(Math.abs(offset) < .1)
  }
})

test('dense lines refine a local slope according to the interval without moving distant ground', () => {
  const pixels = scan(x => x > 60 && x < 152 && x % 9 === 4 ? brown : undefined)
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => 150 + .4 * (i % cols))
  const original = dem.slice()
  const rise = h => h[middle + 50] - h[middle + 20]
  const { heights } = recover(pixels, { dem })
  const half = recover(pixels, { dem, interval: 2.5 }).heights
  assert.ok(rise(heights) > rise(half) && rise(half) > rise(dem) + 1)
  for (let x = 70; x < cols; x++) {
    assert.ok(Math.abs(heights[middle + x] - dem[middle + x]) < .001)
  }
  assert.deepEqual(dem, original)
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
  assert.ok(a.heights[middle + 50] > dem[middle + 50])
  assert.ok(a.heights.every((h, i) => Math.abs(h - dem[i]) <= 10))
})

test('a DEM that is level across the ink does not borrow a direction from the scan', () => {
  const dem = Float32Array.from({ length: cols * rows }, (_, i) => Math.floor(i / cols))
  const pixels = scan(x => x % 12 === 6 ? brown : undefined)
  assert.deepEqual(recover(pixels, { dem }).heights, dem)
})
