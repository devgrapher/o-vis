import { courseCircleGroups } from './course-circles.ts'
import { matchGpxGroups } from './gpx-fit.ts'
import type { GpxPoint } from '../gpx.ts'
import type { PunchTiming } from './punches.ts'

type Request = { course: Uint8Array, width: number, height: number, points: GpxPoint[], aspect: number, timing?: PunchTiming }

self.onmessage = ({ data }: MessageEvent<Request>) => {
  const { course, width, height, points, aspect, timing } = data
  const groups = timing?.coursePoints ? [] : courseCircleGroups(course, width, height)
  self.postMessage(matchGpxGroups(groups, points, aspect, timing))
}
