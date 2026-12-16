import { classifyCover, Cover, generateCover } from './scan/cover.ts'
import { fitScan, sampleDEM } from './scan/dem.ts'
import { recoverElevation } from './scan/elevation.ts'
import { adjustHeights, raceDimensions, sampleRaceGrid, type Job, type Model, type Point } from './scan/model.ts'

export { Cover }
export type { Edit, ElevationGrid, Job, Model, Point, Raster, Settings, Tie } from './scan/model.ts'
export type { Transform } from './scan/registration.ts'

function validate(job: Job) {
  const { image: { width, height, data }, interval, sensitivity, edits } = job
  if (![width, height].every(n => Number.isInteger(n) && n >= 2 && n <= 2048) ||
      data.length !== 4 * width * height) {
    throw new Error('분석용 지도의 RGBA 데이터와 크기(한 변 2~2048픽셀)를 확인하세요.')
  }
  const validSensitivity = sensitivity === 'auto' ||
    (typeof sensitivity === 'number' && sensitivity >= 0 && sensitivity <= 1)
  if (!(interval > 0 && interval <= 100) || !validSensitivity) {
    throw new Error('등고선 간격과 감도를 확인하세요.')
  }
  const inside = ({ u, v }: Point) => u >= 0 && u <= 1 && v >= 0 && v <= 1
  for (const edit of edits) {
    if (edit.kind === 'height' && (!inside(edit.point) || !Number.isFinite(edit.meters))) {
      throw new Error('기준 고도와 지점 위치를 확인하세요.')
    }
  }
}

// The browser worker and server-side jobs use exactly the same raster analysis.
// Heights are in metres. No rendering options, course or participant data are needed.
export async function buildTerrain(job: Job, progress: (status: string) => void = () => {}): Promise<Model> {
  validate(job)
  const { image, edits, interval, sensitivity, invert, grid } = job
  const { width, height, data } = image
  const aspect = job.aspect ?? width / height
  const points = edits.flatMap(edit => edit.kind === 'tie' ? [edit.point] : [])
  const fit = points.length || job.dem ? fitScan(points, aspect) : undefined
  const transform = job.transform ?? fit?.transform
  const { widthM, heightM } = transform ? raceDimensions(transform) : job
  if (!(Math.min(widthM, heightM) >= 10 && Math.max(widthM, heightM) <= 100_000)) {
    throw new Error('실제 지도 크기가 10m~100km 범위인지 확인하세요.')
  }
  const step = Math.max(Math.min(5, Math.max(widthM, heightM) / 220), widthM / 540, heightM / 540,
    widthM / (width - 1), heightM / (height - 1))
  const cols = 1 + Math.max(8, Math.round(widthM / step))
  const rows = 1 + Math.max(8, Math.round(heightM / step))
  let reference: Float32Array | undefined
  if (job.dem && fit) {
    progress('기준점으로 표고 자료를 맞추는 중')
    reference = await sampleDEM(job.dem, fit, cols, rows)
  } else if (grid) {
    progress('지도에 표고 자료를 맞추는 중')
    reference = sampleRaceGrid(transform ?? [widthM, 0, -widthM / 2, 0, heightM, -heightM / 2], grid, cols, rows)
  }

  progress(reference ? '표고를 참고해 등고선별 고도를 정하는 중' : '등고선에서 높낮이를 추정하는 중')
  const elevation = recoverElevation(data, width, height, cols, rows, interval, sensitivity, reference)
  const heights = adjustHeights(elevation.heights, cols, rows, widthM / heightM, invert, edits)
  const scanHeights = reference && adjustHeights(elevation.scanHeights, cols, rows, widthM / heightM, invert, edits)
  progress('식생과 지형지물을 배치하는 중')
  const classes = classifyCover(data, width, height)
  if (!classes.some(Boolean)) throw new Error('복원할 지도 영역이 없습니다. 원본의 투명 영역을 확인하세요.')
  const cover = generateCover(classes, width, height, widthM, heightM)
  const ground = { data: cover.ground, width, height }
  const course = new Uint8Array(width * height)
  for (let i = 0; i < course.length; i++) {
    const r = data[4 * i], g = data[4 * i + 1], b = data[4 * i + 2]
    // A purple stroke over green loses red contrast. Admit these faint
    // samples only when blue doesn't dominate, to keep waterways out.
    const purple = r > g + 28 || (r > g + 10 && b < r + 45)
    if (data[4 * i + 3] > 120 && purple && b > g + 12 && b > r * .53) {
      course[i] = Math.min(255, 3 * (r - g))
    }
  }
  return {
    widthM, heightM, cols, rows, reference, residual: fit?.errorM, heights, scanHeights, ground, objects: cover.objects,
    course, coverage: elevation.coverage, contours: elevation.contours, sensitivity: elevation.sensitivity,
  }
}
