import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fromArrayBuffer, writeArrayBuffer } from 'geotiff'
import { fitScan, readDEM } from '../src/scan/dem.ts'

// 100 m in each direction on the equator.
const dx = 100 / 111319.49079327357
const dy = 100 / 110574.27582159436
const origin = { u: 0, v: 0, lon: 127, lat: 0 }
const right = { u: 1, v: 0, lon: 127 + dx, lat: 0 }
const fit = fitScan([origin, right], 1)
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} ≠ ${expected}`)

test('fits a metric scan rotated 90 degrees without flipping it', () => {
  const rotated = fitScan([origin, { ...right, u: 0, v: 1 }], 2)
  close(rotated.widthM, 200)
  close(rotated.heightM, 100)
  close(rotated.errorM, 0)
  close(rotated.locate(1, 1).lon, 127 + dx)
  close(rotated.locate(1, 1).lat, 2 * dy)
})

test('fits all control points and reports the residual in metres', () => {
  const noisy = fitScan([origin, right, { u: .5, v: 0, lon: 127 + dx * .5, lat: dy * .03 }], 1)
  close(noisy.errorM, Math.sqrt(2))
  close(noisy.locate(.5, 0).lat, dy * .01)
  assert.throws(() => fitScan([origin], 1), /2~6/)
  assert.throws(() => fitScan([origin, origin], 1), /떨어진/)
  assert.throws(() => fitScan([origin, { ...right, lat: NaN }], 1), /위도/)
  assert.throws(() => fitScan([origin, { ...right, lon: 129 }], 1), /크기/)
  assert.throws(() => fitScan([origin, right, { ...origin, u: .5, lat: dy }], 1), /오차/)
})

async function tile(options = {}) {
  const values = Float32Array.from({ length: 16 }, (_, i) => 10 + Math.floor(i / 4) * 20 + (i % 4) * 2)
  const buffer = writeArrayBuffer(values, {
    width: 4, height: 4, GeographicTypeGeoKey: 4326, GTRasterTypeGeoKey: 2,
    ModelPixelScale: [dx, dy, 0], ModelTiepoint: [1, 1, 0, 127, 0, 0],
    ...options,
  })
  return (await fromArrayBuffer(buffer)).getImage()
}

test('bilinear sampling handles nonzero tiepoints, pixel centres and area corners', async () => {
  const point = await tile()
  const area = await tile({ GTRasterTypeGeoKey: 1, ModelTiepoint: [0, 0, 0, 127 - dx * 1.5, dy * 1.5, 0] })
  for (const image of [point, area]) {
    const heights = await readDEM(image, fit, 3, 3)
    assert.deepEqual([...heights], [32, 33, 34, 42, 43, 44, 52, 53, 54])
  }
})

test('rejects unsupported CRS, units, missing samples and incomplete coverage', async () => {
  await assert.rejects(readDEM(await tile({ ProjectedCSTypeGeoKey: 3857 }), fit, 2, 2), /4326/)
  await assert.rejects(readDEM(await tile({ VerticalUnitsGeoKey: 9002 }), fit, 2, 2), /미터/)
  await assert.rejects(readDEM(await tile({ GDAL_NODATA: '34' }), fit, 2, 2), /유효하지/)
  await assert.rejects(readDEM(await tile({ ModelTiepoint: [1, 1, 0, 128, 0, 0] }), fit, 2, 2), /범위/)
})
