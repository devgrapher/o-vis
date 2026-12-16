import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { pageAt, registerScan, worldAt } from '../src/scan/registration.ts'
import { sampleTransform } from '../demo/geometry.ts'

const race = JSON.parse(readFileSync(new URL('../public/data/race.json', import.meta.url), 'utf8'))
const match = (control, u, v) => ({ control, u, v })
const near = (actual, expected, tolerance = 1e-8) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected}`)

test('normalizes the 750 × 1500 sample affine and preserves off-map positions in both directions', () => {
  const transform = sampleTransform(race.mapToWorld)
  const triangle = pageAt(transform, ...race.controls[0])
  near(triangle.u * 750, 601.6, .01)
  near(triangle.v * 1500, 908.9, .01)
  for (const [u, v] of [[0, 0], [1, 1], [1.3, -.2], [.1, .7]]) {
    const { x, z } = worldAt(transform, u, v)
    const p = pageAt(transform, x, z)
    near(p.u, u)
    near(p.v, v)
  }
  assert.throws(() => pageAt([1, 2, 3, 2, 4, 6], 0, 0), /좌표/)
})

test('six measured Dosolsan symbols align both unselected controls of leg 11–12', () => {
  // Pixel centres from scripts/prepare.py, independent of the fitted transform.
  const points = [
    [0, 601.6, 908.9], [1, 235.42, 419.81], [4, 487.1, 92.11],
    [14, 259.21, 1289.81], [15, 488.57, 1291.04], [16, 545.58, 1300.04],
  ].map(([id, x, y]) => match(id, x / 750, y / 1500))
  const { transform, widthM, heightM, errorM } = registerScan(points, race.controls, .5)
  near(widthM, 1113, 2)
  near(heightM, 2225, 2)
  assert.ok(errorM > 1 && errorM < 2)
  for (const [id, x, y] of [[11, 291.07, 834.79], [12, 370.94, 900.15]]) {
    const p = worldAt(transform, x / 750, y / 1500)
    assert.ok(Math.hypot(p.x - race.controls[id][0], p.z - race.controls[id][1]) < 2)
  }
})

test('two controls recover scale, offset and rotation without reflection', () => {
  const { transform, errorM, widthM, heightM } = registerScan(
    [match(0, 0, 0), match(1, .5, 0)], [[30, -70], [30, 130]], 2,
  )
  near(errorM, 0)
  near(widthM, 400)
  near(heightM, 200)
  assert.deepEqual(worldAt(transform, 1, 1), { x: -170, z: 330 })
})

test('rejects invalid clicks, repeated IDs, tiny baselines and a mirrored set', () => {
  const a = match(0, 0, 0), b = match(1, 1, 0)
  const fit = (points, aspect = 1) => registerScan(points, [[0, 0], [100, 0], [0, -100]], aspect)
  assert.throws(() => fit([a]), /두 곳/)
  assert.throws(() => fit([a, b], NaN), /비율/)
  assert.throws(() => fit([a, match(0, .2, .5)]), /같은 번호/)
  assert.throws(() => fit([a, match(3, 1, 1)]), /번호/)
  assert.throws(() => fit([a, match(1, 1.1, 0)]), /지도 안/)
  assert.throws(() => fit([a, match(1, 0, 0)]), /겹칩니다/)
  assert.throws(() => fit([a, match(1, .01, 0)]), /멀리/)
  assert.throws(() => fit([a, b, match(2, 0, 1)]), /오차/)
})
