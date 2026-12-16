import type { ContourReview, ReviewedContour } from './contour-review'
import { isolines } from './isolines'
import { mapped, type Model, type Point } from './model'
import type { ScanView } from './view'

export type Status = ReviewedContour['status']
export type ReviewMode = 'spread' | 'reverse' | 'original'
export const colour = { good: '#03894b', warn: '#f4b400', bad: '#df303b', uncertain: '#2265e6' }
export const reverseColour = '#0069bc'

// The flat camera is orthographic. Cache paths in right/down paper metres
// so zoom changes line width on the map but keeps it legible on screen.
export class ReviewOverlay {
  private paths = { good: new Path2D(), warn: new Path2D(), bad: new Path2D(), uncertain: new Path2D() }
  private reverse?: { path: Path2D, datum: number, visible: boolean }
  private dx: number
  private dz: number

  constructor(private model: Model, private heights: Float32Array, private interval: number, private review: ContourReview) {
    this.dx = model.widthM / model.ground.width
    this.dz = model.heightM / model.ground.height
    for (const line of review.lines) this.trace(line, this.paths[line.status])
  }

  private x(p: number) { return (p % this.model.ground.width + .5) * this.dx }
  private z(p: number) { return (Math.floor(p / this.model.ground.width) + .5) * this.dz }

  private trace({ pixels }: ReviewedContour, path: Path2D) {
    path.moveTo(this.x(pixels[0]), this.z(pixels[0]))
    for (let i = 1; i < pixels.length; i++) path.lineTo(this.x(pixels[i]), this.z(pixels[i]))
  }

  compare(datum: number) {
    if (this.reverse?.datum === datum) return this.reverse.visible
    const { cols, rows, widthM, heightM } = this.model
    const segments = isolines(this.heights, cols, rows, this.interval, datum)
    const path = new Path2D()
    let visible = false
    for (let i = 0; i < segments.length; i += 4) {
      const u = segments[i], v = segments[i + 1], s = segments[i + 2], t = segments[i + 3]
      const c = Math.min(cols - 2, Math.floor((u + s) * .5 * (cols - 1)))
      const r = Math.min(rows - 2, Math.floor((v + t) * .5 * (rows - 1)))
      if (!mapped(this.model, c, r)) continue
      visible = true
      path.moveTo(u * widthM, v * heightM)
      path.lineTo(s * widthM, t * heightM)
    }
    this.reverse = { path, datum, visible }
    return visible
  }

  nearest({ u, v }: Point, scale: number, indices: number[]) {
    const x = u * this.model.widthM, z = v * this.model.heightM
    let best = (10 / scale) ** 2, id = -1
    for (const index of indices) {
      const { pixels } = this.review.lines[index]
      let a = this.x(pixels[0]), b = this.z(pixels[0])
      for (let i = 1; i < pixels.length; i++) {
        const dx = this.x(pixels[i]) - a, dz = this.z(pixels[i]) - b
        const t = Math.max(0, Math.min(1, ((x - a) * dx + (z - b) * dz) / (dx * dx + dz * dz)))
        const d = (x - a - dx * t) ** 2 + (z - b - dz * t) ** 2
        if (d < best) { best = d; id = index }
        a += dx
        b += dz
      }
    }
    return id
  }

  focus(view: ScanView, line: ReviewedContour) {
    let left = Infinity, top = Infinity, right = 0, bottom = 0
    for (const p of line.pixels) {
      left = Math.min(left, this.x(p))
      right = Math.max(right, this.x(p))
      top = Math.min(top, this.z(p))
      bottom = Math.max(bottom, this.z(p))
    }
    const { widthM, heightM } = this.model
    view.focusPaper((left + right) / (2 * widthM), (top + bottom) / (2 * heightM),
      Math.max(64 * this.dx, right - left), Math.max(64 * this.dz, bottom - top))
  }

  render(ctx: CanvasRenderingContext2D, view: ScanView, scale: number, mode: ReviewMode, filter: Status | undefined, selected: number) {
    if (mode === 'original' || !this.review.lines.length) return
    const origin = view.project({ u: 0, v: 0 })
    ctx.save()
    ctx.translate(origin.x, origin.y)
    ctx.scale(scale, scale)
    ctx.lineCap = ctx.lineJoin = 'round'
    function stroke(path: Path2D, color: string, width: number) {
      ctx.strokeStyle = color
      ctx.lineWidth = width / scale
      ctx.stroke(path)
    }

    const line = this.review.lines[selected]
    const width = Math.min(3, Math.max(.85, 1.25 * this.dx * scale))
    if (mode === 'reverse' && this.reverse) {
      stroke(this.reverse.path, '#ffffffaa', width + 1.2)
      stroke(this.reverse.path, reverseColour, width)
    } else {
      ctx.globalAlpha = line ? .45 : .94
      for (const key of Object.keys(this.paths) as Status[]) {
        if (!filter || key === filter) stroke(this.paths[key], colour[key], filter ? Math.max(2, width) : width)
      }
      ctx.globalAlpha = 1
    }

    if (line) {
      const path = new Path2D()
      this.trace(line, path)
      if (mode === 'spread') {
        stroke(path, '#122f2c', 8)
        stroke(path, '#fff', 6)
        stroke(path, colour[line.status], 3.5)
      } else {
        ctx.setLineDash([5 / scale, 4 / scale])
        stroke(path, '#bf340d', 2.5)
        ctx.setLineDash([])
      }
      const { minPixel, maxPixel } = line
      const showLabels = Math.hypot(this.x(minPixel) - this.x(maxPixel), this.z(minPixel) - this.z(maxPixel)) * scale > 54
      for (const [p, label] of [[minPixel, '최저'], [maxPixel, '최고']] as const) {
        const x = this.x(p), z = this.z(p)
        ctx.beginPath()
        ctx.arc(x, z, 4 / scale, 0, 2 * Math.PI)
        ctx.fillStyle = '#172e2b'
        ctx.fill()
        ctx.lineWidth = 2 / scale
        ctx.strokeStyle = 'white'
        ctx.stroke()
        if (!showLabels || mode === 'reverse') continue
        ctx.font = 'bold ' + 12 / scale + 'px Pretendard, sans-serif'
        ctx.lineWidth = 4 / scale
        ctx.strokeText(label, x + 7 / scale, z - 6 / scale)
        ctx.fillText(label, x + 7 / scale, z - 6 / scale)
      }
    }
    ctx.restore()
  }
}
