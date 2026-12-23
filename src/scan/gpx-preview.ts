import { parseGpx, type GpxPoint } from '../gpx.ts'
import { clock } from '../race.ts'
import { fitScan, projectGps } from './dem.ts'
import { projectTrack, type GpxMatch } from './gpx-fit.ts'
import { pageAt } from './registration.ts'
import type { Model, Tie } from './model.ts'

async function suggestTies(model: Model, points: GpxPoint[], aspect: number, signal: AbortSignal) {
  const { default: FitWorker } = await import('./gpx-fit.worker.ts?worker&inline')
  signal.throwIfAborted()
  const worker = new FitWorker()
  return new Promise<GpxMatch>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<GpxMatch>) => resolve(data)
    worker.onerror = worker.onmessageerror = reject
    signal.onabort = () => reject(signal.reason)
    const { width, height } = model.ground
    worker.postMessage({ course: model.course, width, height, points, aspect })
  }).finally(() => { signal.onabort = null; worker.terminate() })
}

export async function readTrack(file: File, model: Model, aspect: number, suggest: boolean, signal: AbortSignal) {
  if (file.size > 32 * 1024 ** 2) throw new Error('32 MB 이내의 GPX를 선택하세요.')
  const points = parseGpx(await file.text())
  if (points.some(p => Math.abs(p.lat) > 85)) throw new Error('보정용 GPX의 위도는 ±85° 이내여야 합니다.')
  const path = projectTrack(points)
  if (Math.hypot(path.width, path.height) < 1) throw new Error('서로 다른 위치가 기록된 GPX를 선택하세요.')
  let match: { ties: Tie[], failure?: GpxMatch['failure'] | 'worker' } = { ties: [] }
  if (suggest) {
    try {
      match = await suggestTies(model, points, aspect, signal)
    } catch {
      signal.throwIfAborted()
      match.failure = 'worker'
    }
  }
  return { name: file.name, points, path, ...match }
}

type Track = Awaited<ReturnType<typeof readTrack>>

function trace(points: GpxPoint[], position: (p: GpxPoint, index: number) => { x: number, y: number }) {
  const path = new Path2D()
  for (let i = 0; i < points.length; i++) {
    const { x, y } = position(points[i], i)
    const previous = points[i - 1], { segment, timeMs } = points[i]
    if (!previous || segment !== previous.segment || timeMs !== undefined && timeMs - previous.timeMs! > 120_000) {
      path.moveTo(x, y)
    }
    path.lineTo(x, y)
  }
  return path
}

function plot(ctx: CanvasRenderingContext2D, path: Path2D, width: number) {
  ctx.lineJoin = ctx.lineCap = 'round'
  ctx.lineWidth = width * 2
  ctx.strokeStyle = '#ffffffcc'
  ctx.stroke(path)
  ctx.lineWidth = width
  ctx.strokeStyle = '#0063c9'
  ctx.stroke(path)
}

export class GpxPreview {
  private positions: { x: number, y: number }[]
  private overview: Path2D
  private overlay?: Path2D
  private slider: HTMLInputElement
  private canvas: HTMLCanvasElement

  constructor(private root: ShadowRoot, readonly data: Track) {
    const { path, points, name } = data
    const slider = this.slider = root.querySelector<HTMLInputElement>('#track-position')!
    const canvas = this.canvas = root.querySelector<HTMLCanvasElement>('#track-plot')!
    root.getElementById('track-name')!.textContent = name
    const scale = Math.min((canvas.width - 36) / path.width, (canvas.height - 36) / path.height)
    this.positions = path.track.map(({ x, z }) => ({
      x: canvas.width / 2 + (x - path.left - path.width / 2) * scale,
      y: canvas.height / 2 + (z - path.top - path.height / 2) * scale,
    }))
    this.overview = trace(points, (_, i) => this.positions[i])
    slider.max = String(points.length - 1)
    slider.value = '0'
    slider.oninput = () => this.drawPicker()
    canvas.onclick = event => {
      const rect = canvas.getBoundingClientRect()
      const px = (event.clientX - rect.left) * canvas.width / rect.width
      const py = (event.clientY - rect.top) * canvas.height / rect.height
      let best = Infinity, selected = 0
      this.positions.forEach(({ x, y }, i) => {
        const d = (x - px) ** 2 + (y - py) ** 2
        if (d < best) { best = d; selected = i }
      })
      slider.value = String(selected)
      this.drawPicker()
    }
    this.drawPicker()
  }

  get point() { return this.data.points[this.slider.valueAsNumber] }

  private drawPicker() {
    const i = this.slider.valueAsNumber, points = this.data.points
    this.slider.style.setProperty('--pct', i / (points.length - 1) * 100 + '%')
    this.root.getElementById('track-label')!.textContent = this.point.timeMs === undefined
      ? (i + 1) + ' / ' + points.length : clock((this.point.timeMs - points[0].timeMs!) / 1000)
    const ctx = this.canvas.getContext('2d')!
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    plot(ctx, this.overview, 4)
    const { x, y } = this.positions[i]
    ctx.beginPath()
    ctx.arc(x, y, 10, 0, 2 * Math.PI)
    ctx.fillStyle = '#e55616'
    ctx.fill()
    ctx.strokeStyle = 'white'
    ctx.stroke()
  }

  update(fit: ReturnType<typeof fitScan> | undefined, model: Model) {
    this.overlay = fit && trace(this.data.points, ({ lat, lon }) => {
      const { x, z } = projectGps(fit.origin, lat, lon)
      const { u, v } = pageAt(fit.transform, x, z)
      return { x: u * model.widthM, y: v * model.heightM }
    })
  }

  render(ctx: CanvasRenderingContext2D, scale: number) {
    if (this.overlay) plot(ctx, this.overlay, 2 / scale)
  }

  close() {
    this.slider.oninput = this.canvas.onclick = null
    this.root.getElementById('track-name')!.textContent = ''
  }
}
