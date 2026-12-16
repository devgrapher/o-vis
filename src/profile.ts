import { clock, clamp, Race, shortClock } from './race.ts'

export class Profile {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private input: HTMLInputElement
  private popup: HTMLDivElement
  private curve = new Path2D()
  private fill = new Path2D()
  private width = 0
  private height = 0
  private compact = false
  private left = 38
  private floor = 0
  private min = 0
  private max = 0
  private preview?: number

  constructor(private race: Race, seek: (time: number) => void, getTime: () => number, root: ShadowRoot) {
    this.canvas = root.querySelector<HTMLCanvasElement>('#chart canvas')!
    this.ctx = this.canvas.getContext('2d')!
    this.input = root.querySelector<HTMLInputElement>('#seek')!
    this.popup = root.querySelector<HTMLDivElement>('#hover')!
    let low = Infinity, high = -Infinity
    for (const [, , alt] of race.data.track) {
      low = Math.min(low, alt)
      high = Math.max(high, alt)
    }
    const step = Math.max(1, 10 ** Math.floor(Math.log10(high - low) - .5))
    this.min = Math.floor(low / step) * step
    this.max = Math.ceil(high / step) * step
    if (this.min === this.max) { this.min--; this.max++ }
    this.input.max = String(race.duration)
    this.input.step = 'any'
    if (!race.hasAltitude) this.input.setAttribute('aria-label', '재생 위치 선택')
    this.input.oninput = () => seek(Number(this.input.value))
    this.input.onpointermove = event => {
      const rect = this.input.getBoundingClientRect()
      const fraction = clamp((event.clientX - rect.left) / rect.width, 0, 1)
      this.preview = this.race.duration * fraction
      const note = race.inGap(this.preview) ? 'GPS 기록 없음' :
        race.hasAltitude ? Math.round(race.at(this.preview).alt) + ' m' : ''
      this.popup.textContent = clock(this.preview) + (note ? '  ·  ' + note : '')
      this.popup.style.left = clamp(this.x(this.preview), 60, this.width - 60) + 'px'
      this.popup.hidden = false
      this.draw(getTime())
    }
    this.input.onpointerleave = () => {
      this.preview = undefined
      this.popup.hidden = true
      this.draw(getTime())
    }
    this.resize()
  }

  private x(time: number) {
    return this.left + time / this.race.duration * (this.width - this.left - 6)
  }

  private y(alt: number) {
    const top = this.compact ? 2 : 6
    return this.floor - (alt - this.min) / (this.max - this.min) * (this.floor - top)
  }

  resize() {
    this.width = this.canvas.clientWidth
    this.height = this.canvas.clientHeight
    this.compact = this.height < 40
    this.left = this.compact || !this.race.hasAltitude ? 6 : 42
    this.input.style.left = this.left + 'px'
    this.input.style.width = 'calc(100% - ' + (this.left + 6) + 'px)'
    this.floor = this.height - (this.compact ? 2 : 20)
    const scale = devicePixelRatio
    this.canvas.width = Math.round(this.width * scale)
    this.canvas.height = Math.round(this.height * scale)
    this.ctx.scale(scale, scale)
    this.curve = new Path2D()
    this.fill = new Path2D()
    const { times, track, breaks } = this.race.data
    let start = 0
    for (const end of [...breaks, track.length]) {
      this.fill.moveTo(this.x(times[start]), this.floor)
      for (let i = start; i < end; i++) {
        const x = this.x(times[i])
        const y = this.race.hasAltitude ? this.y(track[i][2]) : this.floor / 2
        if (i === start) this.curve.moveTo(x, y)
        else this.curve.lineTo(x, y)
        this.fill.lineTo(x, y)
      }
      this.fill.lineTo(this.x(times[end - 1]), this.floor)
      this.fill.closePath()
      start = end
    }
  }

  private drawAxes() {
    const ctx = this.ctx
    ctx.font = '520 10px Inter, sans-serif'
    ctx.fillStyle = '#697c73'
    ctx.textAlign = 'left'
    ctx.setLineDash([3, 4])
    const levels = [this.max, (this.min + this.max) / 2, this.min]
    for (const level of this.race.hasAltitude ? levels : []) {
      const y = this.y(level)
      ctx.fillText(level + ' m', 0, y + 3, this.left - 4)
      ctx.beginPath()
      ctx.moveTo(this.left, y)
      ctx.lineTo(this.width - 6, y)
      ctx.lineWidth = 1
      ctx.strokeStyle = '#d9e3db'
      ctx.stroke()
    }
    ctx.setLineDash([])
    const spacing = this.race.duration / Math.max(1, Math.floor((this.width - this.left) / 78))
    const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600].find(s => s >= spacing)
      ?? 3600 * Math.ceil(spacing / 3600)
    for (let t = 0; t < this.race.duration; t += step) {
      ctx.textAlign = !t ? 'left' : 'center'
      if (this.x(this.race.duration) - this.x(t) < 57) break
      ctx.fillText(shortClock(t), this.x(t), this.height - 3)
    }
    ctx.textAlign = 'right'
    ctx.fillText(shortClock(this.race.duration), this.width - 4, this.height - 3)
  }

  draw(time: number) {
    if (!this.width) return
    const ctx = this.ctx
    this.input.value = String(time)
    this.input.setAttribute('aria-valuetext', clock(time))
    ctx.clearRect(0, 0, this.width, this.height)
    if (!this.compact) this.drawAxes()
    const gradient = ctx.createLinearGradient(0, 0, 0, this.floor)
    gradient.addColorStop(0, '#83b799bb')
    gradient.addColorStop(1, '#b9d7bc42')
    ctx.fillStyle = gradient
    if (this.race.hasAltitude) ctx.fill(this.fill)
    ctx.strokeStyle = '#438166'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 1.7
    ctx.stroke(this.curve)
    const progress = this.x(time)
    ctx.save()
    ctx.beginPath()
    ctx.rect(this.left, 0, progress - this.left, this.floor)
    ctx.clip()
    ctx.fillStyle = '#24785455'
    if (this.race.hasAltitude) ctx.fill(this.fill)
    ctx.strokeStyle = '#0c5943'
    ctx.stroke(this.curve)
    ctx.restore()
    const marker = (t: number, color: string) => {
      ctx.beginPath()
      ctx.moveTo(this.x(t), 0)
      ctx.lineTo(this.x(t), this.floor + 1)
      ctx.lineWidth = 2
      ctx.strokeStyle = color
      ctx.stroke()
      if (this.race.inGap(t)) return
      ctx.beginPath()
      const y = this.race.hasAltitude ? this.y(this.race.at(t).alt) : this.floor / 2
      ctx.arc(this.x(t), y, this.compact ? 3 : 5, 0, 2 * Math.PI)
      ctx.fillStyle = color
      ctx.fill()
      ctx.strokeStyle = '#fff'
      ctx.stroke()
    }
    if (this.preview !== undefined) marker(this.preview, '#36795b')
    marker(time, '#ff5321')
  }
}
