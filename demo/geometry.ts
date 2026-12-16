import { type ElevationGrid } from '../src/scan/model.ts'
import { type Transform } from '../src/scan/registration.ts'

export function sampleTransform([a, b, c, d, e, f]: number[]): Transform {
  return [a * 750, b * 1500, c, d * 750, e * 1500, f]
}

export function sampleGrid(data: Uint16Array): ElevationGrid {
  return { data, widthM: 4800, heightM: 4800, cols: 481, rows: 481, unitM: .1 }
}
