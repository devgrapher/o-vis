import { createElement, X } from 'lucide'
import { Cover } from './cover'
import { fitScan } from './dem'
import { heightAt, type Edit, type Model, type Point, type Settings } from './model'
import type { ScanView } from './view'
import type { Project } from './setup'

type Stroke = Extract<Edit, { kind: 'paint' }>
const colors = ['#434451', '#f3fff6', '#94e383', '#239951', '#164e35', '#ffd644',
  '#f9e497', '#0a96e8', '#8d5736', '#83872f', '#533445', '#3c474a', '#67ad3b']

export class Editor {
  private canvas: HTMLCanvasElement
  private dialog: HTMLDialogElement
  private tool: HTMLSelectElement
  private brush: HTMLSelectElement
  private radius: HTMLInputElement
  private draft?: Settings
  private model?: Model
  private aspect = 1
  private down?: PointerEvent
  private stroke?: Stroke
  private cursor?: Point
  private pending?: Point

  private get<T extends HTMLElement = HTMLElement>(id: string) {
    return this.root.getElementById(id) as T
  }

  private input(id: string) {
    return this.get<HTMLInputElement>(id)
  }

  constructor(private root: ShadowRoot, private view: ScanView, private draw: () => void, private message: (s: string) => void) {
    this.canvas = this.get('scene')
    this.dialog = this.get('point')
    this.tool = this.get('tool')
    this.brush = this.get('brush')
    this.radius = this.input('radius')
    this.tool.onchange = () => this.selectTool()
    this.radius.oninput = () => this.brushSize()
    this.get('undo').onclick = () => {
      this.draft!.edits.pop()
      this.refresh()
    }
    const file = this.input('dem')
    this.get('choose-dem').onclick = () => file.click()
    file.onchange = () => {
      const selected = file.files?.[0]
      file.value = ''
      if (!selected || !this.draft) return
      this.draft.dem = selected
      this.input('auto-dem').checked = false
      this.refresh()
    }
    this.get('remove-dem').onclick = () => {
      this.draft!.dem = undefined
      this.refresh()
    }
    this.input('auto-dem').onchange = () => this.refresh()
    this.dialog.onclose = () => { this.pending = undefined; this.draw() }
    this.dialog.querySelector('form')!.onsubmit = event => {
      event.preventDefault()
      const point = this.pending!
      const edit: Edit = this.tool.value === 'tie'
        ? { kind: 'tie', point: { ...point, lat: this.input('lat').valueAsNumber, lon: this.input('lon').valueAsNumber } }
        : { kind: 'height', point, meters: this.input('meters').valueAsNumber }
      this.draft!.edits.push(edit)
      this.dialog.close()
      this.refresh()
    }
    this.canvas.addEventListener('pointerdown', event => this.begin(event), true)
    this.canvas.addEventListener('pointermove', event => this.move(event), true)
    this.canvas.addEventListener('pointerup', event => this.finish(event), true)
    this.canvas.addEventListener('pointercancel', () => this.cancelGesture(), true)
    this.canvas.addEventListener('lostpointercapture', event => {
      if (event.pointerId === this.down?.pointerId) this.cancelGesture()
    })
    this.canvas.addEventListener('pointerleave', () => {
      if (this.cursor) { this.cursor = undefined; this.draw() }
    })
  }

  start({ scan, settings, autoDEM, grid, transform }: Project, model: Model, tool: 'height' | 'tie' = 'height') {
    this.aspect = scan.crop.width / scan.crop.height
    this.model = model
    this.draft = { ...settings, dem: autoDEM ? undefined : settings.dem, edits: settings.edits.slice() }
    this.get('auto-dem-options').hidden = !!grid || !!transform
    this.input('auto-dem').checked = autoDEM !== false && !this.draft.dem
    this.tool.value = tool
    this.input('invert').checked = settings.invert
    this.brush.value = 'Forest'
    this.radius.min = String(Math.ceil(model.widthM / model.ground.width))
    this.radius.max = String(Math.max(Number(this.radius.min), Math.min(60, Math.floor(model.widthM / 5))))
    this.radius.value = '12'
    this.brushSize()
    this.selectTool()
    this.refresh()
  }

  stop() {
    this.draft = undefined
    this.model = undefined
    this.pending = undefined
    this.canvas.style.cursor = ''
    this.dialog.close()
    this.cancelGesture()
    this.get('history').replaceChildren()
    this.get('dem-name').textContent = ''
  }

  result(): Settings | undefined {
    if (!this.draft || !this.model) return
    const { edits, dem } = this.draft
    const ties = edits.flatMap(edit => edit.kind === 'tie' ? [edit.point] : [])
    if (dem || ties.length) {
      try {
        fitScan(ties, this.aspect)
      } catch (error) {
        this.tool.value = 'tie'
        this.selectTool()
        this.get('summary').setAttribute('aria-expanded', 'true')
        this.message((error as Error).message)
        return
      }
    }
    return { ...this.draft, invert: this.input('invert').checked, edits: edits.slice() }
  }

  private brushSize() {
    const r = this.radius
    this.get('brush-value').textContent = r.value + ' m'
    const span = Number(r.max) - Number(r.min)
    r.style.setProperty('--pct', (span ? (r.valueAsNumber - Number(r.min)) * 100 / span : 100) + '%')
    this.draw()
  }

  private selectTool() {
    for (const name of ['height', 'paint', 'tie']) this.get(name + '-tools').hidden = name !== this.tool.value
    this.canvas.style.cursor = 'crosshair'
    this.cancelGesture()
  }

  private refresh() {
    const { edits, dem } = this.draft!
    const points = edits.flatMap(edit => edit.kind === 'tie' ? [edit.point] : [])
    const status = this.get('tie-status')
    status.textContent = '기준점 ' + points.length + '개'
    if (points.length >= 2) {
      try {
        const { errorM } = fitScan(points, this.aspect)
        status.textContent += points.length === 2 ? ' · 정렬 가능' : ' · 정렬 오차 ' + errorM.toFixed(1) + ' m'
      } catch (error) { status.textContent += ' · ' + (error as Error).message }
    }
    const auto = this.input('auto-dem')
    auto.disabled = !!dem
    this.get('auto-dem-note').textContent = dem ? '선택한 파일로 표고를 적용합니다.' :
      auto.checked ? '보정 적용 시 Mapzen에서 이 지역의 표고 타일을 받습니다. 원도와 GPX는 보내지 않습니다.' :
        '등고선만으로 추정하면 능선과 계곡이 뒤집힐 수 있습니다.'
    this.get('dem-name').textContent = dem?.name ?? ''
    this.get('remove-dem').hidden = !dem
    this.get<HTMLButtonElement>('undo').disabled = !edits.length
    const history = this.get('history')
    history.replaceChildren()
    if (!edits.length) history.textContent = '아직 보정한 곳이 없습니다.'
    const labels = Array.from(this.brush.options)
    edits.forEach((edit, i) => {
      const item = document.createElement('li')
      const label = edit.kind === 'height' ? '고도 ' + edit.meters + ' m'
        : edit.kind === 'tie' ? edit.point.lat.toFixed(5) + ', ' + edit.point.lon.toFixed(5)
        : labels.find(o => Cover[o.value as keyof typeof Cover] === edit.cover)!.text
      item.textContent = (i + 1) + '. ' + label
      const remove = document.createElement('button')
      remove.setAttribute('aria-label', item.textContent + ' 삭제')
      remove.append(createElement(X))
      remove.onclick = () => { edits.splice(i, 1); this.refresh() }
      item.append(remove)
      history.prepend(item)
    })
    this.draw()
  }

  private point(event: PointerEvent) {
    const box = this.canvas.getBoundingClientRect()
    return this.view.point(event.clientX - box.left, event.clientY - box.top)
  }

  private cancelGesture() {
    this.down = this.stroke = this.cursor = undefined
    this.draw()
  }

  private begin(event: PointerEvent) {
    if (!this.model || this.get('sidebar').inert) return
    if (!event.isPrimary || this.down || event.button !== 0) {
      this.cancelGesture()
      return
    }
    const point = this.point(event)
    if (point.u < 0 || point.v < 0 || point.u > 1 || point.v > 1) return
    this.down = event
    if (this.tool.value === 'paint') {
      this.stroke = {
        kind: 'paint', points: [point], radius: this.radius.valueAsNumber / this.model.widthM,
        cover: Cover[this.brush.value as keyof typeof Cover],
      }
      this.cursor = point
      this.draw()
    }
  }

  private move(event: PointerEvent) {
    if (!this.draft) return
    if (this.tool.value !== 'paint') {
      if (this.down && Math.hypot(event.clientX - this.down.clientX, event.clientY - this.down.clientY) > 5) {
        this.down = undefined
      }
      return
    }
    if (event.buttons && this.down?.pointerId !== event.pointerId) return
    this.cursor = this.point(event)
    if (this.stroke) {
      // Let OrbitControls track presses and releases. A second touch cancels
      // the pending stroke and returns all movement to pinch and pan.
      event.stopPropagation()
      this.extend(this.cursor)
    }
    this.draw()
  }

  private extend({ u, v }: Point) {
    const { points, radius } = this.stroke!
    const { widthM, heightM } = this.model!
    const last = points.at(-1)!
    const x = Math.max(0, Math.min(1, u)), y = Math.max(0, Math.min(1, v))
    if (Math.hypot(x - last.u, (y - last.v) * heightM / widthM) > radius * .07) {
      points.push({ u: x, v: y })
    }
  }

  private finish(event: PointerEvent) {
    if (!this.draft || this.down?.pointerId !== event.pointerId) return
    const down = this.down
    this.down = undefined
    if (this.stroke) {
      this.extend(this.point(event))
      this.draft.edits.push(this.stroke)
      this.stroke = this.cursor = undefined
      this.refresh()
    } else if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) <= 5) {
      this.openPoint(this.point(event))
    }
  }

  private openPoint(point: Point) {
    if (point.u < 0 || point.v < 0 || point.u > 1 || point.v > 1) return
    const tie = this.tool.value === 'tie'
    if (tie && this.draft!.edits.filter(e => e.kind === 'tie').length >= 6) {
      this.message('기준점은 최대 6개입니다. 보정 내역에서 기존 기준점을 삭제할 수 있습니다.')
      return
    }
    this.pending = point
    this.dialog.querySelector('h2')!.textContent = tie ? '기준점 위경도' : '기준 고도'
    this.get('height-field').hidden = this.input('meters').disabled = tie
    this.get('tie-fields').hidden = this.input('lat').disabled = this.input('lon').disabled = !tie
    const { heights, cols, rows } = this.model!
    this.input('meters').value = heightAt(heights, cols, rows, point.u, point.v).toFixed(1)
    this.input('lat').value = this.input('lon').value = ''
    this.dialog.showModal()
    const field = this.input(tie ? 'lat' : 'meters')
    field.focus()
    field.select()
    this.draw()
  }

  render(ctx: CanvasRenderingContext2D, scale: number) {
    if (!this.draft || !this.model) return
    const { widthM, heightM } = this.model
    const origin = this.view.project({ u: 0, v: 0 })
    ctx.save()
    ctx.translate(origin.x, origin.y)
    ctx.scale(scale, scale)
    ctx.beginPath()
    ctx.rect(0, 0, widthM, heightM)
    ctx.clip()
    ctx.lineCap = ctx.lineJoin = 'round'
    ctx.globalAlpha = .63
    for (const edit of this.stroke ? [...this.draft.edits, this.stroke] : this.draft.edits) {
      if (edit.kind !== 'paint') continue
      ctx.fillStyle = ctx.strokeStyle = colors[edit.cover]
      const radius = edit.radius * widthM
      const [first] = edit.points
      ctx.beginPath()
      if (edit.points.length === 1) {
        ctx.arc(first.u * widthM, first.v * heightM, radius, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.lineWidth = 2 * radius
        for (const p of edit.points) ctx.lineTo(p.u * widthM, p.v * heightM)
        ctx.stroke()
      }
    }
    ctx.restore()
    ctx.save()
    ctx.font = 'bold 12px Inter, Pretendard, sans-serif'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    this.draft.edits.forEach((edit, index) => {
      if (edit.kind === 'paint') return
      const { x, y } = this.view.project(edit.point)
      const label = String(index + 1) + (edit.kind === 'height' ? ' · ' + edit.meters + ' m' : '')
      const w = ctx.measureText(label).width + 14
      ctx.fillStyle = edit.kind === 'height' ? '#145142' : '#1d589a'
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.roundRect(x - w / 2, y - 30, w, 22, 7)
      ctx.moveTo(x + 4, y)
      ctx.arc(x, y, 4, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fill()
      ctx.fillStyle = 'white'
      ctx.fillText(label, x - w / 2 + 7, y - 18)
    })
    const hover = this.cursor ?? this.pending
    if (hover) {
      const { x, y } = this.view.project(hover)
      ctx.beginPath()
      ctx.arc(x, y, this.cursor ? scale * this.radius.valueAsNumber : 6, 0, Math.PI * 2)
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 3
      ctx.stroke()
      ctx.strokeStyle = '#142c29'
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    ctx.restore()
  }
}
