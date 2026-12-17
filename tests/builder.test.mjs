import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeArrayBuffer } from 'geotiff'
import { packMap, unpackMap } from '../src/archive.ts'
import { buildTerrain } from '../src/builder.ts'
import { raceFromPoints } from '../src/gpx.ts'
import { createMap } from '../src/map.ts'
import { mapSurface } from '../src/path.ts'
import { fitScan, projectGps } from '../src/scan/dem.ts'
import { heightAt } from '../src/scan/model.ts'
import { pageAt, worldAt } from '../src/scan/registration.ts'
import { replaySurface } from '../src/scan/replay-surface.ts'

const near = (actual, expected, tolerance = 1e-4) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`)
function job(options = {}) {
  const width = 96, height = 64
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  return {
    widthM: 150, heightM: 100, interval: 2, sensitivity: .5,
    invert: false, edits: [], image: { data, width, height }, ...options,
  }
}

// 100 m east and south at the equator.
const dx = 100 / 111319.49079327357
const dy = 100 / 110574.27582159436
const start = { lat: 0, lon: -30, u: 0, v: 0 }
const end = { ...start, lon: start.lon + dx, v: 1 }
const ties = [start, end].map(point => ({ kind: 'tie', point }))

test('course visits survive an archive round trip independently of runner data', async () => {
  const model = await buildTerrain(job())
  const paper = new Blob(['paper'], { type: 'image/png' })
  const a = { u: .2, v: .7 }, b = { u: .5, v: .4 }
  const points = [{ u: 0, v: 0 }, a, b, a, { u: 1, v: 1 }]
  const map = createMap(model, { name: 'Course', coursePoints: points })
  const saved = packMap({ ...map, coursePoints: points.map(p => ({ ...p, time: 27 })) }, paper)
  const restored = await unpackMap(saved)
  assert.deepEqual(restored.map.coursePoints, points)
  assert.deepEqual(restored.map.model.heights, model.heights)
  assert.equal(await restored.texture.text(), 'paper')
  const legacy = await unpackMap(packMap(createMap(model, { name: 'Legacy' }), paper))
  assert.equal(legacy.map.coursePoints, undefined)
  for (const bad of [[], [a, b], [a, a, b], [a, b, null], [a, b, { u: 1.1, v: 0 }],
                     [a, b, { u: NaN, v: 1 }], Array.from({ length: 257 }, (_, i) => i % 2 ? a : b)]) {
    assert.throws(() => packMap({ ...map, coursePoints: bad }, paper), /지도 파일/)
  }
  const bytes = new Uint8Array(await saved.arrayBuffer())
  const offset = Buffer.from(bytes).indexOf('"u":0.2')
  assert.ok(offset > 0)
  bytes[offset + 4] = '9'.charCodeAt(0)
  await assert.rejects(unpackMap(new Blob([bytes])), /지도 파일/)
})

test('the course mask keeps faint purple ink but rejects blue, neutral and transparent marks', async () => {
  const request = job({ sensitivity: 'auto' })
  request.image.data.set([
    152, 68, 156, 255,
    115, 100, 121, 255,
    115, 100, 195, 255,
    115, 115, 115, 255,
    152, 68, 156, 0,
  ])
  const model = await buildTerrain(request)
  assert.deepEqual([...model.course.slice(0, 5)].map(Boolean), [true, true, false, false, false])
})

test('the same WGS84 fit calibrates a rotated map and GPX independently of any elevation file', async () => {
  const request = job({ widthM: 310, heightM: 200, edits: ties, aspect: 1.55 })
  const model = await buildTerrain(request)
  near(model.heightM, 100)
  near(model.widthM, 155)
  near(model.residual, 0)
  assert.equal(model.reference, undefined)
  const fit = fitScan([start, end], request.aspect)
  const surface = replaySurface(model, model.heights, fit.transform, undefined, 1.7, true)
  assert.equal(surface.positions.length, model.cols * model.rows * 3)
  assert.equal(surface.indices.length, (model.cols - 1) * (model.rows - 1) * 6)
  assert.ok(surface.positions.every(Number.isFinite))
  for (const [u, v] of [[0, 0], [1, 1], [.2, .8], [.61, .37]]) {
    const { x, z } = projectGps(fit.origin, 1.55 * u * dy, start.lon + v * dx)
    near(x, (v - .5) * 100)
    near(z, -155 * u)
    near(pageAt(fit.transform, x, z).u, u)
    near(pageAt(fit.transform, x, z).v, v)
    assert.ok(surface.inside(x, z))
    near(surface.terrain(x, z), 0)
  }
})

test('a headless build preserves contours, corrections and masked cells on a scan-only replay', async () => {
  const edits = [
    { kind: 'height', point: { u: .4, v: .6 }, meters: 1048 },
  ]
  const request = job({ edits })
  const { data, width, height } = request.image
  for (let x = 10; x < width; x += 12) {
    for (let y = 0; y < height; y++) data.set([160, 90, 45, 255], 4 * (x + y * width))
  }
  // A transparent cutout at (u, v) = (.15, .55) stays outside the replay surface.
  for (let y = 30; y < 40; y++) {
    for (let x = 9; x < 20; x++) data[4 * (x + y * width) + 3] = 0
  }
  const original = data.slice()
  const steps = []
  const map = await buildTerrain(request, step => steps.push(step))
  assert.ok(steps.length >= 2)
  assert.ok(map.coverage > 0)
  assert.deepEqual(data, original)
  assert.deepEqual(map, await buildTerrain(request))
  const transform = [150, 0, -75, 0, 100, -50]
  const surface = replaySurface(map, map.heights, transform, undefined, 2, false)
  assert.equal(surface.inside(-52.5, 5), false)
  assert.ok(surface.indices.length < (map.cols - 1) * (map.rows - 1) * 6)
  near(surface.terrain(-15, 10) / 2 + surface.originHeightM, 1048, .001)
  for (const [u, v] of [[.37, .41], [.87, .39], [1, 1]]) {
    const { x, z } = worldAt(transform, u, v)
    near(surface.terrain(x, z) / 2 + surface.originHeightM, heightAt(map.heights, map.cols, map.rows, u, v))
  }
})

test('explicit transforms, non-square grids, negative heights and custom DEM units remain in metres', async () => {
  const grid = {
    cols: 4, rows: 3, widthM: 300, heightM: 100, unitM: .25,
    data: Float32Array.from({ length: 12 }, (_, i) => i * 4 - 100),
  }
  const transform = [300, 0, -150, 0, 100, -50]
  const map = await buildTerrain(job({ transform, grid }))
  assert.equal(map.widthM, grid.widthM)
  assert.equal(map.heightM, grid.heightM)
  assert.equal(map.reference[0], -25)
  assert.equal(map.reference.at(-1), -14)
  assert.equal(map.coverage, 0)
  assert.ok(map.heights.every(h => h === -19.5))
  const surface = replaySurface(map, map.reference, transform, grid, 3, false, -20)
  near(surface.terrain(-150, -50), -15)
  near(surface.terrain(150, 50), 18)
  near(surface.terrain(0, 0), 1.5)
  assert.deepEqual([...surface.uv.slice(-2)], [1, 0])
  await assert.rejects(buildTerrain(job({ grid: { ...grid, unitM: 0 } })), /표고/)
})

test('a server job can read an optional WGS84 GeoTIFF without browser globals', async () => {
  const buffer = writeArrayBuffer(new Float32Array(6 * 6).fill(200), {
    width: 6, height: 6, GeographicTypeGeoKey: 4326, GTRasterTypeGeoKey: 2,
    ModelPixelScale: [dx, dy, 0], ModelTiepoint: [1, 3, 0, start.lon, start.lat, 0],
  })
  const model = await buildTerrain(job({ edits: ties, dem: new File([buffer], 'map.tif') }))
  assert.ok(model.reference.every(h => h === 200))
  assert.ok(model.heights.every(h => h === 200))
})

test('a headless job rejects malformed source pixels, dimensions and registrations', async () => {
  for (const sensitivity of [-.1, 1.1, NaN, null, '0.5', 'automatic']) {
    await assert.rejects(buildTerrain(job({ sensitivity })), /감도/)
  }
  await assert.rejects(buildTerrain(job({ widthM: NaN })), /크기/)
  await assert.rejects(buildTerrain(job({ interval: 0 })), /간격/)
  await assert.rejects(buildTerrain(job({ image: { width: 100, height: 100, data: new Uint8ClampedArray(4) } })), /RGBA/)
  await assert.rejects(buildTerrain(job({ transform: [150, 0, 0, 0, -100, 0] })), /기준점/)
  await assert.rejects(buildTerrain(job({ edits: ties.slice(0, 1) })), /2~6/)
})

async function published() {
  const { createCanvas } = await import('@napi-rs/canvas')
  const page = createCanvas(96, 64)
  const ctx = page.getContext('2d')
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, page.width, page.height)
  ctx.fillStyle = '#a05a2d'
  ctx.fillRect(48, 0, 1, page.height)
  const image = ctx.getImageData(0, 0, page.width, page.height)
  const texture = new Blob([page.toBuffer('image/png')], { type: 'image/png' })
  const grid = {
    cols: 2, rows: 2, widthM: 300, heightM: 400, unitM: 1,
    data: Float32Array.from([810, 810, 850, 850]),
  }
  const model = await buildTerrain(job({ image, edits: ties, grid }))
  const map = createMap(model, { name: '경기장 🗺', edits: ties, options: { source: 'dem', exaggeration: 2.5 } })
  return { map, texture, archive: packMap(map, texture) }
}

test('one saved terrain preserves its selected height layer, paper texture and registration across independent GPX replays', async () => {
  const { map: built, texture, archive } = await published()
  const { map, texture: paper } = await unpackMap(archive)
  assert.equal(map.name, built.name)
  assert.deepEqual(map.options, built.options)
  assert.deepEqual(map.model.heights, built.model.reference)
  assert.deepEqual(map.model.ground, built.model.ground)
  assert.deepEqual(map.model.objects, built.model.objects)
  assert.deepEqual(map.model.contours, built.model.contours)
  assert.deepEqual(map.model.course, built.model.course)
  assert.equal(paper.type, texture.type)
  assert.deepEqual(await paper.arrayBuffer(), await texture.arrayBuffer())
  const surface = replaySurface(map.model, map.model.heights, map.transform, undefined, map.options.exaggeration, map.relative)
  const project = (lat, lon) => projectGps(map.origin, lat, lon)
  for (const [u, v] of [[.7, .35], [.15, .8]]) {
    const race = raceFromPoints([
      { lat: 0, lon: start.lon, segment: 0, timeMs: 0 },
      { lat: u * 1.5 * dy, lon: start.lon + v * dx, segment: 0, timeMs: 3750 },
    ], project)
    const { x, z } = race.at(3.75)
    assert.ok(surface.inside(x, z))
    near(pageAt(map.transform, x, z).u, u)
    near(pageAt(map.transform, x, z).v, v)
    near(surface.terrain(x, z) / map.options.exaggeration + surface.originHeightM, 830 - 15 * u)
  }
})

test('archives preserve a host-supplied transform and WGS84 origin without reference points', async () => {
  const { map: built, texture } = await published()
  const origin = { lat: 36.22, lon: 129.45 }
  const transform = [0, 100, -17, -150, 0, 65]
  const map = createMap(built.model, { name: '회전 지도', origin, transform })
  const restored = await unpackMap(packMap(map, texture))
  assert.deepEqual(restored.map.origin, origin)
  assert.deepEqual(restored.map.transform, transform)
  assert.deepEqual(restored.map.model.heights, built.model.heights)
  const { x, z } = projectGps(restored.map.origin, origin.lat, origin.lon)
  const { u, v } = pageAt(restored.map.transform, x, z)
  near(u, 65 / 150)
  near(v, .17)
})

test('a flat replay archive retains its selected relief and contour mask', async () => {
  const { map: built, texture } = await published()
  const flat = createMap(built.model, { name: 'Sprint', edits: ties, options: { source: 'dem', exaggeration: 0 } })
  const { map } = await unpackMap(packMap(flat, texture))
  assert.equal(map.options.exaggeration, 0)
  assert.deepEqual(map.model.heights, built.model.reference)
  assert.deepEqual(map.model.contours, built.model.contours)
  const replay = mapSurface(map)
  assert.ok(replay.positions.every((n, i) => i % 3 !== 1 || n === 0))
  const { x, z } = worldAt(map.transform, .2, .75)
  near(replay.terrain(x, z), 0)
  map.options.exaggeration = 1
  near(mapSurface(map).terrain(x, z), 4.5)
})

test('packing rejects invalid metadata, payload arrays and empty textures', async () => {
  const { map, texture } = await published()
  for (const exaggeration of [-.1, NaN, Infinity, 11]) {
    assert.throws(() => packMap({ ...map, options: { ...map.options, exaggeration } }, texture), /지도/)
  }
  assert.throws(() => packMap({ ...map, transform: [1, 0, 0, 0, -1, 0] }, texture), /지도/)
  assert.throws(() => packMap({ ...map, name: '한'.repeat(22000) }, texture), /지도/)
  assert.throws(() => packMap({ ...map, origin: { lat: 0, lon: 190 } }, texture), /지도/)
  assert.throws(() => packMap(map, new Blob([], { type: 'image/png' })), /지도/)
  const pack = changes => packMap({ ...map, model: { ...map.model, ...changes } }, texture)
  assert.throws(() => pack({ course: new Uint8Array(1) }), /지도/)
  assert.throws(() => pack({ objects: new Float32Array([.5, .5, 12, 1, 7, 0]) }), /지도/)
  assert.throws(() => pack({ objects: new Float32Array([.5, .5, Infinity, 1, 1, 0]) }), /지도/)
  const reference = map.model.reference.slice()
  reference[0] = NaN
  assert.throws(() => pack({ reference }), /지도/)
})

test('malformed archives and partially truncated images fail before rendering', async () => {
  const { archive, texture } = await published()
  const buffer = await archive.arrayBuffer()
  const view = new DataView(buffer)
  const length = view.getUint32(0, true)
  const start = 4 + Math.ceil(length / 4) * 4
  const json = await archive.slice(4, 4 + length).text()
  const corrupt = text => new Blob([archive.slice(0, 4), text, archive.slice(4 + length)])
  assert.equal(JSON.parse(json).textureBytes, texture.size)
  await assert.rejects(unpackMap(archive.slice(0, archive.size - 1)), /지도/)
  await assert.rejects(unpackMap(new Blob([archive, 'x'])), /지도/)
  await assert.rejects(unpackMap(archive.slice(0, start + 8)), /지도/)
  await assert.rejects(unpackMap(corrupt(json.replace('"version":1', '"version":9'))), /지도/)
  await assert.rejects(unpackMap(corrupt(json.replace('"width":96', '"width":-1'))), /지도/)
  view.setFloat32(start, NaN, true)
  await assert.rejects(unpackMap(new Blob([buffer])), /지도/)
  view.setUint32(0, 0xffffffff, true)
  await assert.rejects(unpackMap(new Blob([buffer])), /지도/)
})
