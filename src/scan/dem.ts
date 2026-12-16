import type { GeoTIFFImage } from 'geotiff'
import type { Tie } from './model.ts'
import { worldAt, type Transform } from './registration.ts'

class DemError extends Error {}

export type GpsOrigin = { lat: number, lon: number }

// WGS84 metres per degree in a tangent plane centred on the map.
function unitsAt(latitude: number) {
  const rad = Math.PI / 180
  const e2 = 0.00669437999014
  const w = 1 - e2 * Math.sin(latitude * rad) ** 2
  const east = rad * 6378137 * Math.cos(latitude * rad) / Math.sqrt(w)
  const south = -rad * 6378137 * (1 - e2) / w ** 1.5
  return { east, south }
}

export function projectGps(origin: GpsOrigin, lat: number, lon: number) {
  const { east, south } = unitsAt(origin.lat)
  return { x: (lon - origin.lon) * east, z: (lat - origin.lat) * south }
}

// Fit one rotation and one scale in an east/south tangent plane, preserving
// the handedness of scan coordinates (u right and v down).
export function fitScan(points: Tie[], aspect: number) {
  if (points.length < 2 || points.length > 6 || !Number.isFinite(aspect) || aspect <= 0 ||
      points.some(({ u, v, lat, lon }) => ![u, v, lat, lon].every(Number.isFinite) ||
        u < 0 || u > 1 || v < 0 || v > 1 || Math.abs(lat) > 85 || Math.abs(lon) > 180)) {
    throw new DemError('지도에서 기준점 2~6곳을 선택하고 위도와 경도를 확인하세요.')
  }
  const mean = (key: keyof Tie) => points.reduce((sum, p) => sum + p[key], 0) / points.length
  const u0 = mean('u'), v0 = mean('v'), lat0 = mean('lat'), lon0 = mean('lon')
  const { east, south } = unitsAt(lat0)
  let dot = 0, cross = 0, spread = 0
  for (const { u, v, lat, lon } of points) {
    const x = (u - u0) * aspect, z = v - v0
    const dx = (lon - lon0) * east, dz = (lat - lat0) * south
    dot += x * dx + z * dz
    cross += x * dz - z * dx
    spread += x * x + z * z
  }
  if (spread < 1e-5) throw new DemError('지도에서 더 멀리 떨어진 기준점을 선택하세요.')
  const a = dot / spread, b = cross / spread
  const heightM = Math.hypot(a, b), widthM = heightM * aspect
  if (Math.min(widthM, heightM) < 10 || Math.max(widthM, heightM) > 100_000) {
    throw new DemError('계산한 지도 크기가 범위를 벗어났습니다. 기준점 위치와 좌표를 확인하세요.')
  }
  const transform: Transform = [
    a * aspect, -b, -a * aspect * u0 + b * v0,
    b * aspect, a, -b * aspect * u0 - a * v0,
  ]
  function locate(u: number, v: number) {
    const { x, z } = worldAt(transform, u, v)
    return { lon: lon0 + x / east, lat: lat0 + z / south }
  }
  let squared = 0
  for (const point of points) {
    const { lon, lat } = locate(point.u, point.v)
    squared += ((point.lon - lon) * east) ** 2 + ((point.lat - lat) * south) ** 2
  }
  const errorM = Math.sqrt(squared / points.length)
  if (errorM > Math.max(20, .05 * Math.hypot(widthM, heightM))) {
    throw new DemError('기준점 오차가 큽니다. 위도와 경도가 각 지점에 맞는지 확인하세요.')
  }
  return { locate, widthM, heightM, errorM, transform, origin: { lat: lat0, lon: lon0 } }
}

async function geoReference(image: GeoTIFFImage) {
  const keys = image.getGeoKeys()
  if (keys?.GeographicTypeGeoKey !== 4326 || keys.ProjectedCSTypeGeoKey ||
      (keys.GTModelTypeGeoKey ?? 2) !== 2 || (keys.GeogAngularUnitsGeoKey ?? 9102) !== 9102 ||
      ![1, 2].includes(keys.GTRasterTypeGeoKey ?? 1)) {
    throw new DemError('WGS84 위경도(EPSG:4326) 좌표가 있는 GeoTIFF를 선택하세요.')
  }
  const band = await image.getGDALMetadata(0)
  if (image.getSamplesPerPixel() !== 1 || (keys.VerticalUnitsGeoKey ?? 9001) !== 9001 ||
      Number(band?.SCALE ?? 1) !== 1 || Number(band?.OFFSET ?? 0) !== 0 ||
      !/^(m|metres?|meters?)$/i.test(String(band?.UNITTYPE ?? 'm'))) {
    throw new DemError('표고가 미터(m)로 기록된 단일 밴드 GeoTIFF를 선택하세요.')
  }
  const dir = image.getFileDirectory()
  const scale = dir.getValue('ModelPixelScale')
  const tie = dir.getValue('ModelTiepoint')
  const matrix = dir.getValue('ModelTransformation')
  let left: number, top: number, dx: number, dy: number
  if (tie?.length === 6 && scale && !matrix) {
    dx = scale[0]
    dy = scale[1]
    left = tie[3] - tie[0] * dx
    top = tie[4] + tie[1] * dy
  } else if (matrix?.length === 16 && !matrix[1] && !matrix[4] && !scale) {
    dx = matrix[0]
    dy = -matrix[5]
    left = matrix[3]
    top = matrix[7]
  } else {
    throw new DemError('회전 없이 북쪽이 위인 표고 자료를 선택하세요.')
  }
  if (![left, top, dx, dy].every(Number.isFinite) || dx <= 0 || dy <= 0 ||
      ((await dir.loadValue('Orientation')) ?? 1) !== 1) {
    throw new DemError('표고 자료의 좌표와 격자 방향을 확인하세요.')
  }
  // PixelIsArea locates the corner, PixelIsPoint locates the first sample.
  return { left, top, dx, dy, offset: keys.GTRasterTypeGeoKey === 2 ? 0 : .5 }
}

export async function readDEM(image: GeoTIFFImage, fit: ReturnType<typeof fitScan>, cols: number, rows: number) {
  if (![cols, rows].every(Number.isInteger) || Math.min(cols, rows) < 2 || cols * rows > 4_194_304) {
    throw new DemError('출력 표고 격자 크기를 확인하세요.')
  }
  const { left, top, dx, dy, offset } = await geoReference(image)
  function pixel(u: number, v: number) {
    const { lon, lat } = fit.locate(u, v)
    return { x: (lon - left) / dx - offset, y: (top - lat) / dy - offset }
  }
  const corners = [pixel(0, 0), pixel(1, 0), pixel(0, 1), pixel(1, 1)]
  const width = image.getWidth(), height = image.getHeight()
  const margin = offset + 1e-7
  if (corners.some(({ x, y }) => x < -margin || x > width - 1 + margin ||
      y < -margin || y > height - 1 + margin)) {
    throw new DemError('스캔 전체가 표고 자료 안에 들어와야 합니다. 기준점이나 파일 범위를 확인하세요.')
  }
  const xs = corners.map(p => p.x), ys = corners.map(p => p.y)
  const x0 = Math.max(0, Math.floor(Math.min(...xs))), y0 = Math.max(0, Math.floor(Math.min(...ys)))
  const x1 = Math.min(width, Math.ceil(Math.max(...xs)) + 1), y1 = Math.min(height, Math.ceil(Math.max(...ys)) + 1)
  // Strips may extend well beyond the requested window.
  const tw = image.getTileWidth(), th = image.getTileHeight()
  const tiles = (Math.ceil(x1 / tw) - Math.floor(x0 / tw)) * (Math.ceil(y1 / th) - Math.floor(y0 / th))
  if (!(tiles > 0) || tiles > 65_536 || tiles * tw * th * image.getBytesPerPixel() > 96 * 1024 ** 2) {
    throw new DemError('표고 자료가 너무 큽니다. 지도 주변만 자르거나 해상도를 낮춰 주세요.')
  }
  const [data] = await image.readRasters({ window: [x0, y0, x1, y1], samples: [0] })
  const noData = image.getGDALNoData()
  const missing = noData !== null && data instanceof Float32Array ? Math.fround(noData) : noData
  function sample(x: number, y: number) {
    const value = data[(y - y0) * (x1 - x0) + x - x0]
    if (value === missing || !Number.isFinite(value) || value < -1000 || value > 9000) {
      throw new DemError('지도 안에 표고가 없거나 유효하지 않은 지점이 있습니다.')
    }
    return value
  }
  function clamp(p: number, size: number) {
    if (Math.abs(p - Math.round(p)) < 1e-7) return Math.round(p)
    return Math.min(size - 1, Math.max(0, p))
  }
  const heights = new Float32Array(cols * rows)
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const p = pixel(i / (cols - 1), j / (rows - 1))
      const x = clamp(p.x, width), y = clamp(p.y, height)
      const l = Math.floor(x), r = Math.ceil(x), t = Math.floor(y), b = Math.ceil(y)
      const fx = x - l, fy = y - t
      heights[j * cols + i] = (sample(l, t) * (1 - fx) + sample(r, t) * fx) * (1 - fy)
        + (sample(l, b) * (1 - fx) + sample(r, b) * fx) * fy
    }
  }
  return heights
}

export async function sampleDEM(file: File, fit: ReturnType<typeof fitScan>, cols: number, rows: number) {
  try {
    const { fromBlob, fromArrayBuffer } = await import('geotiff')
    // GeoTIFF's Blob reader uses FileReader, which is unavailable in Node.
    const source = typeof FileReader === 'undefined'
      ? await fromArrayBuffer(await file.arrayBuffer()) : await fromBlob(file)
    return await readDEM(await source.getImage(), fit, cols, rows)
  } catch (error) {
    if (error instanceof DemError) throw error
    throw new DemError('표고 파일을 읽을 수 없습니다. GeoTIFF 형식과 압축 방식을 확인하세요.')
  }
}
