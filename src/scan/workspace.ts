import { cropped } from './input.ts'
import type { Job, Model, Response } from './model'
import type { Match } from './registration'
import type { Project } from './setup'
import { createMap, type Options, type ReplayMap } from '../map.ts'

export { defaults, selectedHeights, type Options } from '../map.ts'

export type Workspace = {
  project: Project
  model: Model
  original: HTMLCanvasElement
  matches: Match[]
  options: Options
}

export function forReplay({ project, model, original, options }: Workspace): ReplayMap {
  const { crop, name } = project.scan
  const map = createMap(model, {
    name, origin: project.origin, attribution: project.attribution, transform: project.transform,
    edits: project.settings.edits, aspect: crop.width / crop.height, options,
  })
  return { ...map, original, grid: project.grid }
}

export function buildJob(project: Project): Job {
  const { scan, settings, grid, transform } = project
  const preview = cropped(scan, 2048)
  const image = preview.getContext('2d')!.getImageData(0, 0, preview.width, preview.height)
  return { ...settings, image, transform, grid, aspect: scan.crop.width / scan.crop.height }
}

export async function reconstruct(project: Project, progress: (label: string) => void = () => {}, signal?: AbortSignal) {
  signal?.throwIfAborted()
  progress('지도 색상을 분석하는 중…')
  const { default: AnalysisWorker } = await import('./analysis.worker.ts?worker&inline')
  signal?.throwIfAborted()
  const job = buildJob(project)
  const worker = new AnalysisWorker()
  let cancel: () => void
  const model = await new Promise<Model>((resolve, reject) => {
    cancel = () => reject(new DOMException('분석을 취소했습니다.', 'AbortError'))
    signal?.addEventListener('abort', cancel)
    worker.onerror = () => reject(new Error('지도 분석을 완료하지 못했습니다. 파일을 확인하고 다시 시도하세요.'))
    worker.onmessage = ({ data }: MessageEvent<Response>) => {
      if ('progress' in data) progress(data.progress)
      else if ('error' in data) reject(new Error(data.error))
      else resolve(data.model)
    }
    worker.postMessage(job, [job.image.data.buffer])
  }).finally(() => {
    signal?.removeEventListener('abort', cancel)
    worker.terminate()
  })
  const { scan } = project
  const original = scan.canvas.width === scan.crop.width && scan.canvas.height === scan.crop.height
    ? scan.canvas : cropped(scan, 6000)
  return { project, model, original }
}
