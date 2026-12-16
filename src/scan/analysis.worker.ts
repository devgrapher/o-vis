import { buildTerrain } from '../builder.ts'
import type { Job, Response } from './model.ts'

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const model = await buildTerrain(data, progress => self.postMessage({ progress } satisfies Response))
    const buffers = [model.ground.data, model.heights, model.objects, model.contours, model.course]
    if (model.reference) buffers.push(model.reference)
    if (model.scanHeights) buffers.push(model.scanHeights)
    self.postMessage({ model } satisfies Response, { transfer: buffers.map(a => a.buffer) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '지도를 분석하지 못했습니다.' } satisfies Response)
  }
}
