import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Race, coursePoints, legVertices, shortClock } from '../src/race.ts'
import { raceFromPoints } from '../src/gpx.ts'
import { Director } from '../src/camera.ts'

const epoch = Date.parse('2025-02-10T06:00:00Z')
const project = (lat, lon) => ({ x: 10 * lon, z: -10 * lat })
const points = [
  { lat: 2, lon: 1, timeMs: epoch, elevation: -5, segment: 0 },
  { lat: 1, lon: 1, timeMs: epoch + 2500, elevation: 0, segment: 0 },
  { lat: 1, lon: 3, timeMs: epoch + 6500, elevation: 8, segment: 0 },
]

test('irregular GPX samples use elapsed time and real distance without official results', () => {
  const race = raceFromPoints(points, project)
  assert.equal(race.duration, 6.5)
  assert.equal(race.timed, true)
  assert.equal(race.hasAltitude, true)
  assert.deepEqual(race.data.splits, [0, 6.5])
  assert.deepEqual(race.data.controls, [[10, -20], [30, -10]])
  assert.deepEqual(race.data.times, [0, 2.5, 6.5])
  assert.equal(race.data.ascent, 13)
  assert.equal(race.segment(-1), 0)
  assert.equal(race.segment(2.5), 1)
  assert.equal(race.segment(20), 1)
  assert.deepEqual(race.at(-1), { x: 10, z: -20, alt: -5, distance: 0 })
  assert.deepEqual(race.at(4.5), { x: 20, z: -10, alt: 4, distance: 20 })
  assert.deepEqual(race.at(100), { x: 30, z: -10, alt: 8, distance: 30 })
  assert.equal(race.standingAt(1), null)
  assert.equal(race.standingAt(6.5), null)
  assert.equal(race.nextControl(6.5), -1)
})

test('start and official finish are interpolated between samples and do not change source points', () => {
  const race = raceFromPoints(points, project, {
    startTime: '2025-02-10T15:00:01+09:00',
    splits: [0, 1.5, 4.5],
    standings: [null, null, { overall: 7, split: 3 }],
  })
  assert.deepEqual(race.data.times, [0, 1.5, 4.5])
  assert.deepEqual(race.data.track, [[10, -16, -3], [10, -10, 0], [25, -10, 6]])
  assert.deepEqual(race.data.controls, [[10, -16], [10, -10], [25, -10]])
  assert.equal(race.data.distance, 21)
  assert.equal(race.data.ascent, 9)
  assert.equal(race.standingAt(1.5), null)
  assert.equal(race.standingAt(2), null)
  assert.equal(race.standingAt(4.5).rank, 7)
  assert.equal(points[0].timeMs, epoch)
  assert.equal(points[2].lon, 3)
})

test('disconnected segments and paused recordings add no false travel or climb', () => {
  const race = raceFromPoints([
    ...points,
    { lat: 2, lon: 5, timeMs: epoch + 7000, elevation: 60, segment: 1 },
    { lat: 1, lon: 8, timeMs: epoch + 130000, elevation: 600, segment: 1 },
    { lat: 1, lon: 9, timeMs: epoch + 131000, elevation: 601, segment: 1 },
  ], project, { startTime: '2025-02-10T06:00:02.5Z' })
  assert.deepEqual(race.data.breaks, [2, 3])
  assert.equal(race.inGap(4), false)
  assert.equal(race.inGap(4.25), true)
  assert.equal(race.inGap(4.5), false)
  assert.equal(race.inGap(25), true)
  assert.deepEqual(race.at(25), race.at(4.5))
  assert.equal(race.data.distance, 30)
  assert.equal(race.data.ascent, 9)
})

test('follow camera never blends positions or headings across a recording break', () => {
  const race = new Race({
    track: [[0, 0, 0], [0, 0, 0], [1000, 900, 0], [1000, 900, 0]],
    times: [0, 10, 11, 20], breaks: [2],
  })
  race.terrain = () => 0
  const camera = new Director(race)
  camera.resize(1000, 700, 50, 550, 940)
  camera.reset('follow')
  const before = camera.update(10, .016, true)
  assert.equal(before.target.x, 0)
  const after = camera.update(11, .016, false)
  assert.equal(after.target.x, 1000)
  assert.equal(after.target.z, 900)
  assert.equal(after.yaw, before.yaw)
})

test('oversized GPX data and out-of-range control distances cannot allocate unbounded geometry', () => {
  assert.throws(() => raceFromPoints(new Array(100_001).fill(points[0]), project), /10만/)
  const race = new Race({ track: [[0, 0, 0], [0, 10, 0]], controls: [[0, 0], [1e30, 0]] })
  race.terrain = () => 0
  assert.throws(() => race.legVertices(1), /미터 단위/)
})

test('untimed tracks can be shown without claiming measured timing or altitude', () => {
  const plain = points.map(({ lat, lon, segment }) => ({ lat, lon, segment }))
  const race = raceFromPoints(plain, project, { splits: [0, 100] })
  assert.equal(race.timed, false)
  assert.equal(race.hasAltitude, false)
  assert.deepEqual(race.data.times, [0, 1, 2])
  const fallback = raceFromPoints(plain, project, { altitude: (x, z) => x - z })
  assert.equal(fallback.hasAltitude, true)
  assert.equal(fallback.at(2).alt, 40)
})

test('missing heights interpolate by time without adding sea-level jumps', () => {
  const readings = points.map(p => ({ ...p }))
  delete readings[1].elevation
  const race = raceFromPoints(readings, project)
  assert.equal(race.at(2.5).alt, 0)
  delete readings[0].elevation
  const flat = raceFromPoints(readings, project)
  assert.equal(flat.at(0).alt, 8)
  assert.equal(flat.data.ascent, 0)
})

test('stationary and flat tracks, fractional splits, and long display times remain finite', () => {
  const race = new Race({
    track: [[1, 1, 2300], [1, 1, 2300]],
    splits: [0, .75, 1],
  }, [null, { overall: 2, split: 2, rivals: [[0, .5]] }])
  assert.equal(race.at(.3).distance, 0)
  assert.equal(race.standingAt(.5).rank, 2)
  assert.equal(race.standingAt(.75).official, true)
  assert.equal(shortClock(60), '01:00')
  assert.equal(shortClock(10 * 3600), '10:00:00')
})

test('bad coordinates, timestamps and out-of-bounds start or finish are rejected', () => {
  assert.throws(() => raceFromPoints([], project), /경로 지점/)
  assert.throws(() => raceFromPoints([...points, { lat: 91, lon: 0 }], project), /위도/)
  assert.throws(() => raceFromPoints([...points, { lat: 0, lon: 0 }], project), /시각/)
  assert.throws(() => raceFromPoints([points[1], points[0]], project), /순서/)
  assert.throws(() => raceFromPoints(points, project, { startTime: 'yesterday' }), /시간대/)
  assert.throws(() => raceFromPoints(points, project, { startTime: '2025-02-11T10:00:00Z' }), /범위/)
  assert.throws(() => raceFromPoints(points, project, { splits: [0, 3, 7] }), /구간 기록/)
  assert.throws(() => raceFromPoints(points, project, { splits: [0, 3, 2] }), /구간 기록/)
  assert.throws(() => raceFromPoints(points, project, { controls: [[0, 0]] }), /지점 좌표/)
  assert.throws(() => new Race({ track: [[0, 0, 0], [1, 2, 3]], times: [0, 0] }), /기록 시각/)
})

test('a missing punch never produces a shortcut or estimated rank, and the next timed leg resumes', () => {
  const race = new Race({
    track: [[0, 0, 0], [50, 0, 0]], times: [0, 50],
    splits: [0, 10, 30, 40, 50], controls: [[0, 0], [10, 0], [30, 0], [40, 0], [50, 0]],
  }, [
    null,
    { overall: 2, split: 2, rivals: [[0, 8], [0, 12]] },
    { overall: 2, split: 0, pointRivals: [28, 33] },
    { overall: 3, split: 2, rivals: [[28, 10], [33, 10]], pointRivals: [38, 39, 43] },
    { overall: 3, split: 3, rivals: [[38, 10], [39, 10], [43, 10]] },
  ], [0, 1, 3, 4, 5])
  assert.equal(race.nextControl(5), 1)
  assert.equal(race.standingAt(5).rank, 2)
  assert.equal(race.nextControl(10), null)
  assert.equal(race.standingAt(20), null)
  assert.deepEqual(race.legVertices(2), [])
  assert.deepEqual(race.standingAt(30), { official: true, rank: 2, ahead: 2, behind: 3 })
  assert.equal(race.nextControl(30), 4)
  assert.deepEqual(race.standingAt(35), { official: false, rank: 2, ahead: 2, behind: 3 })
  assert.deepEqual(race.standingAt(40), { official: true, rank: 3, ahead: 1, behind: 3 })
  assert.equal(race.nextControl(40), 5)
  assert.equal(race.nextControl(50), -1)
  assert.equal(race.standingAt(50).rank, 3)
  assert.deepEqual(coursePoints({}, race).map(p => p.visit), [0, 1, 3, 4, 5])
})

test('an absent leg suppresses interpolation even when rival legs or point-only results are supplied', () => {
  const data = { track: [[0, 0, 0], [60, 0, 0]], times: [0, 60], splits: [0, 20, 40, 60] }
  const withRival = { overall: 1, split: 1, rivals: [[0, 22]] }
  const race = new Race(data, [
    null, withRival, { ...withRival, split: 0, pointRivals: [43] }, { overall: 1, split: 1, pointRivals: [61] },
  ], [0, 2, 3, 4])
  assert.equal(race.standingAt(10), null)
  assert.equal(race.standingAt(20).behind, 2)
  assert.equal(race.standingAt(30), null)
  assert.equal(race.standingAt(40).behind, 3)
  assert.equal(race.standingAt(50), null)
  assert.equal(race.standingAt(60).behind, 1)
})

test('GPS cues show official comparisons only at punches, including after a missing visit', () => {
  const data = {
    track: [[0, 0, 0], [60, 0, 0]], times: [0, 60],
    splits: [0, 10, 30, 40, 60], resultSplits: [0, 20, 45, 55, 60],
  }
  const race = new Race(data, [
    null, { overall: 2, split: 2, rivals: [[0, 16], [0, 24]] },
    { overall: 2, split: 0, pointRivals: [42, 48] },
    { overall: 2, split: 2, rivals: [[42, 8], [48, 12]] },
    { overall: 2, split: 2, pointRivals: [54, 65] },
  ], [0, 1, 3, 4, 5])
  assert.equal(race.standingAt(5), null)
  assert.deepEqual(race.standingAt(10), { official: true, rank: 2, ahead: 4, behind: 4 })
  assert.equal(race.standingAt(20), null)
  assert.deepEqual(race.standingAt(30), { official: true, rank: 2, ahead: 3, behind: 3 })
  assert.equal(race.standingAt(35), null)
  assert.deepEqual(race.standingAt(40), { official: true, rank: 2, ahead: 5, behind: 5 })
  assert.equal(race.standingAt(55), null)
  assert.deepEqual(race.standingAt(60), { official: true, rank: 2, ahead: 6, behind: 5 })
  for (const resultSplits of [[0, 10, 60], [0, 10, 10, 30, 60]]) {
    assert.throws(() => new Race({ ...data, resultSplits }), /누적 기록/)
  }
})

test('mapped controls retain positions and repeated visits independently of recording and clock coverage', () => {
  const map = {
    transform: [0, -100, 30, 200, 0, -10],
    coursePoints: [{ u: 0, v: 0 }, { u: .5, v: .2 }, { u: .75, v: .4 }, { u: .5, v: .2 }, { u: 1, v: 1 }],
  }
  const course = coursePoints(map)
  assert.deepEqual(course.map(p => p.position), [[30, -10], [10, 90], [-10, 140], [10, 90], [-70, 190]])
  assert.ok(course.every(p => p.time === undefined))
  const line = legVertices(course[1].position, course[2].position, (x, z) => x + z)
  assert.deepEqual(line.slice(0, 3), [10, 102, 90])
  assert.deepEqual(line.slice(-3), [-10, 132, 140])
  const timed = raceFromPoints(points, project, { splits: [0, 1, 5, 6.5], visits: [0, 1, 3, 4] })
  const mapped = coursePoints(map, timed)
  assert.deepEqual(mapped.map(p => p.position), course.map(p => p.position))
  assert.deepEqual(mapped.map(p => p.time), [0, 1, undefined, 5, 6.5])
  for (const other of [
    raceFromPoints(points, project),
    raceFromPoints(points, project, { splits: [0, 1, 5, 6.5] }),
    raceFromPoints(points.map(p => ({ ...p, timeMs: undefined })), project, { visits: [0, 1, 3, 4] }),
  ]) assert.deepEqual(coursePoints(map, other), course)
})

test('visit numbering must match the timed splits and increase by whole numbers from start', () => {
  for (const visits of [[0, 2], [0, 1, 1], [1, 2, 3], [0, 1.5, 2], [0, 3, 2]]) {
    assert.throws(() => raceFromPoints(points, project, { splits: [0, 1, 6], visits }), /방문 순서/)
  }
})
