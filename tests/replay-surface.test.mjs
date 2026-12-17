import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { heightAt } from '../src/scan/model.ts'
import { pageAt, worldAt } from '../src/scan/registration.ts'
import { replaySurface } from '../src/scan/replay-surface.ts'
import { sampleGrid, sampleTransform } from '../demo/geometry.ts'

const dem = sampleGrid(new Uint16Array(481 * 481).fill(900))
const transform = [160, 0, -80, 0, 160, -80]
const close = (value, expected, tolerance = .0001) =>
  assert.ok(Math.abs(value - expected) <= tolerance, `${value} ≠ ${expected}`)

function model(cols, rows, visible = () => true) {
  const width = cols - 1, height = rows - 1
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    if (visible(i % width, Math.floor(i / width))) data[i * 4 + 3] = 255
  }
  return { cols, rows, ground: { width, height, data } }
}

test('the scan retains original nodal elevations and triangle interpolation under a rotated fit', () => {
  const fit = [300, 240, -270, -400, 180, 110]
  const scan = model(11, 7)
  const heights = Float32Array.from({ length: 77 }, (_, i) => 130 + (i * 17) % 13)
  const { terrain, inside } = replaySurface(scan, heights, fit, dem, 1.5, false, 60)
  for (const [u, v] of [[0, 0], [1, 1], [.3, .5], [.21, .71], [.28, .81], [.998, .008]]) {
    const { x, z } = worldAt(fit, u, v)
    assert.ok(inside(x, z))
    close(terrain(x, z), (heightAt(heights, 11, 7, u, v) - 60) * 1.5)
  }
  for (const x of [-2400, 2400]) for (const z of [-2400, 2400]) {
    assert.equal(inside(x, z), false)
    close(terrain(x, z), 45)
  }
})

test('only relative heights shift to match mean DEM elevation across the mapped area', () => {
  const scan = model(3, 3, x => x === 0)
  const heights = Float32Array.from([0, 10, 999, 10, 20, 999, 20, 30, 999])
  const aligned = replaySurface(scan, heights, transform, dem, 2, true, 60)
  close(aligned.terrain(-80, -80), (90 - 15 - 60) * 2)
  close(aligned.terrain(0, 80), (90 + 15 - 60) * 2)
  assert.equal(aligned.inside(-5, 5), true)
  assert.equal(aligned.inside(5, 5), false)
  const anchored = replaySurface(scan, heights, transform, dem, 2, false, 60)
  close(anchored.terrain(-80, -80), -120)
  close(anchored.terrain(0, 80), -60)
  assert.equal(heights[0], 0)
})

test('a high datum feathers out beyond the visible footprint without a cliff', () => {
  const scan = model(17, 17, (x, z) => x >= 2 && x < 14 && z >= 2 && z < 14)
  const heights = new Float32Array(17 * 17).fill(300)
  const { terrain, inside } = replaySurface(scan, heights, transform, dem, 1, false, 60)
  close(terrain(60, 0), 240)
  assert.equal(inside(70, 0), false)
  let previous = terrain(60, 0)
  for (let x = 65; x <= 1200; x += 5) {
    const y = terrain(x, 0)
    assert.ok(y <= previous + .01 && previous - y < 5)
    previous = y
  }
  close(previous, 30)
})

test('Dosolsan mesh covers all world corners and shares the exact surface sampled by the runner', () => {
  const { mapToWorld } = JSON.parse(readFileSync(new URL('../public/data/race.json', import.meta.url)))
  const fit = sampleTransform(mapToWorld)
  const data = new Uint16Array(readFileSync(new URL('../public/data/height.bin', import.meta.url)).buffer)
  const scan = model(222, 445)
  const heights = Float32Array.from({ length: 222 * 445 }, (_, i) => 100 + Math.sin(i / 10))
  const { positions, uv, mapUV, indices, mapIndices, terrain } = replaySurface(scan, heights, fit, sampleGrid(data), 1.8, false, 60)
  assert.ok(positions.length / 3 < 500_000)
  assert.equal(positions.length / 3, uv.length / 2)
  assert.equal(uv.length, mapUV.length)
  assert.equal(mapIndices.length, (scan.cols - 1) * (scan.rows - 1) * 6)
  for (const i of mapIndices) {
    assert.ok(mapUV[i * 2] >= 0 && mapUV[i * 2] <= 1 && mapUV[i * 2 + 1] >= 0 && mapUV[i * 2 + 1] <= 1)
  }
  assert.ok(positions.every(Number.isFinite))
  const low = [Infinity, Infinity], high = [-Infinity, -Infinity]
  for (let i = 0; i < positions.length / 3; i++) {
    for (let axis = 0; axis < 2; axis++) {
      low[axis] = Math.min(low[axis], mapUV[2 * i + axis])
      high[axis] = Math.max(high[axis], mapUV[2 * i + axis])
    }
  }
  for (const x of [-2400, 2400]) for (const z of [-2400, 2400]) {
    const { u, v } = pageAt(fit, x, z)
    assert.ok(u >= low[0] && u <= high[0] && 1 - v >= low[1] && 1 - v <= high[1])
  }
  for (let i = 0; i < indices.length; i += 3 * 7919) {
    const [a, b, c] = indices.subarray(i, i + 3)
    const x = positions[3 * a], z = positions[3 * a + 2]
    close(uv[2 * a], .5 + x / 4800)
    close(uv[2 * a + 1], .5 - z / 4800)
    const page = pageAt(fit, x, z)
    close(mapUV[2 * a], page.u)
    close(mapUV[2 * a + 1], 1 - page.v)
    const area = (positions[3 * b + 2] - z) * (positions[3 * c] - x)
      - (positions[3 * b] - x) * (positions[3 * c + 2] - z)
    assert.ok(area > 0)
    const sample = axis => .2 * positions[3 * a + axis] + .3 * positions[3 * b + axis] + .5 * positions[3 * c + axis]
    close(terrain(sample(0), sample(2)), sample(1), .001)
  }
})

test('rejects empty masks and invalid or distant registrations before rendering', () => {
  const heights = new Float32Array(9)
  for (const exaggeration of [-.1, NaN, Infinity]) {
    assert.throws(() => replaySurface(model(3, 3), heights, transform, dem, exaggeration, false))
  }
  for (const fit of [[1, 0, 0, 0, 1, 0], [100, 100, 0, 100, 100, 0], [100, 0, 5000, 0, 100, 5000]]) {
    assert.throws(() => replaySurface(model(3, 3), heights, fit, dem, 1, false))
  }
  assert.throws(() => replaySurface(model(3, 3, () => false), heights, transform, dem, 1, false))
  assert.throws(() => replaySurface(model(3, 3), heights, transform, { ...dem, data: dem.data.subarray(1) }, 1, false))
  assert.throws(() => replaySurface(model(3, 3), heights.subarray(1), transform, dem, 1, false))
  heights[4] = NaN
  assert.throws(() => replaySurface(model(3, 3), heights, transform, dem, 1, false))
})
