import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewContours } from '../src/scan/contour-review.ts'

const width = 128, height = 64, cols = 33, rows = 17
const pixel = (x, y) => y * width + x
const grid = fn => Float32Array.from({ length: cols * rows }, (_, i) => fn(i % cols, Math.floor(i / cols)))

function sheet(ink) {
  const contours = Uint8Array.from({ length: width * height }, (_, p) => ink(p % width, Math.floor(p / width)) ? 255 : 0)
  const ground = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) }
  return { cols, rows, ground, contours, heights: grid(x => 100 + x - 1.875) }
}

test('level traces use the selected grid and list one neighbour on each side across narrow and wide gaps', () => {
  const model = sheet(x => [7, 27, 47, 127].includes(x))
  const { lines, datum } = reviewContours(model, model.heights, 5)
  assert.deepEqual(lines.map(line => line.mean), [100, 105, 110, 130])
  assert.deepEqual(lines.map(line => line.neighbours.slice().sort()), [[1], [0, 2], [1, 3], [2]])
  assert.ok(lines.every(line => line.spread === 0 && line.status === 'good'))
  assert.equal(datum, 0)
})

test('a short fragment does not displace the representative neighbour on the same side', () => {
  const model = sheet((x, y) => x === 7 || x === 27 || x === 47 && (y < 10 || y >= 24))
  const { lines } = reviewContours(model, model.heights, 5)
  const middle = lines.find(line => line.pixels.includes(pixel(27, 0)))
  const neighbours = middle.neighbours.map(i => lines[i])
  assert.equal(neighbours.length, 2)
  assert.ok(neighbours.some(line => line.pixels.includes(pixel(7, 0))))
  assert.ok(neighbours.some(line => line.pixels.includes(pixel(47, 24))))
})

test('the mesh is sampled at pixel centres through a short gap, without modifying the ink', () => {
  const model = sheet((x, y) => x === 27 && y >= 8 && y <= 40 && Math.abs(y - 24) > 1)
  const original = model.contours.slice()
  for (const [spread, status] of [[.5, 'good'], [1, 'warn'], [1.5, 'bad']]) {
    const selected = grid((x, z) => x + z * spread / 8)
    const { lines } = reviewContours(model, selected, 5)
    assert.equal(lines.length, 1)
    const [line] = lines
    assert.equal(line.pixels.length, 33)
    assert.ok(line.pixels.includes(pixel(27, 24)))
    assert.equal(line.minPixel, pixel(27, 8))
    assert.equal(line.maxPixel, pixel(27, 40))
    const min = 27.5 / 4 + 8.5 / 4 * spread / 8
    assert.equal(line.min, min)
    assert.equal(line.max, min + spread)
    assert.equal(line.mean, min + spread / 2)
    assert.equal(line.spread, spread)
    assert.equal(line.status, status)
    assert.deepEqual(line.neighbours, [])
  }
  assert.deepEqual(model.contours, original)
})

test('uncertain reference directions take priority over spread except in scan-only mode', () => {
  const model = sheet(x => x === 27)
  model.reference = grid(() => 90)
  model.scanHeights = model.heights.slice()
  const status = heights => reviewContours(model, heights, 5).lines[0].status
  assert.equal(status(model.heights), 'uncertain')
  assert.equal(status(model.reference), 'uncertain')
  assert.equal(status(model.scanHeights), 'good')
  model.reference = model.heights
  model.scanHeights.fill(0)
  assert.equal(status(model.scanHeights), 'uncertain')
})

test('the datum wraps around zero and weights each trace by its sample count', () => {
  const model = sheet(x => x === 7 || x === 39)
  const wrapped = grid(x => -.125 + (x - 1.875) * 5.25 / 8)
  assert.equal(reviewContours(model, wrapped, 5).datum, 0)
  const shorter = sheet((x, y) => x === 7 || x === 39 && y < height / 2)
  const shifted = grid(x => .25 + (x - 1.875) * 6.25 / 8)
  const expected = .25 + 5 * Math.atan(.5) / (2 * Math.PI)
  assert.ok(Math.abs(reviewContours(shorter, shifted, 5).datum - expected) < 1e-10)
})

test('transparent areas split visible traces, and a blank map has no levels to review', () => {
  const model = sheet(x => x === 7)
  model.ground.data[4 * pixel(7, 32) + 3] = 120
  const { lines } = reviewContours(model, model.heights, 5)
  assert.deepEqual(lines.map(line => line.pixels.length), [32, 31])
  model.ground.data.fill(0)
  assert.deepEqual(reviewContours(model, model.heights, 5), { lines: [], datum: 0 })
  const blank = sheet(() => false)
  assert.deepEqual(reviewContours(blank, blank.heights, 5), { lines: [], datum: 0 })
})
