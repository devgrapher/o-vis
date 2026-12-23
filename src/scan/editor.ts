import { createElement, X } from 'lucide'
import { fitScan } from './dem'
import { alignTrack, GpxPreview, readTrack } from './gpx-preview'
import { parsePunchInput } from './punch-input'
import { validTiming, type PunchTiming } from './punches'
import { TieAdjustment, withoutSuggestions, type TieEdit } from './tie-adjustment'
import { heightAt, type Edit, type Model, type Point, type Settings, type Tie } from './model'
import type { ScanView } from './view'
import type { Project } from './setup'

const matchFailure = {
  circles: '컨트롤 원을 충분히 찾지 못했습니다. 코스 전체가 보이는지 확인하세요.',
  track: 'GPX 지점 수나 경로 범위가 맞지 않습니다. 경기 전체가 담긴 GPX를 선택하세요.',
  ambiguous: '경로가 여러 위치에 비슷하게 맞습니다.',
  unmatched: '일치하는 컨트롤이 부족합니다. 같은 코스의 GPX인지 확인하세요.',
  timing: '누적 시간과 컨트롤 순서를 확인하세요.',
  timestamps: 'GPX에 기록 시각이 없어 펀칭 기록을 사용할 수 없습니다.',
  offset: '녹화 시간과 완주 기록이 1분 넘게 다릅니다. 출발 시차를 입력하세요.',
  punches: '선수 기록과 출발 시차를 확인하세요.',
  worker: '자동 보정을 실행하지 못했습니다.',
}

const nudges: Record<string, [number, number]> = {
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
}

export class Editor {
  private canvas: HTMLCanvasElement
  private dialog: HTMLDialogElement
  private tool: Edit['kind'] = 'height'
  private draft?: Settings
  private model?: Model
  private aspect = 1
  private down?: PointerEvent
  private pending?: Point
  private track?: GpxPreview
  private fittedWidthM?: number
  private moving?: TieAdjustment
  private adding = false
  private picking = false
  private hadTies = false
  private showRoute = true
  private visits = new WeakMap<Tie, number>()

  get aligning() { return this.tool === 'tie' }

  get previewWidthM() { return this.aligning ? this.fittedWidthM : undefined }

  private get<T extends HTMLElement = HTMLElement>(id: string) {
    return this.root.getElementById(id) as T
  }

  private input(id: string) { return this.get<HTMLInputElement>(id) }

  private details(id: string) { return this.get<HTMLDetailsElement>(id) }

  private get activeEdits() {
    return (this.moving?.edits ?? this.draft!.edits).filter(e => e.kind === this.tool)
  }

  private get ties() {
    return (this.moving?.edits ?? this.draft!.edits).filter(e => e.kind === 'tie')
  }

  constructor(private root: ShadowRoot, private view: ScanView, private draw: () => void, private message: (s: string) => void) {
    this.canvas = this.get('scene')
    this.dialog = this.get('point')
    this.get('undo').onclick = () => this.removeEdit(this.activeEdits.at(-1)!)
    this.get('close-track').onclick = () => {
      this.draft!.edits = withoutSuggestions(this.draft!.edits, this.track!.data.ties)
      this.closeTrack()
      this.adding = false
      this.refresh()
    }
    this.get('reset-track').onclick = () => {
      this.draft!.edits = withoutSuggestions(this.draft!.edits, this.track!.data.ties)
      this.beginAdding()
    }
    this.get('manual-track').onclick = () => this.beginAdding()
    this.get('add-tie').onclick = () => {
      if (!this.adding) return this.beginAdding()
      this.adding = false
      this.refresh()
    }
    this.get('edit-ties').onclick = () => this.selectTie()
    this.get('finish-move').onclick = () => this.endMove(true)
    this.get('cancel-move').onclick = () => this.endMove(false)
    this.get('toggle-track').onclick = () => {
      this.showRoute = !this.showRoute
      this.updateOverlay()
      this.draw()
    }
    this.get('punch-splits').oninput = () => this.updateTimingFields()
    this.details('split-details').ontoggle = () => this.updateTimingFields()
    this.details('elevation-options').ontoggle = () => {
      if (this.details('elevation-options').open) this.revealElevation()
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
      const edit: Edit = this.aligning
        ? { kind: 'tie', point: { ...point, lat: this.input('lat').valueAsNumber, lon: this.input('lon').valueAsNumber } }
        : { kind: 'height', point, meters: this.input('meters').valueAsNumber }
      this.adding = false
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

  start({ scan, settings, autoDEM, grid, transform }: Project, model: Model, tool: Edit['kind'] = 'height') {
    this.aspect = scan.crop.width / scan.crop.height
    this.model = model
    this.tool = tool
    this.draft = { ...settings, dem: this.aligning && autoDEM ? undefined : settings.dem, edits: settings.edits.slice() }
    this.get('auto-dem-options').hidden = this.get('gpx-tools').hidden = !!grid || !!transform
    this.input('auto-dem').checked = autoDEM !== false && !this.draft.dem
    this.input('invert').checked = settings.invert
    this.get('editor-title').textContent = this.aligning ? '지도 위치 맞추기' : '지형 보정'
    this.get('tie-tools').hidden = !this.aligning
    this.get('height-tools').hidden = this.aligning
    this.get('elevation').hidden = !this.aligning
    this.get('fit-size').textContent = ''
    this.details('edit-history').open = !this.aligning
    this.details('elevation-options').open = false
    this.get('history-title').textContent = this.aligning ? '기준점 내역' : '기준 고도 내역'
    this.hadTies = this.ties.length > 0
    this.adding = false
    this.refresh()
  }

  showElevationOptions() {
    this.get('summary').setAttribute('aria-expanded', 'true')
    this.details('elevation-options').open = true
    this.revealElevation()
  }

  private revealElevation() {
    const scroll = this.root.querySelector('.scroll')!
    scroll.scrollTop = scroll.scrollHeight
  }

  private closeTrack() {
    this.track?.close()
    this.track = undefined
    this.visits = new WeakMap()
    this.get<HTMLTextAreaElement>('punch-splits').value = ''
    this.input('punch-offset').value = ''
    this.get('punch-error').textContent = ''
    this.get('track-note').textContent = ''
    this.details('punch-options').open = this.details('split-details').open = false
    this.get('reset-track').before(this.get('retry-fields'))
    this.get('elevation').before(this.get('edit-history'))
    this.showRoute = true
    this.get('toggle-track').hidden = true
  }

  stop() {
    this.closeTrack()
    this.moving = undefined
    this.draft = undefined
    this.model = undefined
    this.pending = undefined
    this.canvas.style.cursor = ''
    this.dialog.close()
    this.down = undefined
    this.get('history').replaceChildren()
    this.get('tie-choices').replaceChildren()
    this.get('dem-name').textContent = ''
    this.get('finish-move').hidden = true
    this.get('auto-dem-note').hidden = true
  }

  private updateTimingFields() {
    const untimed = this.track?.data.failure === 'timestamps'
    const filled = !!this.get<HTMLTextAreaElement>('punch-splits').value.trim()
    this.get('offset-field').hidden = untimed || !filled && !this.details('split-details').open
    this.get('punch-apply').hidden = this.get('split-details').hidden = untimed
    this.get('gpx-only').hidden = !this.track?.data.timing
    this.get('gpx-only').className = untimed ? 'primary' : 'sub-action'
  }

  async loadTrack(file: File | undefined, signal: AbortSignal, timing?: PunchTiming, gpxOnly = false) {
    const edits = this.draft!.edits
    const previous = this.track?.data
    const field = this.get<HTMLTextAreaElement>('punch-splits')
    const offset = this.input('punch-offset')
    const error = this.get('punch-error')
    error.textContent = ''
    if (file) {
      field.value = offset.value = ''
      if (timing && validTiming(timing)) {
        const entries = Array<string>(timing.visits?.at(-1) ?? timing.splits.length - 1).fill('-')
        for (let i = 1; i < timing.splits.length; i++) entries[(timing.visits?.[i] ?? i) - 1] = String(timing.splits[i])
        field.value = entries.join(' ')
        offset.value = String(timing.startOffsetSeconds ?? '')
      }
    } else if (gpxOnly) {
      timing = undefined
    } else {
      if (!previous) return
      try {
        const parsed = parsePunchInput(field.value, offset.value)
        timing = parsed && { ...parsed, coursePoints: timing?.coursePoints }
      } catch (e) {
        this.details('punch-options').open = true
        this.details('split-details').open = true
        error.textContent = (e as Error).message
        return
      }
    }
    const recording = file ? await readTrack(file) : previous!
    signal.throwIfAborted()
    const retained = withoutSuggestions(edits, previous?.ties)
    const suggest = !retained.some(e => e.kind === 'tie')
    if (!suggest && retained.length !== edits.length) {
      error.textContent = '수정한 점이 있습니다. 자동으로 다시 찾으려면 기준점 내역에서 수정한 점을 먼저 삭제하세요.'
      return
    }
    const data = await alignTrack(recording, this.model!, this.aspect, suggest, signal, timing)
    if (signal.aborted) return
    this.track?.close()
    this.track = new GpxPreview(this.root, data)
    for (const [i, point] of data.ties.entries()) {
      if (data.punches) this.visits.set(point, data.punches.visits[i])
      retained.push({ kind: 'tie', point })
    }
    this.draft!.edits = retained
    this.track.nextVisit(this.ties.map(e => e.point))
    this.showRoute = true
    this.adding = false
    const retry = this.timingFailure()
    const options = this.details('punch-options')
    options.append(this.get('edit-history'))
    if (retry) options.before(this.get('retry-fields'))
    else this.get('reset-track').before(this.get('retry-fields'))
    options.open = data.failure === 'timing'
    this.details('split-details').open = data.failure === 'timing'
    this.updateTimingFields()
    this.refresh(!!data.ties.length)
    this.root.querySelector('.scroll')!.scrollTop = 0
    if (!suggest && !file) this.message('직접 지정한 기준점을 유지했습니다. 자동으로 다시 찾으려면 기준점을 삭제하세요.')
  }

  result(): Settings | undefined {
    if (!this.draft || this.moving) return
    const { edits, dem } = this.draft
    const ties = this.ties.map(e => e.point)
    if (this.aligning && (dem || ties.length || this.track)) {
      try {
        fitScan(ties, this.aspect)
      } catch (error) {
        this.get('summary').setAttribute('aria-expanded', 'true')
        this.message((error as Error).message)
        return
      }
    }
    return { ...this.draft, invert: this.input('invert').checked, edits: edits.slice() }
  }

  private timingFailure() {
    const failure = this.track?.data.failure
    return failure === 'timing' || failure === 'offset' || failure === 'timestamps' || failure === 'punches'
  }

  private beginAdding() {
    this.adding = this.ties.length >= 2
    this.showRoute = true
    if (this.track) {
      this.track.data.failure = undefined
      this.get('reset-track').before(this.get('retry-fields'))
      this.track.nextVisit(this.ties.map(e => e.point))
    }
    this.details('punch-options').open = false
    this.refresh()
    this.root.querySelector('.scroll')!.scrollTop = 0
  }

  private removeEdit(edit: Edit) {
    this.draft!.edits = this.draft!.edits.filter(e => e !== edit)
    this.track?.nextVisit(this.ties.map(e => e.point))
    this.adding = false
    this.showRoute = true
    this.refresh()
  }

  private pointLabel(edit: Edit, index: number) {
    if (edit.kind === 'height') return String(index + 1)
    const visit = this.visits.get(edit.point)
    return visit ? visit + '번' : '점 ' + (index + 1)
  }

  private selectTie(edit?: TieEdit) {
    if (!this.moving) {
      this.showRoute = true
      this.adding = false
      this.get('summary').setAttribute('aria-expanded', 'true')
      this.root.querySelector('.scroll')!.scrollTop = 0
      const ties = this.ties
      const order = ties.map((edit, i) => ({ i, visit: this.visits.get(edit.point) }))
      if (order.every(item => item.visit)) order.sort((a, b) => a.visit! - b.visit!)
      this.moving = new TieAdjustment(this.draft!.edits, edit ?? ties[order[0].i])
      const choices = order.map(({ i }) => {
        const button = document.createElement('button')
        button.dataset.index = String(i)
        button.className = 'outline'
        button.textContent = this.pointLabel(ties[i], i)
        button.onclick = () => this.selectTie(this.ties[i])
        button.onkeydown = event => {
          const delta = nudges[event.key]
          if (!delta || !this.moving) return
          event.preventDefault()
          const current = this.ties[i]
          this.moving.select(current)
          const { x, y } = this.view.project(current.point)
          this.placeTie(this.view.point(x + delta[0], y + delta[1]))
        }
        return button
      })
      this.get('tie-choices').replaceChildren(...choices)
    } else if (edit) this.moving.select(edit)
    this.refresh()
    this.get('tie-choices').querySelector<HTMLButtonElement>('[aria-pressed=true]')!.focus({ preventScroll: true })
  }

  private placeTie(point: Point) {
    const move = this.moving!
    const visit = this.visits.get(move.selected.point)
    move.place(point)
    if (visit) this.visits.set(move.selected.point, visit)
    this.refresh()
  }

  private endMove(commit: boolean) {
    if (commit) this.draft!.edits = this.moving!.edits
    this.moving = undefined
    this.get('tie-choices').replaceChildren()
    this.refresh()
    this.get('edit-ties').focus({ preventScroll: true })
  }

  private updateOverlay() {
    const toggle = this.get('toggle-track')
    toggle.setAttribute('aria-pressed', String(this.showRoute))
    toggle.textContent = this.showRoute ? '경로 숨기기' : '경로 보기'
  }

  private refresh(frameRoute = false) {
    const moving = !!this.moving
    this.get('apply').hidden = this.get('cancel-edit').hidden = moving
    this.get('finish-move').hidden = !moving
    this.get<HTMLButtonElement>('apply').disabled = false
    this.canvas.style.cursor = 'crosshair'
    if (this.aligning) this.updateAlignment(frameRoute)
    this.updateHistory()
    this.draw()
  }

  private updateAlignment(frameRoute: boolean) {
    const points = this.ties.map(e => e.point)
    const count = points.length
    const data = this.track?.data
    const { moving } = this
    const suggested = data?.ties.filter(t => points.includes(t)).length ?? 0
    const automatic = !!data && suggested > 0 && suggested === count && suggested === data.ties.length
    const retry = this.timingFailure()
    const status = this.get('tie-status')
    status.textContent = count ? '기준점 ' + count + '개' : ''
    let fit
    if (count >= 2) {
      try {
        fit = fitScan(points, this.aspect)
        status.textContent += count === 2 ? ' · 정렬 가능' : ' · 정렬 오차 ' + fit.errorM.toFixed(1) + ' m'
      } catch (error) { status.textContent += ' · ' + (error as Error).message }
    }
    const ready = !!fit
    const picking = !moving && count < 6 && !retry && (this.adding || !ready)
    this.picking = picking
    const title = this.get('tie-title')
    title.textContent = moving ? '기준점 한 곳 수정' :
      this.adding ? '기준점 추가' :
      ready ? automatic ? '자동 보정 완료' : '기준점 연결 완료' :
      data?.failure === 'punches' ? '펀칭 위치가 맞지 않아요' :
      data?.failure ? '자동 보정 실패' :
      count >= 2 ? '기준점 위치를 확인하세요' :
      data || count ? '기준점 직접 연결' : ''
    this.get('tie-heading').hidden = !title.textContent
    this.get('tie-heading').classList.toggle('success', ready && !moving && !this.adding)
    this.get('tie-result').classList.toggle('warning', !!data?.failure || (!ready && count >= 2))
    this.get('track-note').textContent = moving ? '' : data?.failure ? matchFailure[data.failure] :
      automatic && data?.punches ? '공식 펀칭 ' + data.punches.count + '곳 일치 · 출발 시차 ' +
        (data.punches.offset > 0 ? '+' : '') + data.punches.offset + '초' : ''
    this.get('tie-hint').textContent = retry ? '' :
      picking && data ? (count === 1 ? '첫 점과 멀리 떨어진 지점을 고르세요.' :
        !this.get('punch-picker').hidden ? '펀칭 번호나 경로 지점을 고르고 지도에서 같은 위치를 누르세요.' :
        '경로에서 지점을 고른 뒤 지도에서 같은 위치를 누르세요.') :
      ready && !picking ? (data ? '파란 경로가 지도 위 코스를 따라가는지 확인하세요.' : '지도에서 기준점의 위치를 확인하세요.') : ''
    this.get('tie-manual').hidden = !!data || !picking
    this.get('tie-manual').textContent = !count ?
      (this.get('gpx-tools').hidden ? '' : '또는 ') + '지도에서 멀리 떨어진 두 곳을 누르고 위도와 경도를 입력하세요.' :
      '지도에서 새 지점을 누르고 위도와 경도를 입력하세요.'
    this.get('move-tools').hidden = !moving
    this.get('tie-actions').hidden = !!moving
    this.get('edit-ties').hidden = count === 0 || this.adding
    this.get('add-tie').hidden = !ready || count >= 6
    this.get('add-tie').textContent = this.adding ? '추가 취소' : '기준점 추가'
    this.get('choose-track').hidden = !!data
    this.get('choose-track').querySelector('span')!.textContent = count ? 'GPX 경로 확인' : 'GPX로 자동 보정'
    this.get('pick-track').hidden = !data || !picking
    this.get('punch-options').hidden = !data
    this.get('reset-track').hidden = !suggested
    this.get('manual-track').hidden = !retry
    this.get('toggle-track').hidden = !data || !ready || !!moving || picking
    this.updateOverlay()
    this.canvas.style.cursor = moving || picking ? 'crosshair' : 'grab'
    this.fittedWidthM = this.get('gpx-tools').hidden ? undefined : fit?.widthM
    const area = this.track?.update(fit, this.model!)
    if (frameRoute && area) this.view.focusPaper(area.u, area.v, area.widthM, area.heightM, .72)
    this.get('fit-size').textContent = fit ? '지도 크기 ' + Math.round(fit.widthM) + ' × ' + Math.round(fit.heightM) + ' m' : ''
    this.get<HTMLButtonElement>('apply').disabled = !ready && (!this.hadTies || !!(count || data || this.draft!.dem))
    this.get('apply').hidden = !!moving || (!!data?.failure && !count)
    if (moving) {
      const selected = this.ties.indexOf(moving.selected)
      const buttons = this.get('tie-choices').querySelectorAll('button')
      buttons.forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.index) === selected)))
      const point = this.pointLabel(moving.selected, selected)
      this.get('move-hint').textContent = '지도에서 ' + point + '의 올바른 위치를 누르세요. 방향키로도 옮길 수 있습니다.'
      this.get<HTMLButtonElement>('finish-move').disabled = count >= 2 && !ready
    }
    this.get('auto-dem-note').hidden = this.get('elevation').hidden = !!moving || (!ready && !this.draft!.dem)
    this.updateElevation()
  }

  private updateElevation() {
    const { dem } = this.draft!
    const auto = this.input('auto-dem')
    auto.disabled = !!dem
    const enabled = auto.checked && !this.get('auto-dem-options').hidden
    this.get('dem-mode').textContent = dem ? 'GeoTIFF' : enabled ? '자동 · Mapzen' : '등고선만'
    this.get('auto-dem-note').textContent = dem ? '선택한 파일로 표고를 적용합니다.' :
      enabled ? '적용 시 Mapzen에 이 지역의 표고를 요청합니다.' :
        '등고선만으로 추정하면 능선과 계곡이 뒤집힐 수 있습니다.'
    this.get('dem-name').textContent = dem?.name ?? ''
    this.get('remove-dem').hidden = !dem
  }

  private updateHistory() {
    const edits = this.activeEdits
    this.get('edit-history').hidden = !!this.moving || !edits.length
    const history = this.get('history')
    history.replaceChildren()
    edits.forEach((edit, i) => {
      const item = document.createElement('li')
      const label = edit.kind === 'height' ? '고도 ' + edit.meters + ' m'
        : edit.point.lat.toFixed(5) + ', ' + edit.point.lon.toFixed(5)
      item.textContent = this.pointLabel(edit, i) + ' · ' + label
      const remove = document.createElement('button')
      remove.setAttribute('aria-label', item.textContent + ' 삭제')
      remove.append(createElement(X))
      remove.onclick = () => this.removeEdit(edit)
      item.append(remove)
      history.prepend(item)
    })
  }

  private openPoint(point: Point) {
    if (point.u < 0 || point.v < 0 || point.u > 1 || point.v > 1) return
    if (this.aligning) {
      const ties = this.ties
      if (!this.picking && this.showRoute) {
        const tap = this.view.project(point)
        const hit = ties.find(edit => {
          const { x, y } = this.view.project(edit.point)
          return Math.hypot(x - tap.x, y - tap.y) < 11 ||
            (Math.abs(x - tap.x) < 18 && tap.y >= y - 31 && tap.y < y)
        })
        if (hit && hit !== this.moving?.selected) return this.selectTie(hit)
      }
      if (this.moving) return this.placeTie(point)
      if (!this.picking) return
      if (this.track) {
        const { lat, lon } = this.track.point
        if (ties.some(e => e.point.lat === lat && e.point.lon === lon)) {
          this.message('이미 연결된 지점입니다. 다른 위치를 선택하세요.')
          return
        }
        const tie = { ...point, lat, lon }
        if (this.track.selectedVisit) this.visits.set(tie, this.track.selectedVisit)
        this.draft!.edits.push({ kind: 'tie', point: tie })
        this.track.data.failure = undefined
        this.track.nextVisit(this.ties.map(e => e.point))
        this.adding = false
        this.refresh()
        return
      }
    }
    const tie = this.aligning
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
    if (this.aligning && !this.showRoute) return
    if (this.aligning && this.track) {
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
    this.activeEdits.forEach((edit, index) => {
      const { x, y } = this.view.project(edit.point)
      const label = this.pointLabel(edit, index) + (edit.kind === 'height' ? ' · ' + edit.meters + ' m' : '')
      const w = ctx.measureText(label).width + 14
      ctx.fillStyle = edit === this.moving?.selected ? '#b34812' : edit.kind === 'height' ? '#145142' : '#1d589a'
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
