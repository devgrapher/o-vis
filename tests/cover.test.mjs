import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyCover, Cover as C, generateCover } from '../src/scan/cover.ts'

function scan(pixel, width = 80, height = 64) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const [r, g, b, a = 255] = pixel(i % width, Math.floor(i / width))
    rgba.set([r, g, b, a], i * 4)
  }
  return classifyCover(rgba, width, height)
}

const white = [255, 255, 255], green = [150, 226, 130], water = [36, 180, 240]
const black = [35, 35, 35], purple = [182, 28, 145], brown = [185, 112, 49]

test('forest density, open ground and restricted land use distinct classes', () => {
  const inks = [white, [204, 245, 207], green, [34, 140, 65],
    [255, 195, 35], [253, 235, 181], [131, 147, 43], water]
  const cover = scan(x => inks[Math.floor(x / 10)])
  assert.deepEqual(inks.map((_, i) => cover[32 * 80 + 5 + i * 10]),
    [C.Forest, C.Light, C.Dense, C.Thicket, C.Open, C.Rough, C.Restricted, C.Water])
})

test('colour under course ink, contours and north lines follows surrounding land', () => {
  const cover = scan((x, y) => {
    if (x === 9 || x === 66) return water
    if (x === 15 || x === 74) return black
    if (x >= 24 && x <= 32) return purple
    if (y === 50) return brown
    return green
  })
  assert.ok(cover.every(value => value === C.Dense))
})

test('cyan lake fill survives JPEG colour variation and course overprints', () => {
  // Colours sampled from the December Wirye Lake Park sprint map.
  const cyan = [[71, 225, 225], [68, 227, 223], [57, 229, 217], [70, 225, 227]]
  const cover = scan((x, y) => {
    if (x < 20 || x >= 60) return green
    if (x >= 36 && x <= 44) return purple
    if (x === 28 && y === 30) return [110, 139, 121]
    if (y === 35) return brown
    return cyan[(x + y) % cyan.length]
  })
  for (let y = 0; y < 64; y++) {
    assert.ok(cover.slice(y * 80 + 20, y * 80 + 60).every(value => value === C.Water))
    assert.equal(cover[y * 80 + 19], C.Dense)
    assert.equal(cover[y * 80 + 60], C.Dense)
  }
})

test('tree crowns, bushes and baked shadows stay off water on a non-square raster grid', () => {
  const classes = new Uint8Array(80 * 64).fill(C.Thicket)
  for (let y = 16; y < 48; y++) classes.fill(C.Water, y * 80 + 20, y * 80 + 60)
  const { objects, ground } = generateCover(classes, 80, 64, 160, 64)
  const kinds = new Set()
  let alongBank = 0
  for (let i = 0; i < objects.length; i += 6) {
    const dx = Math.max(0, Math.abs(objects[i] * 160 - 80) - 40)
    const dy = Math.max(0, Math.abs(objects[i + 1] * 64 - 32) - 16)
    const clearance = Math.hypot(dx, dy) - objects[i + 3]
    assert.ok(clearance >= 0)
    if (clearance < 2) alongBank++
    kinds.add(objects[i + 4])
  }
  assert.ok(alongBank > 0)
  assert.deepEqual(kinds, new Set([0, 1, 2]))
  const waterOnly = generateCover(classes.fill(C.Water), 80, 64, 160, 64)
  for (let y = 16; y < 48; y++) {
    const start = 4 * (y * 80 + 20), end = 4 * (y * 80 + 60)
    assert.deepEqual(ground.slice(start, end), waterOnly.ground.slice(start, end))
  }
})

test('vertical green hatching produces low vegetation', () => {
  const cover = scan(x => x % 4 < 2 ? green : white)
  assert.equal(cover[25 * 80 + 31], C.Understory)
})

test('small trail gaps close without paving over a crossing stream', () => {
  const cover = scan((x, y) => {
    if (x === 58) return water
    if (y === 30 && (x < 29 || x > 32)) return black
    return white
  })
  assert.equal(cover[30 * 80 + 31], C.Path)
  assert.equal(cover[30 * 80 + 58], C.Water)
})

test('a solid footprint beside a path differs from a stone, path and stream', () => {
  const cover = scan((x, y) => {
    if (x >= 40 && x < 50 && y >= 10 && y < 20) return black
    if (x >= 18 && x < 21 && y >= 40 && y < 43) return black
    if (x === y) return water
    if (y === 20) return black
    return white
  })
  assert.equal(cover[15 * 80 + 45], C.Building)
  assert.equal(cover[20 * 80 + 12], C.Path)
  assert.equal(cover[41 * 80 + 19], C.Rock)
  assert.equal(cover[31 * 80 + 31], C.Water)
  const { objects } = generateCover(cover, 80, 64, 160, 128)
  const kinds = Array.from(objects.filter((_, i) => i % 6 === 4))
  assert.equal(kinds.filter(v => v === 3).length, 1)
  assert.equal(kinds.filter(v => v === 4).length, 1)
  assert.ok(objects[0] > .5 && objects[1] < .5)
})

test('empty margins and masked pixels do not sprout trees', () => {
  const page = scan((x, y) => x < 10 || x >= 70 || y < 9 || y >= 55 ? white : green)
  assert.equal(page[0], C.Outside)
  assert.equal(page[20 * 80 + 30], C.Dense)
  const masked = scan((x, y) => y < 32 ? [0, 0, 0, 0] : x < 40 ? water : green)
  const { ground, objects } = generateCover(masked, 80, 64, 160, 128)
  assert.equal(ground[3], 0)
  assert.equal(ground.at(-1), 255)
  assert.ok(objects.length > 0)
  for (let i = 0; i < objects.length; i += 6) {
    assert.ok(objects[i] >= .5 && objects[i] < 1)
    assert.ok(objects[i + 1] >= .5 && objects[i + 1] < 1)
  }
})

test('tree placement is repeatable, denser in dark green and bounded for very large scans', () => {
  const render = (value, m = 256) => generateCover(new Uint8Array(128 * 128).fill(value), 128, 128, m, m)
  const dense = render(C.Dense)
  assert.deepEqual(dense, render(C.Dense))
  assert.ok(dense.objects.length > 2 * render(C.Forest).objects.length)
  assert.equal(render(C.Open).objects.length, 0)
  const thicket = render(C.Thicket, 12000)
  assert.ok(thicket.objects.length <= 45000 * 6)
  assert.ok(thicket.objects.at(-5) > .95)
})
