import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyElevation, automaticDEM, copyTile, elevationFile, tileWindow } from '../src/scan/auto-dem.ts'
import { fitScan, sampleDEM } from '../src/scan/dem.ts'

const edits = [
  { kind: 'tie', point: { u: 0, v: 0, lon: -.002, lat: .002 } },
  { kind: 'tie', point: { u: 1, v: 0, lon: .002, lat: .002 } },
]
const fit = fitScan(edits.map(e => e.point), 1)

test('Terrarium samples on four tile edges form a seamless WGS84 file with north up', async () => {
  const area = tileWindow(fit)
  assert.equal(area.zoom, 13)
  assert.equal(area.tiles.length, 4)
  const heights = new Float32Array(area.width * area.height)
  const pixels = new Uint8ClampedArray(256 * 256 * 4)
  // Each quadrant has a distinct elevation. Include a fractional, below-sea-level one.
  for (const { x, y } of area.tiles) {
    const altitude = (x - 4096) * 10 + (y - 4096) * 20 + 29.5
    for (let p = 0; p < pixels.length; p += 4) {
      pixels[p] = 128 + Math.floor(altitude / 256)
      pixels[p + 1] = Math.floor(altitude + 256) % 256
      pixels[p + 2] = 128
      pixels[p + 3] = 255
    }
    copyTile(area, heights, x, y, pixels)
  }
  const file = await elevationFile(area, heights)
  const samples = await sampleDEM(file, fit, 3, 3)
  assert.deepEqual([...samples.slice(0, 3)], [-.5, 4.5, 9.5])
  assert.deepEqual([...samples.slice(-3)], [19.5, 24.5, 29.5])
  pixels.fill(0)
  assert.throws(() => copyTile(area, heights, 4096, 4096, pixels), /Invalid/)
  await assert.rejects(elevationFile(area, heights.fill(0)), /No relief/)
})

test('rotated high-latitude sheets are sampled by latitude, with bounded tile requests', async () => {
  const rotated = fitScan([{ u: 0, v: 0, lat: 68.4, lon: 17 }, { u: 1, v: 0, lat: 68.9, lon: 18 }], 1.3)
  const area = tileWindow(rotated)
  assert.ok(area.tiles.length <= 16 && area.zoom < 13)
  const { width, height, top, world } = area
  const terrain = Float32Array.from({ length: width * height }, (_, i) => Math.floor(i / width))
  const file = await elevationFile(area, terrain)
  const heights = await sampleDEM(file, rotated, 5, 5)
  heights.forEach((h, i) => {
    const { lat } = rotated.locate((i % 5) / 4, Math.floor(i / 5) / 4)
    const y = Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))
    assert.ok(Math.abs(h - ((1 - y / Math.PI) * world / 2 - .5 - top)) < .001)
  })
  assert.throws(() => tileWindow({ locate: () => ({ lon: 0, lat: 86 }) }), /범위/)
})

test('manual, opt-out, unregistered and prealigned maps never fetch. Only unchanged ties reuse a download', async () => {
  const file = new File([], 'terrain.tif')
  const previous = {
    scan: { crop: { width: 100, height: 100 } }, settings: { edits, dem: file },
    attribution: 'Map · Mapzen', autoDEM: { mapAttribution: 'Map' },
  }
  const signal = AbortSignal.abort()
  const apply = (settings, enabled = true, project = previous) =>
    applyElevation(project, settings, enabled, signal, () => {})
  const off = await apply({ edits }, false)
  assert.equal(off.settings.dem, undefined)
  assert.equal(off.attribution, 'Map')
  assert.equal(off.autoDEM, false)
  const manual = new File([], 'manual.tif')
  assert.equal((await apply({ edits, dem: manual })).settings.dem, manual)
  assert.equal((await apply({ edits: [] })).settings.dem, undefined)
  assert.equal((await apply({ edits }, true, { ...previous, grid: {} })).settings.dem, undefined)
  const corrected = await apply({ edits: [...edits, { kind: 'height', meters: 40 }] })
  assert.equal(corrected.settings.dem, file)
  assert.ok(corrected.attribution.startsWith('Map · Mapzen'))
  const changed = [edits[0], { kind: 'tie', point: { ...edits[1].point, lon: .004 } }]
  await assert.rejects(apply({ edits: changed }), { name: 'AbortError' })
})

test('a missing tile fails the whole download and cancels the remaining requests', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options })
    return new Response(null, { status: 404 })
  })
  await assert.rejects(automaticDEM(fit, new AbortController().signal), /자동 표고/)
  assert.equal(requests.length, 4)
  for (const { url, options } of requests) {
    assert.match(url, /^https:\/\/elevation-tiles-prod\.s3\.amazonaws\.com\/terrarium\/13\/409[56]\/409[56]\.png$/)
    assert.ok(options.signal.aborted)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
  }
})
