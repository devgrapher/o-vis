import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitScan } from '../src/scan/dem.ts'
import { matchGpxGroups } from '../src/scan/gpx-fit.ts'
import { punchSamples } from '../src/scan/punches.ts'

const controls = [[.13, .21], [.8, .31], [.68, .48], [.85, .85], [.25, .84], [.1, .52]]
  .map(([u, v]) => ({ u, v }))
const coursePoints = [
  { u: .01, v: .01 }, controls[0], controls[1], { u: .4, v: .3 },
  ...controls.slice(2), controls[1], { u: .99, v: .99 },
]
const visits = [0, 1, 2, 4, 5, 6, 7, 8, 9]
const splits = [0, 48, 139, 230, 283, 365, 422, 531, 590]
const timing = { splits, visits, coursePoints }
const aspect = 1.5

// Landscape page rotated 90 degrees. Neither recording endpoint is a course marker.
function sample({ u, v }, seconds, east = 0) {
  return {
    lat: -900 * u / 110574.28, lon: (east - 600 * v) / 111319.49,
    timeMs: 1_700_000_000_000 + seconds * 1000, segment: 0,
  }
}

function recording(offset) {
  const track = [sample({ u: .5, v: .5 }, 0)]
  for (let i = 1; i < visits.length - 1; i++) {
    const point = coursePoints[visits[i]]
    for (let dt = -3; dt <= 3; dt++) {
      track.push(sample(point, splits[i] + offset + dt, dt * (i % 2 ? 3 : -3)))
    }
  }
  track.push(sample({ u: .5, v: .5 }, splits.at(-1) + offset))
  return track
}

test('ordered punches recover rotation and clock shift without detected circles or endpoint anchors', () => {
  const { ties, punches } = matchGpxGroups([], recording(11), aspect, timing)
  assert.equal(ties.length, 6)
  assert.equal(punches.offset, 11)
  assert.equal(punches.count, 6)
  assert.equal(new Set(ties.map(p => p.u)).size, 6)
  for (const [i, { u, v, lat, lon }] of ties.entries()) {
    const visit = punches.visits[i]
    assert.ok(visits.slice(1, -1).includes(visit))
    assert.deepEqual({ u, v }, coursePoints[visit])
    const expected = sample(coursePoints[visit], 0)
    assert.deepEqual([lat, lon], [expected.lat, expected.lon])
  }
  const fit = fitScan(ties, aspect)
  assert.ok(Math.abs(fit.widthM - 900) < .01 && fit.errorM < .01)
})

test('explicit shifts support late recording and long warmup, even with fractional seconds', () => {
  for (const offset of [-12.5, 100.5]) {
    const result = matchGpxGroups([], recording(offset), aspect, { ...timing, startOffsetSeconds: offset })
    assert.equal(result.punches?.offset, offset)
  }
  assert.equal(matchGpxGroups([], recording(100.5), aspect, timing).failure, 'offset')
})

test('only actual nearby samples qualify, excluding segment boundaries, long gaps and duplicate samples', () => {
  const points = [0, 8, 10, 20, 151, 160].map((t, i) => ({ ...sample(controls[0], t), segment: i < 2 ? 0 : 1 }))
  const times = { splits: [0, 8, 9, 10, 11, 15, 21, 150, 151, 161, 170] }
  assert.deepEqual(punchSamples(points, times, 0), [
    { visit: 1, index: 1 }, { visit: 3, index: 2 }, { visit: 8, index: 4 },
  ])
})

test('five shuffled circles become sufficient when compared only with timed punches', () => {
  const groups = [controls.slice(0, 5).reverse()]
  const track = recording(8)
  assert.equal(matchGpxGroups(groups, track, aspect).failure, 'circles')
  const { ties, punches } = matchGpxGroups(groups, track, aspect, { splits, visits })
  assert.equal(ties.length, 5)
  assert.equal(punches.offset, 8)
  assert.ok(fitScan(ties, aspect).errorM < .01)
  for (const [i, { u, v }] of ties.entries()) assert.deepEqual({ u, v }, coursePoints[punches.visits[i]])
})

test('incorrect order and timing must not silently fall back to an untimed match', () => {
  const track = recording(0)
  assert.equal(matchGpxGroups([controls], track, aspect).ties.length, 6)
  for (const [change, failure] of [
    [{ coursePoints: coursePoints.toReversed() }, 'punches'],
    [{ startOffsetSeconds: 20 }, 'punches'],
    [{ splits: [0, 70, 151, 210, 307, 380, 440, 505, 590] }, 'punches'],
    [{ visits: visits.slice(1) }, 'timing'],
    [{ splits: splits.with(2, splits[1]) }, 'timing'],
  ]) {
    assert.deepEqual(matchGpxGroups([controls], track, aspect, { ...timing, ...change }), { ties: [], failure })
  }
  const untimed = track.map(({ timeMs, ...p }) => p)
  assert.deepEqual(matchGpxGroups([controls], untimed, aspect, timing), { ties: [], failure: 'timestamps' })
})

test('repeating just three sites cannot establish four independent anchors', () => {
  const repeated = [...controls.slice(0, 3), ...controls.slice(0, 3)]
  const points = repeated.map((p, i) => sample(p, i * 30 + 30))
  const result = matchGpxGroups([], points, aspect, {
    coursePoints: [coursePoints[0], ...repeated, coursePoints.at(-1)],
    splits: [0, 30, 60, 90, 120, 150, 180, 210], startOffsetSeconds: -30,
  })
  assert.deepEqual(result, { ties: [], failure: 'punches' })
})

test('two clock shifts with equally good but spatially different alignments are ambiguous', () => {
  const track = [sample(controls[0], 0)]
  for (let i = 1; i < visits.length - 1; i++) {
    const point = coursePoints[visits[i]]
    track.push(sample(point, splits[i]), sample(point, splits[i] + 20, 80))
  }
  track.push(sample(controls[0], splits.at(-1) + 20))
  assert.deepEqual(matchGpxGroups([], track, aspect, timing), { ties: [], failure: 'ambiguous' })
})

test('multiple visits to four distinct sites still provide four independent anchors', () => {
  const repeated = [...controls.slice(0, 4), ...controls.slice(0, 4)]
  const points = repeated.map((p, i) => sample(p, i * 30 + 30))
  const result = matchGpxGroups([], points, aspect, {
    coursePoints: [coursePoints[0], ...repeated, coursePoints.at(-1)],
    splits: [0, 30, 60, 90, 120, 150, 180, 210, 240, 270], startOffsetSeconds: -30,
  })
  assert.equal(result.ties.length, 4)
  assert.equal(result.punches.count, 4)
})

test('a few early visits cannot confirm the rest of a missing course', () => {
  const track = recording(0).filter(p => p.timeMs <= sample(controls[0], 300).timeMs)
  assert.equal(matchGpxGroups([], track, aspect, { ...timing, startOffsetSeconds: 0 }).failure, 'punches')
})

test('a tighter full-track fit is kept if each anchor is within the punch window', () => {
  const track = [sample(controls[0], 0)]
  const times = [0, 30, 60, 90, 120, 150, 180, 210]
  controls.forEach((point, i) => {
    const time = times[i + 1]
    track.push(sample(point, time), sample(point, time + 1, i === 2 ? 6 : 0))
  })
  const route = matchGpxGroups([controls], track, aspect)
  const timed = matchGpxGroups([controls], track, aspect, { splits: times, startOffsetSeconds: 1 })
  assert.equal(timed.ties.length, 6)
  assert.deepEqual(timed.ties, route.ties)
  timed.ties.forEach(({ u, v }, i) => assert.deepEqual({ u, v }, controls[timed.punches.visits[i] - 1]))
})
