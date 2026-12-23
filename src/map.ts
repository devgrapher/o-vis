import { fitScan } from './scan/dem.ts'
import type { Edit, ElevationGrid, Model, Point } from './scan/model.ts'
import type { Transform } from './scan/registration.ts'

export type MapDiscipline = 'sprint' | 'forest'

export interface Options {
  source: 'guided' | 'scan' | 'dem'
  /** Vertical display scale. Zero flattens the terrain while preserving measured heights. */
  exaggeration: number
  trees: boolean
  landmarks: boolean
  contours: boolean
  course: boolean
}

export const defaults: Options = {
  source: 'guided', exaggeration: 1.5, trees: true, landmarks: true, contours: false, course: false,
}

export interface Place {
  name: string
  x: number
  z: number
  kind?: 'peak' | 'river'
}

export interface MapSettings {
  name: string
  coursePoints?: Point[]
  attribution?: string
  transform?: Transform
  origin?: { lat: number, lon: number }
  aspect?: number
  edits?: Edit[]
  options?: Partial<Options>
}

// A published map has no source scan, processing inputs or participant data.
export interface TerrainMap {
  name: string
  /** Ordered page fractions: start triangle, each control visit, finish. */
  coursePoints?: Point[]
  attribution?: string
  origin?: MapSettings['origin']
  transform: Transform
  model: Model
  relative: boolean
  options: Options
}

export interface ReplayMap extends TerrainMap {
  original: HTMLCanvasElement
  // Optional surroundings for hosts that also have a regional DEM.
  grid?: ElevationGrid
  originHeightM?: number
  background?: HTMLCanvasElement
  /** East, south and size in metres, then species index (0–9). */
  trees?: Float32Array
}

export function selectedHeights(model: Model, source: Options['source']) {
  if (source === 'dem' && model.reference) return model.reference
  if (source === 'scan' && model.scanHeights) return model.scanHeights
  return model.heights
}

export function createMap(model: Model, settings: MapSettings): TerrainMap {
  const { widthM, heightM } = model
  const { name, attribution, edits = [] } = settings
  const ties = edits.flatMap(edit => edit.kind === 'tie' ? [edit.point] : [])
  const fit = !settings.transform && ties.length ? fitScan(ties, settings.aspect ?? widthM / heightM) : undefined
  const options = { ...defaults, ...settings.options }
  const relative = (!model.reference || options.source === 'scan') && !edits.some(edit => edit.kind === 'height')
  return {
    name, attribution, model, relative, options, coursePoints: settings.coursePoints,
    origin: fit?.origin ?? settings.origin,
    transform: settings.transform ?? fit?.transform ?? [widthM, 0, -widthM / 2, 0, heightM, -heightM / 2],
  }
}

export { pageAt, worldAt, registerScan } from './scan/registration.ts'
export { courseCircles } from './scan/course-circles.ts'
export { projectGps, fitScan } from './scan/dem.ts'
export type { Transform, Match } from './scan/registration.ts'
export type { Edit, ElevationGrid, Job, Model, Point, Raster, Settings, Tie } from './scan/model.ts'
export { heightAt } from './scan/model.ts'
