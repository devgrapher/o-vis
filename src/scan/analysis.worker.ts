import { adjustHeights, paint, raceDimensions, sampleRaceGrid } from './model'
import type { Job, Model, Response } from './model'
import { classifyCover, generateCover } from './cover'
import { recoverElevation } from './elevation'
import { fitScan, sampleDEM } from './dem'

const progress = (progress: string) => self.postMessage({ progress } satisfies Response)

async function analyze(job: Job): Promise<Model> {
  const { image, edits, sample, interval, sensitivity, invert, raceGrid } = job
  const { width, height, data } = image
  const points = edits.flatMap(edit => edit.kind === 'tie' ? [edit.point] : [])
  const { widthM, heightM } = job.dem ? fitScan(points, width / height)
    : raceGrid ? raceDimensions(raceGrid.transform) : job
  const step = Math.max(Math.min(5, Math.max(widthM, heightM) / 220), widthM / 540, heightM / 540,
    widthM / (width - 1), heightM / (height - 1))
  const cols = 1 + Math.max(8, Math.round(widthM / step))
  const rows = 1 + Math.max(8, Math.round(heightM / step))
  let reference: Float32Array | undefined
  let residual: number | undefined
  if (job.dem) {
    progress('기준점으로 표고 자료를 맞추는 중')
    const result = await sampleDEM(job.dem, points, cols, rows, width / height)
    reference = result.heights
    residual = result.errorM
  } else if (raceGrid) {
    progress('도솔산 표고 자료를 맞추는 중')
    reference = sampleRaceGrid(raceGrid.transform, raceGrid.dem, cols, rows)
  }
  if (sample && !reference) throw new Error('도솔산 표고 자료를 지도에 맞추지 못했습니다.')

  progress('등고선에서 높낮이를 추정하는 중')
  const elevation = recoverElevation(data, width, height, cols, rows, interval, sensitivity, reference)
  const heights = adjustHeights(elevation.heights, cols, rows, widthM / heightM, invert, edits)
  const scanHeights = reference && adjustHeights(elevation.scanHeights, cols, rows, widthM / heightM, invert, edits)
  progress('식생과 지형지물을 배치하는 중')
  const classes = classifyCover(data, width, height)
  paint(classes, width, height, edits)
  if (!classes.some(Boolean)) throw new Error('복원할 지도 영역이 없습니다. 투명 영역이나 보정 내역을 확인하세요.')
  const cover = generateCover(classes, width, height, widthM, heightM)
  const ground = new ImageData(cover.ground as Uint8ClampedArray<ArrayBuffer>, width, height)
  const course = new Uint8Array(width * height)
  for (let i = 0; i < course.length; i++) {
    const r = data[4 * i], g = data[4 * i + 1], b = data[4 * i + 2]
    if (data[4 * i + 3] > 120 && r > g + 28 && b > g + 12 && b > r * .53) {
      course[i] = Math.min(255, 3 * (r - g))
    }
  }
  return {
    widthM, heightM, cols, rows, reference, residual, heights, scanHeights, ground, objects: cover.objects,
    course, coverage: elevation.coverage, contours: elevation.contours,
  }
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const model = await analyze(data)
    const buffers = [model.ground.data, model.heights, model.objects, model.contours, model.course]
    if (model.reference) buffers.push(model.reference)
    if (model.scanHeights) buffers.push(model.scanHeights)
    self.postMessage({ model } satisfies Response, { transfer: buffers.map(a => a.buffer) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '지도를 분석하지 못했습니다.' } satisfies Response)
  }
}
