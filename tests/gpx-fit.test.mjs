import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitScan } from '../src/scan/dem.ts'
import { matchGpx, matchGpxGroups } from '../src/scan/gpx-fit.ts'
import { courseCircles, courseCircleGroups } from '../src/scan/course-circles.ts'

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

function compactCourse(noise) {
  const controls = Array.from({ length: 20 }, (_, i) => ({
    u: .1 + (i * 37 % 83) / 104, v: .1 + (i * 47 % 89) / 112,
  }))
  const track = controls.map(({ u, v }, i) => ({
    lat: -(v * 960 + noise * Math.sin(i * 4)) / 110574.28,
    lon: (u * 720 + noise * Math.cos(i * 3)) / 111319.49,
    segment: 0,
  }))
  return { controls, track }
}

test('a compact course tolerates GPS noise only with widespread distinct matches', () => {
  const { controls, track } = compactCourse(2.75)
  const ties = matchGpx(controls, track, .75)
  assert.equal(ties.length, 6)
  const fit = fitScan(ties, .75)
  for (const { u, v } of controls) {
    const { lat, lon } = fit.locate(u, v)
    assert.ok(Math.hypot(lon * 111319.49 - 720 * u, lat * 110574.28 + 960 * v) < 4)
  }
  assert.equal(matchGpx(controls, track.toSpliced(5, 2), .75).length, 6)
  assert.deepEqual(matchGpx(controls, track.toSpliced(5, 3), .75), [])
  assert.deepEqual(matchGpx(controls.slice(0, 11), track.slice(0, 11), .75), [])
})

test('a competing alignment can be ambiguous even below the minimum passing score', () => {
  const { controls, track } = compactCourse(3)
  const partial = track.toSpliced(17, 2)
  assert.equal(matchGpx(controls, partial, .75).length, 6)
  // A second pass 40 m east scores within 10% of the best placement.
  const shifted = track.slice(0, 16).map(p => ({ ...p, lon: p.lon + 40 / 111319.49 }))
  assert.deepEqual(matchGpx(controls, [...partial, ...shifted], .75), [])
})

test('separate radius groups must agree when both fit the recording', () => {
  const track = rings.map(gps)
  const shifted = rings.map(({ u, v }) => ({ u: u + .07, v }))
  assert.equal(matchGpx(shifted, track, 1.5).length, 6)
  assert.deepEqual(matchGpxGroups([rings, shifted], track, 1.5), { ties: [], failure: 'ambiguous' })
  assert.equal(matchGpxGroups([rings, rings.slice().reverse()], track, 1.5).ties.length, 6)
  assert.equal(matchGpxGroups([rings.slice(0, 5)], track, 1.5).failure, 'circles')
  assert.equal(matchGpxGroups([rings], track.slice(0, 5), 1.5).failure, 'track')
})

test('adjacent hatch cells matching different samples cannot inflate the number of independent controls', () => {
  const clusters = rings.slice(0, 5).flatMap(({ u, v }) => [{ u, v }, { u: u + .009, v }])
  const track = clusters.map(gps)
  assert.deepEqual(matchGpxGroups([clusters], track, 1.5), { ties: [], failure: 'unmatched' })
})

test('a blank scan or dense colour patch cannot establish reference points', () => {
  const ink = new Uint8Array(512 * 512)
  assert.deepEqual(courseCircles(ink, 512, 512), [])
  assert.deepEqual(courseCircles(ink.fill(255), 512, 512), [])
})

test('thick overprints retain subpixel centres and a filled lookalike is discarded', () => {
  const width = 900, height = 600
  const ink = new Uint8Array(width * height)
  const centres = rings.map(({ u, v }, i) => ({ x: u * width + .12 * i, y: v * height + .08 * i }))
  function draw({ x, y }, filled = false) {
    for (let j = Math.floor(y) - 24; j < y + 24; j++) for (let i = Math.floor(x) - 24; i < x + 24; i++) {
      const distance = Math.hypot(i + .5 - x, j + .5 - y)
      if (Math.abs(distance - 22) < 1.8 || (filled && distance < 8)) ink[j * width + i] = 255
    }
  }
  for (const p of centres) draw(p)
  draw({ x: 440, y: 90 }, true)

  const circles = courseCircles(ink, width, height)
  assert.equal(circles.length, centres.length)
  for (const { x, y } of centres) {
    assert.ok(circles.some(p => Math.hypot(p.u * width - x, p.v * height - y) < .2))
  }
})

function overprint() {
  const width = 900, height = 600
  const ink = new Uint8Array(width * height)
  function ring(x, y, radius, arcs = 1, fraction = 1) {
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      if (Math.abs(Math.hypot(dx, dy) - radius) > .9) continue
      const phase = (Math.atan2(dy, dx) / (2 * Math.PI) + 1) * arcs
      if (phase % 1 < fraction) ink[(y + dy) * width + x + dx] = 255
    }
  }
  return { width, height, ink, ring }
}

test('broken outer controls restore the course extent despite repeated smaller legend symbols', () => {
  const { width, height, ink, ring } = overprint()
  const controls = [[60, 165], [280, 250], [420, 130], [545, 331], [570, 190], [315, 386], [390, 305], [805, 422]]
  for (const [x, y] of controls.slice(1, -1)) ring(x, y, 22)
  for (const [x, y] of [controls[0], controls.at(-1)]) ring(x, y, 22, 4, .32)
  ring(690, 135, 22, 1, .34) // One isolated arc, with no ink opposite it.
  for (let i = 0; i < 9; i++) ring(100 + i * 80, 520, 10, 4, .47)

  const circles = courseCircles(ink, width, height)
  assert.equal(circles.length, controls.length)
  for (const [x, y] of controls) {
    assert.ok(circles.some(p => Math.hypot(p.u * width - x - .5, p.v * height - y - .5) < 2))
  }
  const points = controls.map(([x, y]) => gps({ u: x / width, v: y / height }))
  const ties = matchGpx(circles, points, width / height)
  assert.equal(ties.length, 6)
  assert.ok(fitScan(ties, width / height).errorM < 1)
})

test('a crowded legend cannot displace another radius before GPX verification', () => {
  const track = rings.map(gps)
  // First make the wrong size visibly stronger, then exceed the peak cap.
  for (const count of [28, 72]) {
    const { width, height, ink, ring } = overprint()
    for (const [i, p] of rings.entries()) ring(p.u * width, p.v * height, 22, 4, i < 6 ? 1 : .32)
    for (let i = 0; i < count; i++) ring(25 + 24 * (i % 36), 24 + 28 * Math.floor(i / 36), 10)
    const groups = courseCircleGroups(ink, width, height)
    if (count === 28) assert.ok(groups[0].length > rings.length)
    const { ties } = matchGpxGroups(groups, track, width / height)
    assert.equal(ties.length, 6)
    assert.ok(Math.abs(fitScan(ties, width / height).widthM - 900) < 2)
  }
})

test('a broken control can overlap a clear one without changing the input mask', () => {
  const { width, height, ink, ring } = overprint()
  for (const p of rings) ring(p.u * width, p.v * height, 22)
  const x = rings[0].u * width + 36, y = rings[0].v * height
  ring(x, y, 22, 4, .32)
  const before = ink.slice()
  const found = courseCircles(ink, width, height)
  assert.ok(found.some(p => Math.hypot(p.u * width - x, p.v * height - y) < 2))
  assert.deepEqual(ink, before)
})
