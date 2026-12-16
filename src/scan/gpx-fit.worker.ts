import { courseCircles } from './course-circles.ts'
import { matchGpx } from './gpx-fit.ts'
import type { GpxPoint } from '../gpx.ts'

type Request = { course: Uint8Array, width: number, height: number, points: GpxPoint[], aspect: number }

self.onmessage = ({ data }: MessageEvent<Request>) => {
  const { course, width, height, points, aspect } = data
  self.postMessage(matchGpx(courseCircles(course, width, height), points, aspect))
}
