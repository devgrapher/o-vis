import { createElement, X } from 'lucide'
import { fitScan } from './dem'
import { alignTrack, GpxPreview, readTrack } from './gpx-preview'
import { parsePunchInput } from './punch-input'
import { validTiming, type PunchTiming } from './punches'
import { heightAt, type Edit, type Model, type Point, type Settings } from './model'
import type { ScanView } from './view'
import type { Project } from './setup'

const matchFailure = {
  circles: '비슷한 크기의 컨트롤 원 6~40개를 찾지 못했습니다. 범례를 제외하고 코스 전체를 선택하세요.',
  track: 'GPX 기록 지점 수나 경로 범위가 자동 보정에 맞지 않습니다. 경기 전체가 담긴 GPX를 선택하세요.',
  ambiguous: '경로가 여러 위치에 비슷하게 맞습니다. 기준점을 직접 선택하세요.',
  unmatched: '경로와 일치하는 컨트롤이 부족합니다. 같은 코스의 전체 GPX인지 확인하세요.',
  timing: '출발부터 도착까지의 누적 시간과 컨트롤 순서를 확인하세요.',
  timestamps: 'GPX에 시각이 없어 펀칭 기록을 사용할 수 없습니다. 입력란을 비우고 GPX만 사용하세요.',
  offset: '녹화 시간과 완주 기록이 1분 넘게 다릅니다. 출발 시차를 직접 입력하세요.',
  punches: '펀칭 지점이 충분히 일치하지 않습니다. 선수와 출발 시차를 확인하세요.',
  worker: '자동 보정을 실행하지 못했습니다. 기준점을 직접 선택하세요.',
}

export class Editor {
  private canvas: HTMLCanvasElement
  private dialog: HTMLDialogElement
  private tool: HTMLSelectElement
  private draft?: Settings
  private model?: Model
  private aspect = 1
  private down?: PointerEvent
  private pending?: Point
  private track?: GpxPreview
  private fittedWidthM?: number

  get previewWidthM() {
    return this.tool.value === 'tie' ? this.fittedWidthM : undefined
  }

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
    this.tool.onchange = () => this.selectTool()
    this.get('undo').onclick = () => {
      this.draft!.edits.pop()
      this.refresh()
    }
    const clearSuggestions = () => {
      const { ties } = this.track!.data
      this.draft!.edits = this.draft!.edits.filter(e => e.kind !== 'tie' || !ties.includes(e.point))
    }
    this.get('close-track').onclick = () => {
      clearSuggestions()
      this.closeTrack()
      this.refresh()
    }
    this.get('reset-track').onclick = () => {
      clearSuggestions()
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
    this.canvas.addEventListener('pointerdown', event => {
      this.down = this.draft && !this.get('sidebar').inert && event.isPrimary && event.button === 0 && !this.down
        ? event : undefined
    }, true)
    this.canvas.addEventListener('pointermove', event => {
      if (this.down && this.moved(event)) this.down = undefined
    }, true)
    this.canvas.addEventListener('pointercancel', () => { this.down = undefined }, true)
    this.canvas.addEventListener('lostpointercapture', event => {
      if (event.pointerId === this.down?.pointerId) this.down = undefined
    })
    this.canvas.addEventListener('pointerup', event => {
      const tap = this.down && !this.moved(event)
      this.down = undefined
      if (!tap || !this.draft || this.get('sidebar').inert) return
      const box = this.canvas.getBoundingClientRect()
      this.openPoint(this.view.point(event.clientX - box.left, event.clientY - box.top))
    }, true)
  }

  private moved(event: PointerEvent) {
    const down = this.down!
    return event.pointerId !== down.pointerId || Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > 5
  }

  start({ scan, settings, autoDEM, grid, transform }: Project, model: Model, tool: 'height' | 'tie' = 'height') {
    this.aspect = scan.crop.width / scan.crop.height
    this.model = model
    const edits = settings.edits.filter(e => e.kind === 'height' || e.kind === 'tie')
    this.draft = { ...settings, dem: autoDEM ? undefined : settings.dem, edits }
    this.get('auto-dem-options').hidden = !!grid || !!transform
    this.get('gpx-tools').hidden = !!grid || !!transform
    this.input('auto-dem').checked = autoDEM !== false && !this.draft.dem
    this.tool.value = tool
    this.input('invert').checked = settings.invert
    this.selectTool()
    this.refresh()
  }

  private closeTrack() {
    this.track?.close()
    this.track = undefined
    this.get<HTMLTextAreaElement>('punch-splits').value = ''
    this.input('punch-offset').value = ''
    this.get('punch-error').textContent = ''
    this.get('track-note').textContent = ''
  }

  stop() {
    this.closeTrack()
    this.draft = undefined
    this.model = undefined
    this.pending = undefined
    this.canvas.style.cursor = ''
    this.dialog.close()
    this.down = undefined
    this.get('history').replaceChildren()
    this.get('dem-name').textContent = ''
  }

  async loadTrack(file: File | undefined, signal: AbortSignal, timing?: PunchTiming) {
    const edits = this.draft!.edits
    const previous = this.track?.data
    const field = this.get<HTMLTextAreaElement>('punch-splits')
    const offset = this.input('punch-offset')
    const error = this.get('punch-error')
    error.textContent = ''
    if (file) {
      this.get<HTMLDetailsElement>('punch-options').open = false
      field.value = offset.value = ''
      if (timing && validTiming(timing)) {
        const entries = Array<string>(timing.visits?.at(-1) ?? timing.splits.length - 1).fill('-')
        for (let i = 1; i < timing.splits.length; i++) entries[(timing.visits?.[i] ?? i) - 1] = String(timing.splits[i])
        field.value = entries.join(' ')
        offset.value = String(timing.startOffsetSeconds ?? '')
      }
    } else {
      if (!previous) return
      try {
        const parsed = parsePunchInput(field.value, offset.value)
        timing = parsed && { ...parsed, coursePoints: timing?.coursePoints }
      } catch (e) {
        error.textContent = (e as Error).message
        return
      }
    }
    const recording = file ? await readTrack(file) : previous!
    signal.throwIfAborted()
    // Replacing suggestions must never discard manually entered reference points.
    const retained = edits.filter(e => e.kind !== 'tie' || !previous?.ties.includes(e.point))
    const suggest = !retained.some(e => e.kind === 'tie')
    if (!suggest && retained.length !== edits.length) {
      error.textContent = '직접 지정한 기준점이 있습니다. 먼저 자동 기준점을 지우거나 직접 지정한 기준점을 삭제하세요.'
      return
    }
    const data = await alignTrack(recording, this.model!, this.aspect, suggest, signal, timing)
    if (signal.aborted) return
    this.track?.close()
    this.track = new GpxPreview(this.root, data)
    if (suggest) {
      for (const point of data.ties) retained.push({ kind: 'tie', point })
      this.draft!.edits = retained
    } else if (!file) {
      error.textContent = '직접 지정한 기준점을 유지했습니다. 자동으로 다시 찾으려면 기준점을 먼저 삭제하세요.'
    }
    if (data.punches) this.get<HTMLDetailsElement>('punch-options').open = false
    this.refresh()
  }

  result(): Settings | undefined {
    if (!this.draft || !this.model) return
    const { edits, dem } = this.draft
    const ties = edits.flatMap(edit => edit.kind === 'tie' ? [edit.point] : [])
    if (dem || ties.length || this.track) {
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

  private selectTool() {
    for (const name of ['height', 'tie']) this.get(name + '-tools').hidden = name !== this.tool.value
    this.canvas.style.cursor = 'crosshair'
    this.down = undefined
    this.draw()
  }

  private pointLabel(edit: Edit, index: number) {
    const data = this.track?.data
    const visit = data && edit.kind === 'tie' && data.punches?.visits[data.ties.indexOf(edit.point)]
    return visit ? visit + '번' : String(index + 1)
  }

  private refresh() {
    const { edits, dem } = this.draft!
    const points = edits.flatMap(edit => edit.kind === 'tie' ? [edit.point] : [])
    const status = this.get('tie-status')
    status.textContent = '기준점 ' + points.length + '개'
    let fit
    if (points.length >= 2) {
      try {
        fit = fitScan(points, this.aspect)
        status.textContent += points.length === 2 ? ' · 정렬 가능' : ' · 정렬 오차 ' + fit.errorM.toFixed(1) + ' m'
      } catch (error) { status.textContent += ' · ' + (error as Error).message }
    }
    this.get('tie-manual').hidden = this.get('choose-track').hidden = !!this.track
    this.get('choose-track').querySelector('span')!.textContent = points.length ? 'GPX 경로 확인' : 'GPX로 자동 보정'
    this.get('track-tools').hidden = !this.track
    this.fittedWidthM = this.get('gpx-tools').hidden ? undefined : fit?.widthM
    if (this.track) {
      this.track.update(fit, this.model!)
      if (fit) status.textContent += ' · ' + Math.round(fit.widthM) + ' × ' + Math.round(fit.heightM) + ' m'
      const { ties, failure, punches, timing } = this.track.data
      const suggested = ties.some(tie => points.includes(tie))
      const summary = suggested && punches && ties.every(tie => points.includes(tie)) ?
        '공식 펀칭 ' + punches.count + '곳 일치 · 출발 시차 ' + (punches.offset > 0 ? '+' : '') + punches.offset + '초. ' :
        suggested ? '자동으로 찾은 기준점입니다. ' : ''
      this.get('reset-track').hidden = !suggested
      this.get('pick-track').hidden = points.length >= 6
      this.get('track-note').textContent = fit ?
        summary + '파란 경로와 지도상의 코스가 맞는지 확인한 뒤 보정 적용을 누르세요.' :
        points.length ? '기준점을 추가하거나 잘못 연결한 지점을 삭제하세요.' :
          failure === 'circles' && timing ? '컨트롤 원이 부족합니다. 출발 시차를 입력하면 펀칭 번호별로 직접 맞출 수 있습니다.' :
          failure ? matchFailure[failure] : '직접 맞출 기준점을 선택하세요.'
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
    edits.forEach((edit, i) => {
      const item = document.createElement('li')
      const label = edit.kind === 'height' ? '고도 ' + edit.meters + ' m'
        : edit.point.lat.toFixed(5) + ', ' + edit.point.lon.toFixed(5)
      item.textContent = this.pointLabel(edit, i) + '. ' + label
      const remove = document.createElement('button')
      remove.setAttribute('aria-label', item.textContent + ' 삭제')
      remove.append(createElement(X))
      remove.onclick = () => { edits.splice(i, 1); this.refresh() }
      item.append(remove)
      history.prepend(item)
    })
    this.draw()
  }

  private openPoint(point: Point) {
    if (point.u < 0 || point.v < 0 || point.u > 1 || point.v > 1) return
    const tie = this.tool.value === 'tie'
    if (tie && this.draft!.edits.filter(e => e.kind === 'tie').length >= 6) {
      this.message('기준점은 최대 6개입니다. 보정 내역에서 기존 기준점을 삭제할 수 있습니다.')
      return
    }
    if (tie && this.track) {
      const { lat, lon } = this.track.point
      if (this.draft!.edits.some(e => e.kind === 'tie' && e.point.lat === lat && e.point.lon === lon)) {
        this.message('이미 연결된 지점입니다. GPX 경로에서 다른 위치를 선택하세요.')
        return
      }
      this.draft!.edits.push({ kind: 'tie', point: { ...point, lat, lon } })
      this.track.data.failure = undefined
      this.refresh()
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
    if (this.tool.value === 'tie' && this.track) {
      const origin = this.view.project({ u: 0, v: 0 })
      ctx.save()
      ctx.translate(origin.x, origin.y)
      ctx.scale(scale, scale)
      ctx.beginPath()
      ctx.rect(0, 0, this.model.widthM, this.model.heightM)
      ctx.clip()
      ctx.globalAlpha = .9
      this.track.render(ctx, scale)
      ctx.restore()
    }
    ctx.save()
    ctx.font = 'bold 12px Inter, Pretendard, sans-serif'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    this.draft.edits.forEach((edit, index) => {
      const { x, y } = this.view.project(edit.point)
      const label = this.pointLabel(edit, index) + (edit.kind === 'height' ? ' · ' + edit.meters + ' m' : '')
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
    if (this.pending) {
      const { x, y } = this.view.project(this.pending)
      ctx.beginPath()
      ctx.arc(x, y, 6, 0, Math.PI * 2)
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
