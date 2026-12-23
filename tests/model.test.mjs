import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { Mesh, MeshBasicMaterial, OrthographicCamera, Raycaster, Vector3 } from 'three'
import { traceContours } from '../src/scan/contours.ts'
import { reviewContours } from '../src/scan/contour-review.ts'
import { courseCircles } from '../src/scan/course-circles.ts'
import { matchGpx } from '../src/scan/gpx-fit.ts'
import { fitScan } from '../src/scan/dem.ts'
import { isolines } from '../src/scan/isolines.ts'
import { adjustHeights, extent, heightAt, raceDimensions, sampleRaceGrid } from '../src/scan/model.ts'
import { buildTerrain } from '../src/builder.ts'
import { initial } from '../src/scan/setup.ts'
import { features, surface } from '../src/scan/terrain.ts'
import { sampleGrid, sampleTransform } from '../demo/geometry.ts'
import { replaySurface } from '../src/scan/replay-surface.ts'
import { createMap, defaults, pageAt, selectedHeights } from '../src/map.ts'
import { Director } from '../src/camera.ts'
import { Race } from '../src/race.ts'

const close = (actual, expected, tolerance = .001) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`)

test('new scans use discipline presets or the supplied scale to calculate dimensions in metres', () => {
  const scan = { crop: { x: 30, y: 20, width: 600, height: 300 }, dpi: 300 }
  for (const [scale, ratio, interval] of [
    ['sprint', 4000, 2.5], ['forest', 7500, 5], [undefined, 10000, 5], [4000, 4000, 5],
  ]) {
    const project = initial(scan, 1.5, scale)
    assert.equal(project.ratio, ratio)
    assert.equal(project.settings.interval, interval)
    close(project.settings.widthM, 3 * .0254 * ratio)
    close(project.settings.heightM, 1.5 * .0254 * ratio)
  }
})

test('rotated manual registration samples east and south in metres on the local race DEM', () => {
  const dem = Uint16Array.from({ length: 481 ** 2 }, (_, i) => 1000 + i % 481 + 10 * Math.floor(i / 481))
  const transform = [0, -100, 30, 200, 0, -100]
  assert.deepEqual(raceDimensions(transform), { widthM: 200, heightM: 100 })
  const reference = sampleRaceGrid(transform, sampleGrid(dem), 3, 3)
  close(reference[0], 354.3)
  close(reference[2], 374.3)
  close(reference[4], 363.8)
  close(reference[8], 373.3)
})

test('race DEM includes the exact boundary but skips pages with even one corner outside', () => {
  const dem = sampleGrid(new Uint16Array(481 ** 2).fill(800))
  const full = [4800, 0, -2400, 0, 4800, -2400]
  assert.deepEqual([...sampleRaceGrid(full, dem, 2, 2)], [80, 80, 80, 80])
  // Top left and bottom right fit, the top right corner exceeds the eastern edge.
  const partial = [100, -100, 2350, 100, 100, -100]
  assert.equal(sampleRaceGrid(partial, dem, 10, 10), undefined)
  assert.throws(() => sampleRaceGrid(full, sampleGrid(new Uint16Array(1)), 2, 2), /크기/)
})

test('printed heights take precedence over the base and inversion at sub-grid locations', () => {
  const base = Float32Array.from({ length: 20 * 30 }, (_, i) => 478 + i % 20)
  const anchors = [
    { kind: 'height', point: { u: .21, v: .057 }, meters: 203.1 },
    { kind: 'height', point: { u: .728, v: .619 }, meters: 160 },
    { kind: 'height', point: { u: 1, v: 1 }, meters: 149 },
  ]
  for (const invert of [true, false]) {
    const grid = adjustHeights(base, 20, 30, .67, invert, anchors)
    for (const a of anchors) close(heightAt(grid, 20, 30, a.point.u, a.point.v), a.meters)
    const single = adjustHeights(base, 20, 30, .67, invert, anchors.slice(0, 1))
    close(single[19] - single[0], invert ? -19 : 19)
  }
  assert.equal(base[0], 478)
})

test('zero exaggeration flattens the editor and replay including the surrounding DEM', () => {
  const heights = Float32Array.of(50, 80, 90, 60)
  const model = {
    cols: 2, rows: 2, widthM: 100, heightM: 80, heights,
    ground: { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) },
  }
  const { grid, y, floor } = surface(model, heights, 0)
  assert.ok(y.every(n => n === 0))
  assert.ok(floor < 0)
  const position = grid.getAttribute('position')
  for (let i = 0; i < position.count; i++) close(position.getY(i), 0)
  const dem = { cols: 2, rows: 2, widthM: 200, heightM: 160, unitM: 1, data: Float32Array.of(10, 20, 30, 40) }
  const { transform } = createMap(model, { name: 'Sprint' })
  const replay = replaySurface(model, heights, transform, dem, 0, true)
  assert.ok(replay.positions.every((n, i) => i % 3 !== 1 || n === 0))
  close(replay.terrain(-50, -40), 0)
  close(replay.terrain(90, 60), 0)
  assert.deepEqual([...heights], [50, 80, 90, 60])
})

test('Dosolsan scan, elevation and course align on the same visible mesh under rotation and zoom', async t => {
  const scan = await loadImage('public/data/course.webp')
  const ctx = createCanvas(1024, 2048).getContext('2d')
  ctx.drawImage(scan, 0, 0, 1024, 2048)
  const image = ctx.getImageData(0, 0, 1024, 2048)
  const race = JSON.parse(readFileSync('public/data/race.json', 'utf8'))
  const file = readFileSync('public/data/height.bin')
  const raw = new Uint16Array(file.buffer, file.byteOffset, file.byteLength / 2)
  const transform = sampleTransform(race.mapToWorld)
  const dem = sampleGrid(raw)
  const toPage = (x, z) => pageAt(transform, x, z)
  const crop = { x: 0, y: 0, width: scan.width, height: scan.height }
  const { settings } = initial({ crop, dpi: 518 }, 1, 7500)
  assert.equal(settings.sensitivity, 'auto')
  const model = await buildTerrain({ ...settings, image, transform, grid: dem })
  assert.ok(model.sensitivity >= 0 && model.sensitivity <= 1)
  await t.test('GPX registration uses only overprinted circles and track samples, even without the start', () => {
    const circles = courseCircles(model.course, image.width, image.height)
    const controls = race.controls.slice(1, -1)
    assert.equal(circles.length, controls.length)
    for (const [x, z] of controls) {
      const { u, v } = toPage(x, z)
      assert.ok(circles.some(p => Math.hypot((p.u - u) * image.width, (p.v - v) * image.height) < 2),
        `missing control near (${u}, ${v})`)
    }
    // Undo the sample's local conversion from scripts/prepare.py. The fit
    // receives neither the official splits nor the known control positions.
    const points = race.track.map(([x, z]) => ({ lat: 36.3173 - z / 110970, lon: 127.3635 + x / 89800, segment: 0 }))
    const triangle = toPage(...race.controls[0])
    assert.ok(circles.every(p => Math.hypot(p.u - triangle.u, p.v - triangle.v) > .02))
    for (const run of [points, points.slice(200)]) {
      const ties = matchGpx(circles, run, .5)
      assert.equal(ties.length, 6)
      const fit = fitScan(ties, .5)
      close(fit.heightM, 6000 * .0254 * 7500 / 518, 30)
      for (const [x, z] of race.controls.slice(1)) {
        const { u, v } = toPage(x, z)
        const { lat, lon } = fit.locate(u, v)
        assert.ok(Math.hypot((lon - 127.3635) * 89800 - x, (lat - 36.3173) * -110970 - z) < 10)
      }
    }
    assert.deepEqual(matchGpx(circles, points.slice(0, 200), .5), [])
  })
  const { reference, widthM, heightM, cols, rows, heights, scanHeights, coverage, objects } = model
  assert.equal(cols, 222)
  assert.equal(rows, 446)
  close(widthM, 1104, 1)
  close(heightM, 2227, 1)
  close(heightAt(reference, cols, rows, .2, .34), 197, 2)
  close(heightAt(reference, cols, rows, .75, .9), 61, 2)
  assert.ok(coverage > .04 && coverage < .3)
  assert.ok(heights.every(Number.isFinite))
  assert.ok(scanHeights.every(Number.isFinite))
  const { min, max } = extent(heights)
  assert.ok(max - min > 80 && max - min < 350)
  assert.ok(extent(scanHeights).max > 60)
  const { grid, y } = surface(model, heights, 1.5)
  const { trees, landmarks } = features(model, y)
  const count = (group) => group.children.reduce((sum, item) => sum + item.count, 0)
  assert.ok(count(trees) > 10000 && count(landmarks) > 30)
  const mesh = new Mesh(grid, new MeshBasicMaterial())
  const camera = new OrthographicCamera(-1400, 1400, 900, -900, 1, 12000)
  const ray = new Raycaster()
  const { u, v } = toPage(...race.controls[11])
  close(u, 291.07 / 750)
  close(v, 834.79 / 1500)
  const point = new Vector3((u - .5) * widthM, heightAt(y, cols, rows, u, v), (v - .5) * heightM)
  for (const yaw of [0, 1.17, -1.88]) {
    camera.position.setFromSphericalCoords(6500, .5, yaw).add(point)
    camera.lookAt(point)
    camera.zoom = yaw === 0 ? 1 : 6
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    ray.setFromCamera(point.clone().project(camera), camera)
    const hit = ray.intersectObject(mesh)[0]
    close(hit.uv.x, u)
    close(1 - hit.uv.y, v)
    close(hit.point.y, point.y)
  }
  t.diagnostic(`Scan ink ${(coverage * 100).toFixed(2)}%, scan-only range ${extent(scanHeights).max.toFixed(1)} m, guided ${min.toFixed(1)}–${max.toFixed(1)} m, ${grid.index.count / 3} triangles, ${objects.length / 6} objects`)

  await t.test('Dosolsan rejects building fringes and paving but retains contours through the same streets', () => {
    // Pixel coordinates on the 1024 × 2048 analysis image, independent of trace numbering.
    const ink = (x, y) => model.contours[y * image.width + x] !== 0
    const count = (x, y, w, h) => {
      let n = 0
      for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (ink(i, j)) n++
      return n
    }
    assert.equal(count(858, 1539, 24, 11), 0, 'yellow fringe along the southeastern building outline')
    assert.ok(count(220, 1158, 17, 6) <= 3, 'western driveway above the crossing')
    assert.ok(count(219, 1175, 15, 12) <= 3, 'western driveway below the crossing')
    assert.equal(count(951, 753, 5, 5), 0, 'eastern road')
    assert.equal(count(803, 1673, 4, 15), 0, 'narrow lane between houses')
    const crossings = [
      [220, 1165], [224, 1167], [227, 1168], [233, 1170], [236, 1170],
      [946, 761], [949, 762], [952, 762],
      [824, 513], [842, 526], [850, 548], [852, 564], // across a grey building
      [777, 1805], [792, 1801], [803, 1799], // green strip between buildings
    ]
    for (const [x, y] of crossings) assert.ok(ink(x, y), `missing contour at ${x}, ${y}`)
  })

  await t.test('long contour traces stay level across the whole Dosolsan mesh', () => {
    const lines = traceContours(model.contours, image.width, image.height, 9).filter(line => line.length >= 40)
    const count = lines.reduce((sum, line) => sum + line.length, 0)
    assert.ok(count > 60_000, 'check coverage as well as height error')
    for (const [grid, tolerance] of [[scanHeights, .6], [heights, .5]]) {
      let squared = 0
      for (const line of lines) {
        const values = line.map(i => heightAt(grid, cols, rows,
          (i % image.width + .5) / image.width, (Math.floor(i / image.width) + .5) / image.height))
        const mean = values.reduce((sum, h) => sum + h, 0) / values.length
        for (const h of values) squared += (h - mean) ** 2
      }
      const rms = Math.sqrt(squared / count)
      assert.ok(rms < tolerance, `within-contour RMS ${rms} m across ${lines.length} lines`)
    }
  })

  await t.test('the contour inspector and reverse overlay measure the same unexaggerated Dosolsan mesh', () => {
    const original = heights.slice()
    const { lines, datum } = reviewContours(model, heights, 5)
    assert.ok(lines.length > 1000)
    assert.ok(datum >= 0 && datum < 5)
    const at = p => heightAt(heights, cols, rows, (p % image.width + .5) / image.width,
      (Math.floor(p / image.width) + .5) / image.height)
    for (const line of lines) {
      close(at(line.maxPixel) - at(line.minPixel), line.spread)
      assert.ok(line.mean >= line.min - .0001 && line.mean <= line.max + .0001)
      assert.ok(line.neighbours.every(i => lines[i] && lines[i] !== line))
    }
    const segments = isolines(heights, cols, rows, 5, datum)
    assert.ok(segments.length > 10000)
    for (let i = 0; i < segments.length; i += 4) {
      const u = (segments[i] + segments[i + 2]) / 2, v = (segments[i + 1] + segments[i + 3]) / 2
      const level = (heightAt(heights, cols, rows, u, v) - datum) / 5
      close(level, Math.round(level))
    }
    assert.deepEqual(heights, original)
  })

  await t.test('Dosolsan keeps the western spur and the descent from control 13 to 14', () => {
    // On the 3000 × 6000 course image, A and B share an index contour.
    // From B to D there are ten 5 m intervals down the adjacent slope.
    const at = (grid, x) => heightAt(grid, cols, rows, x / 3000, 2843 / 6000)
    for (const grid of [scanHeights, heights]) close(at(grid, 356), at(grid, 420), .5)
    const drop = grid => at(grid, 420) - at(grid, 610)
    assert.ok(drop(heights) > drop(reference) + 10)
    close(drop(heights), 50, 1)

    const punch = n => {
      const [x, z, altitude] = race.track[race.splits[n]]
      const { u, v } = toPage(x, z)
      return heightAt(heights, cols, rows, u, v) - altitude
    }
    close(punch(13) - punch(14), 0, 5)
  })

  await t.test('both contour modes preserve the final climb into control 14', () => {
    const at = (grid, time) => {
      const [x, z] = race.track[time]
      const { u, v } = toPage(x, z)
      return heightAt(grid, cols, rows, u, v)
    }
    const end = race.splits[14]
    for (const grid of [scanHeights, heights]) close(at(grid, end) - at(grid, end - 24), 5, 2.5)
  })

  await t.test('the full replay follows the selected scan at every timed GPS sample and course symbol', () => {
    const route = race.track.slice(0, race.splits.at(-1) + 1)
    assert.equal(route.length, 4207)
    assert.equal(race.controls.length, 17)
    // Timing starts before the triangle. Only subsequent punches correspond
    // to the printed control centres and the double finish circle.
    for (let i = 1; i < race.controls.length; i++) {
      const [x, z] = race.controls[i]
      const [px, pz] = route[race.splits[i]]
      assert.ok(Math.hypot(x - px, z - pz) < 10, `GPS offset at control ${i}`)
    }
    // Independent symbol centres measured on the 750 × 1500 print.
    for (const [control, east, south] of [[2, 345.21, 145.31], [13, 232.36, 1013.5]]) {
      const p = toPage(...race.controls[control])
      close(p.u * 750, east, .01)
      close(p.v * 1500, south, .01)
    }
    for (const selected of [heights, scanHeights]) {
      const relative = selected === scanHeights
      const replay = replaySurface(model, selected, transform, dem, 1.5, relative, 60)
      let datum, maxChange = 0
      for (const [x, z] of [...route, ...race.controls]) {
        assert.ok(replay.inside(x, z), `Outside the scan at ${x}, ${z}`)
        const page = toPage(x, z)
        const expected = heightAt(selected, cols, rows, page.u, page.v)
        const actual = replay.terrain(x, z) / 1.5 + 60
        datum ??= relative ? actual - expected : 0
        close(actual, expected + datum)
        maxChange = Math.max(maxChange, Math.abs(actual - heightAt(reference, cols, rows, page.u, page.v)))
      }
      assert.ok(maxChange > 5, 'the replay must include scan relief along the route')
    }
  })

  await t.test('replay camera frames the course and follows the runner after changing the surface', () => {
    const results = JSON.parse(readFileSync('public/data/standings.json', 'utf8'))
    const event = new Race(race, results.controls)
    const director = new Director(event)
    const time = event.data.splits[11]
    const recorded = event.at(time)
    const rank = event.standingAt(time)
    const mapFor = (source, edits = []) => createMap(model, { name: '도솔산', transform, edits, options: { source } })
    assert.equal(event.nextControl(time), 12)
    assert.equal(defaults.source, 'guided')
    assert.equal(selectedHeights(model, defaults.source), heights)
    assert.equal(selectedHeights(model, 'scan'), scanHeights)
    assert.equal(selectedHeights(model, 'dem'), reference)
    const screen = (x, z) => new Vector3(x, event.terrain(x, z) + 2, z).project(director.camera)
    for (const source of ['guided', 'scan', 'dem']) {
      const map = mapFor(source)
      assert.equal(map.relative, source === 'scan')
      const surface = replaySurface(model, selectedHeights(model, source), map.transform, dem, 1.5, map.relative, 60)
      event.terrain = surface.terrain
      assert.deepEqual(event.at(time), recorded)
      assert.deepEqual(event.standingAt(time), rank)
      const leg = event.legVertices(12)
      for (let i = 0; i < leg.length; i += 3) close(leg[i + 1], event.terrain(leg[i], leg[i + 2]) + 2)
      for (const [w, h, top, bottom, right] of [
        [1440, 900, 100, 695, 1440], [390, 844, 146, 605, 335], [720, 375, 54, 255, 668],
      ]) {
        director.resize(w, h, top, bottom, right)
        director.reset('all')
        director.update(0, 0, true)
        const inFrame = (x, z) => {
          const p = screen(x, z)
          const px = (p.x + 1) * w / 2, py = (1 - p.y) * h / 2
          assert.ok(Math.abs(p.z) <= 1 && px > 0 && px < right && py > top && py < bottom,
            source + ' ' + w + '×' + h + ' projects to ' + px + ', ' + py)
        }
        for (const [x, z] of race.controls) inFrame(x, z)
        director.reset('follow')
        director.update(time, 0, true)
        inFrame(recorded.x, recorded.z)
        director.rotate(185, 30)
        director.magnify(.6, time)
        director.update(time, 0, true)
        inFrame(recorded.x, recorded.z)
      }
    }
    assert.equal(mapFor('scan', [{ kind: 'height', meters: 137, point: { u, v } }]).relative, false)
  })
})
