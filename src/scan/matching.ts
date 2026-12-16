import { createElement, Undo2, X } from 'lucide'
import { pageAt, registerScan, type Match } from './registration'
import type { ScanView } from './view'

function inside({ u, v }: { u: number, v: number }) {
  return u >= 0 && u <= 1 && v >= 0 && v <= 1
}

export class Matching {
  private canvas: HTMLCanvasElement
  private section: HTMLElement
  private undo: HTMLButtonElement
  private remove: HTMLButtonElement
  private preview: HTMLInputElement
  private buttons: HTMLButtonElement[] = []
  private controls: [number, number][] = []
  private aspect = 1
  private matches: Match[] = []
  private history: { matches: Match[], selected: number }[] = []
  private selected = 1
  private predicted: Match[] = []
  private error = ''
  private press?: PointerEvent

  constructor(private root: ShadowRoot, private view: ScanView, private draw: () => void, private message: (text: string) => void) {
    const canvas = this.canvas = root.querySelector<HTMLCanvasElement>('#scene')!
    const section = this.section = root.querySelector<HTMLElement>('#matching')!
    section.innerHTML = `
      <div class="section-head"><h2>코스 맞추기</h2><button type="button">되돌리기</button></div>
      <p>현재 코스와 같은 지도에서 서로 멀리 떨어진 지점을 두 곳 이상 지정하세요.</p>
      <div class="match-prompt" aria-live="polite"></div>
      <div class="match-controls" role="group" aria-label="지도에 찍을 컨트롤"></div>
      <div class="match-count"></div>
      <label class="control">예상 위치 표시<input type="checkbox" checked></label>
      <p class="match-status" role="status"></p>`
    this.undo = section.querySelector('button')!
    this.undo.prepend(createElement(Undo2))
    this.undo.onclick = () => {
      const previous = this.history.pop()
      if (!previous) return
      this.matches = previous.matches
      this.selected = previous.selected
      this.refresh()
    }
    this.remove = document.createElement('button')
    this.remove.type = 'button'
    this.remove.append(createElement(X))
    this.remove.onclick = () => this.change()
    this.preview = section.querySelector('input')!
    this.preview.onchange = draw

    // OrbitControls owns panning and pinch zoom. Only an unmoved, single
    // pointer press may change an anchor.
    canvas.addEventListener('pointerdown', e => {
      this.press = this.controls.length && e.button === 0 && e.isPrimary && !this.press ? e : undefined
    }, true)
    canvas.addEventListener('pointermove', e => {
      if (this.press && this.moved(e)) this.press = undefined
    }, true)
    canvas.addEventListener('pointercancel', () => this.press = undefined, true)
    canvas.addEventListener('lostpointercapture', () => this.press = undefined)
    canvas.addEventListener('pointerup', e => {
      const tap = this.press && !this.moved(e)
      this.press = undefined
      if (!tap || root.getElementById('sidebar')?.inert) return
      const rect = canvas.getBoundingClientRect()
      const point = view.point(e.clientX - rect.left, e.clientY - rect.top)
      if (!inside(point)) return message('지도 안에서 컨트롤의 중심을 눌러 주세요.')
      this.change({ ...point, control: this.selected })
    }, true)
  }

  private name(control: number) {
    return control === 0 ? '출발' : control === this.controls.length - 1 ? '도착' : control + '번'
  }

  private moved(e: PointerEvent) {
    const start = this.press!
    return e.pointerId !== start.pointerId || Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 5
  }

  start(controls: [number, number][], matches: Match[], aspect: number) {
    this.controls = controls
    this.aspect = aspect
    this.matches = matches.filter(match => controls[match.control])
    this.history = []
    this.preview.checked = true
    this.canvas.style.cursor = 'crosshair'
    this.buttons = controls.map((_, i) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = i === 0 || i === this.controls.length - 1 ? this.name(i) : String(i)
      button.onclick = () => { this.selected = i; this.refresh() }
      return button
    })
    this.section.querySelector('.match-controls')!.replaceChildren(...this.buttons, this.remove)
    this.advance()
    this.refresh()
  }

  stop() {
    this.press = undefined
    this.controls = []
    this.history = []
    this.predicted = this.matches = []
    this.canvas.style.cursor = ''
  }

  result(): Match[] | undefined {
    if (!this.controls.length) return
    if (this.error) {
      this.root.getElementById('summary')?.setAttribute('aria-expanded', 'true')
      this.message(this.error)
      return
    }
    return this.matches.slice()
  }

  private advance() {
    // Suggest the control furthest from the nearest assigned point.
    const assigned = this.matches.map(m => this.controls[m.control])
    this.selected = this.controls.length > 2 ? 1 : 0
    if (!assigned.length) return
    let best = 0
    this.controls.forEach(([x, z], i) => {
      const distance = Math.min(...assigned.map(([a, b]) => Math.hypot(x - a, z - b)))
      if (distance > best) {
        best = distance
        this.selected = i
      }
    })
  }

  private change(point?: Match) {
    this.history.push({ selected: this.selected, matches: this.matches })
    this.matches = this.matches.filter(m => m.control !== this.selected)
    if (point) this.matches.push(point)
    this.refresh(!!point)
  }

  private refresh(placed = false) {
    const n = this.matches.length
    this.predicted = []
    this.error = ''
    let info = ''
    try {
      const fit = registerScan(this.matches, this.controls, this.aspect)
      this.predicted = this.controls.map(([x, z], control) => ({ control, ...pageAt(fit.transform, x, z) }))
      if (n > 2) info = '정렬 오차 ' + fit.errorM.toFixed(1) + ' m'
    } catch (error) {
      this.error = (error as Error).message
    }
    if (placed) {
      if (n >= 2 && this.error) this.message(this.error)
      else this.advance()
    }

    const assigned = new Set(this.matches.map(m => m.control))
    this.buttons.forEach((button, i) => {
      button.classList.toggle('placed', assigned.has(i))
      button.setAttribute('aria-pressed', String(i === this.selected))
      button.setAttribute('aria-label', this.name(i) + (assigned.has(i) ? ' 위치 수정' : ' 위치 지정'))
    })
    this.undo.disabled = !this.history.length
    this.remove.disabled = !assigned.has(this.selected)
    this.remove.title = this.name(this.selected) + ' 위치 삭제'
    this.remove.setAttribute('aria-label', this.remove.title)
    const target = this.selected === 0 ? '출발 삼각형' : this.selected === this.controls.length - 1 ? '도착 이중원' : this.name(this.selected) + ' 원'
    this.section.querySelector('.match-prompt')!.textContent = target + '의 중심을 ' +
      (assigned.has(this.selected) ? '다시 누르면 수정됩니다.' : '누르세요.')
    this.section.querySelector('.match-count')!.textContent = '직접 지정 ' + n + '개' + (info ? ' · ' + info : '')
    this.preview.parentElement!.hidden = !this.predicted.length
    const status = this.section.querySelector<HTMLElement>('.match-status')!
    const outside = this.predicted.filter(p => !inside(p)).length
    status.classList.toggle('alert', n >= 2 && (!!this.error || !!outside))
    status.textContent = n < 2 ? '드래그로 지도를 옮기고 확대해서 찍을 수 있습니다.' :
      this.error || (outside ? '예상 위치 ' + outside + '곳이 지도 밖에 있습니다. 지점 번호를 확인하세요.' :
      '파란 점이 인쇄된 코스와 맞는지 확인하세요. 위치를 고치려면 번호를 선택한 뒤 다시 찍으세요.')
    this.draw()
  }

  render(ctx: CanvasRenderingContext2D) {
    if (!this.controls.length) return
    ctx.save()
    ctx.font = 'bold 11px Inter, Pretendard, sans-serif'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'center'
    const pins = this.matches.map(m => ({ ...this.view.project(m), control: m.control, predicted: false }))
    if (this.preview.checked) {
      for (const p of this.predicted) {
        if (!inside(p)) continue
        const { x, y } = this.view.project(p)
        const manual = pins.find(pin => pin.control === p.control)
        if (!manual) pins.push({ x, y, control: p.control, predicted: true })
        else if (Math.hypot(x - manual.x, y - manual.y) > 6) {
          ctx.beginPath()
          ctx.moveTo(manual.x, manual.y)
          ctx.lineTo(x, y)
          ctx.strokeStyle = '#215eac'
          ctx.lineWidth = 2
          ctx.stroke()
          ctx.beginPath()
          ctx.arc(x, y, 4, 0, Math.PI * 2)
          ctx.stroke()
        }
      }
    }
    // Prefer labels above the point. Keep adjacent controls visible at low zoom.
    const labels: { x: number, y: number, w: number }[] = []
    for (const { x, y, control, predicted } of pins) {
      const label = control === 0 || control === this.controls.length - 1 ? this.name(control) : String(control)
      const w = ctx.measureText(label).width + 10
      const position = [[x, y - 18], [x, y + 18], [x + w / 2 + 9, y], [x - w / 2 - 9, y]]
        .find(([u, v]) => !pins.some(p => Math.abs(p.x - u) < w / 2 + 6 && Math.abs(p.y - v) < 15) &&
          !labels.some(p => Math.abs(p.x - u) < (p.w + w) / 2 + 2 && Math.abs(p.y - v) < 20))
      ctx.beginPath()
      ctx.arc(x, y, control === this.selected ? 5 : 3.5, 0, Math.PI * 2)
      if (position) ctx.roundRect(position[0] - w / 2, position[1] - 8.5, w, 17, 5)
      ctx.fillStyle = predicted ? '#215eac' : '#12604d'
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 3
      ctx.stroke()
      ctx.fill()
      if (position) {
        labels.push({ x: position[0], y: position[1], w })
        ctx.fillStyle = 'white'
        ctx.fillText(label, position[0], position[1])
      }
    }
    ctx.restore()
  }
}
