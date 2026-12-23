import { courseCircleGroups } from './course-circles.ts'
import { matchGpxGroups } from './gpx-fit.ts'
import type { GpxPoint } from '../gpx.ts'

type Request = { course: Uint8Array, width: number, height: number, points: GpxPoint[], aspect: number }

self.onmessage = ({ data }: MessageEvent<Request>) => {
  const { course, width, height, points, aspect } = data
  self.postMessage(matchGpxGroups(courseCircleGroups(course, width, height), points, aspect))
}
