import { clock, clamp, Race } from './race'

export class Profile {
  private canvas = document.querySelector<HTMLCanvasElement>('#chart canvas')!
  private ctx = this.canvas.getContext('2d')!
  private input = document.querySelector<HTMLInputElement>('#seek')!
  private popup = document.querySelector<HTMLDivElement>('#hover')!
  private curve = new Path2D()
  private fill = new Path2D()
  private width = 0
  private height = 0
  private compact = false
  private left = 38
  private floor = 0
  private preview?: number

  constructor(private race: Race, seek: (time: number) => void, getTime: () => number) {
    this.input.max = String(race.duration)
    this.input.oninput = () => seek(Number(this.input.value))
    this.input.onpointermove = event => {
      const rect = this.input.getBoundingClientRect()
      const fraction = clamp((event.clientX - rect.left) / rect.width, 0, 1)
      this.preview = this.race.duration * fraction
      const alt = race.at(this.preview).alt
      this.popup.textContent = clock(this.preview) + '  ·  ' + Math.round(alt) + ' m'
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
    return this.floor - (alt - 50) / 150 * (this.floor - top)
  }

  resize() {
    this.width = this.canvas.clientWidth
    this.height = this.canvas.clientHeight
    this.compact = this.height < 40
    this.left = this.compact ? 6 : 38
    this.floor = this.height - (this.compact ? 2 : 20)
    const scale = devicePixelRatio
    this.canvas.width = Math.round(this.width * scale)
    this.canvas.height = Math.round(this.height * scale)
    this.ctx.scale(scale, scale)
    this.curve = new Path2D()
    for (let i = 0; i <= this.race.duration; i += 3) {
      this.curve.lineTo(this.x(i), this.y(this.race.data.track[i][2]))
    }
    this.fill = new Path2D(this.curve)
    this.fill.lineTo(this.x(this.race.duration), this.floor)
    this.fill.lineTo(this.left, this.floor)
    this.fill.closePath()
  }

  private drawAxes() {
    const ctx = this.ctx
    ctx.font = '520 10px Inter, sans-serif'
    ctx.fillStyle = '#697c73'
    ctx.textAlign = 'left'
    ctx.setLineDash([3, 4])
    for (const level of [200, 125, 50]) {
      const y = this.y(level)
      ctx.fillText(level + ' m', 0, y + 3)
      ctx.beginPath()
      ctx.moveTo(this.left, y)
      ctx.lineTo(this.width - 6, y)
      ctx.lineWidth = 1
      ctx.strokeStyle = '#d9e3db'
      ctx.stroke()
    }
    ctx.setLineDash([])
    const step = this.width < 520 ? 1200 : 600
    for (let t = 0; t < this.race.duration - 30; t += step) {
      ctx.textAlign = !t ? 'left' : 'center'
      if (t && this.x(this.race.duration) - this.x(t) < 57) break
      ctx.fillText(clock(t).slice(t < 3600 ? 3 : 1), this.x(t), this.height - 3)
    }
    ctx.textAlign = 'right'
    ctx.fillText(clock(this.race.duration).slice(1), this.width - 4, this.height - 3)
  }

  draw(time: number) {
    if (!this.width) return
    const ctx = this.ctx
    this.input.value = String(Math.round(time))
    this.input.setAttribute('aria-valuetext', clock(time))
    ctx.clearRect(0, 0, this.width, this.height)
    if (!this.compact) this.drawAxes()
    const gradient = ctx.createLinearGradient(0, 0, 0, this.floor)
    gradient.addColorStop(0, '#83b799bb')
    gradient.addColorStop(1, '#b9d7bc42')
    ctx.fillStyle = gradient
    ctx.fill(this.fill)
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
    ctx.fill(this.fill)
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
      ctx.beginPath()
      ctx.arc(this.x(t), this.y(this.race.at(t).alt), this.compact ? 3 : 5, 0, 2 * Math.PI)
      ctx.fillStyle = color
      ctx.fill()
      ctx.strokeStyle = '#fff'
      ctx.stroke()
    }
    if (this.preview !== undefined) marker(this.preview, '#36795b')
    marker(time, '#ff5321')
  }
}
