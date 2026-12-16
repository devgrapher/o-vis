import { cropped, decode } from './input.ts'
import type { Race } from '../race'
import type { Job, Model, Response } from './model'
import { registerScan, sampleTransform, type Match, type Transform } from './registration.ts'
import { initial, type Project } from './setup.ts'

export type Options = {
  source: 'guided' | 'scan' | 'dem'
  exaggeration: number
  trees: boolean
  landmarks: boolean
  contours: boolean
  course: boolean
}

export type Workspace = {
  project: Project
  model: Model
  original: HTMLCanvasElement
  matches: Match[]
  options: Options
}

export type ReplayMap = Workspace & { transform: Transform }

export const defaults: Options = {
  source: 'guided', exaggeration: 1.5, trees: true, landmarks: true, contours: false, course: false,
}

export function selectedHeights(model: Model, source: Options['source']) {
  if (source === 'dem' && model.reference) return model.reference
  if (source === 'scan' && model.scanHeights) return model.scanHeights
  return model.heights
}

export function relativeHeights({ project, model, options }: Workspace) {
  return (!model.reference || options.source === 'scan') &&
    !project.settings.edits.some(edit => edit.kind === 'height')
}

function transformFor(project: Project, matches: Match[], race: Race['data']) {
  const { width, height } = project.scan.crop
  return project.scan.sample
    ? sampleTransform(race.mapToWorld)
    : registerScan(matches, race.controls, width / height).transform
}

export function forReplay(work: Workspace, race: Race['data']): ReplayMap {
  return { ...work, transform: transformFor(work.project, work.matches, race) }
}

export async function sampleProject() {
  const response = await fetch('./data/course.webp')
  if (!response.ok) throw new Error('도솔산 대회 지도를 불러오지 못했습니다.')
  const { scan, factor } = await decode(new File([await response.blob()], '도솔산.webp'), true)
  return initial(scan, factor)
}

export async function reconstruct(project: Project, race: Race, matches: Match[],
                                  progress: (label: string) => void, signal?: AbortSignal) {
  progress('지도 색상을 분석하는 중…')
  const { scan, settings } = project
  const raceGrid = !settings.dem && (scan.sample || matches.length)
    ? { transform: transformFor(project, matches, race.data), dem: race.heights } : undefined
  const preview = cropped(scan, 2048)
  const image = preview.getContext('2d')!.getImageData(0, 0, preview.width, preview.height)
  const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' })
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
    worker.postMessage({ ...settings, image, raceGrid } satisfies Job, [image.data.buffer])
  }).finally(() => {
    signal?.removeEventListener('abort', cancel)
    worker.terminate()
  })
  const original = scan.canvas.width === scan.crop.width && scan.canvas.height === scan.crop.height
    ? scan.canvas : cropped(scan, 6000)
  return { project, model, original }
}
