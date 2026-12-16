import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitScan } from '../src/scan/dem.ts'
import { matchGpx } from '../src/scan/gpx-fit.ts'
import { courseCircles } from '../src/scan/course-circles.ts'

const rings = [[.13, .2], [.8, .31], [.67, .48], [.85, .85], [.25, .84], [.1, .52], [.45, .66], [.32, .31]]
  .map(([u, v]) => ({ u, v }))
// 90 degrees clockwise with the page's long axis pointing south.
const gps = ({ u, v }) => ({ lon: 1 - v * 600 / 111319.49, lat: -u * 900 / 110574.28, segment: 0 })

test('a rotated landscape scan aligns independently of the order of the circles or recording endpoints', () => {
  const run = [gps({ u: .4, v: .6 }), ...rings.map(gps), gps({ u: .4, v: .6 })]
  const ties = matchGpx(rings.slice().reverse(), run, 1.5)
  assert.equal(ties.length, 6)
  const fit = fitScan(ties, 1.5)
  assert.ok(Math.abs(fit.widthM - 900) < .01)
  assert.ok(Math.abs(fit.heightM - 600) < .01)
  for (const ring of rings) {
    const expected = gps(ring), actual = fit.locate(ring.u, ring.v)
    assert.ok(Math.hypot(actual.lat - expected.lat, actual.lon - expected.lon) < 1e-7)
  }
})

test('rejects ambiguous, insufficient, mirrored and unrelated tracks', () => {
  const symmetric = Array.from({ length: 8 }, (_, i) => ({
    u: .5 + .35 * Math.cos(i * Math.PI / 4), v: .5 + .35 * Math.sin(i * Math.PI / 4),
  }))
  assert.deepEqual(matchGpx(symmetric, symmetric.map(gps), 1), [])
  assert.deepEqual(matchGpx(rings.slice(0, 5), rings.map(gps), 1.5), [])
  assert.deepEqual(matchGpx(rings, rings.map(() => gps(rings[0])), 1.5), [])
  assert.deepEqual(matchGpx(rings, rings.map(({ u, v }) => gps({ u: 1 - u, v })), 1.5), [])
  const other = Array.from({ length: 4200 }, (_, i) => gps({ u: .5 + .4 * Math.cos(i * .003), v: .5 + .45 * Math.sin(i * .007) }))
  assert.deepEqual(matchGpx(rings, other, 1.5), [])
})

test('a blank scan or dense colour patch cannot establish reference points', () => {
  const ink = new Uint8Array(512 * 512)
  assert.deepEqual(courseCircles(ink, 512, 512), [])
  assert.deepEqual(courseCircles(ink.fill(255), 512, 512), [])
})
