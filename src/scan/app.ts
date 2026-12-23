import { editorPage } from './page'
import {
  ArrowLeft, Box, Check, ChevronUp, CircleHelp, createElement, createIcons, Download, FileUp, Footprints,
  House, Layers, LoaderCircle, Map, Maximize, Minimize, Minus, Mountain, Mouse, PencilLine,
  Plus, Route, Scan, Settings2, Spline, Trees, Undo2, Upload, X,
} from 'lucide'
import { decode } from './input'
import { initial, setupDialog, type Project } from './setup'
import { extent, type Model } from './model'
import { ScanView, type Display, type Layer } from './view'
import { Matching } from './matching'
import { defaults, reconstruct, selectedHeights, type Options, type Workspace } from './workspace'
import { registerScan } from './registration'
import { Editor } from './editor'
import { ContourInspector } from './inspector'
import { applyElevation } from './auto-dem'
import type { PunchTiming } from './punches'
import type { MapDiscipline } from '../map'

export interface EditorOptions {
  map?: Workspace
  /** Set the initial scale and contour interval for newly imported scans. */
  discipline?: MapDiscipline
  /** Official cumulative times for the runner whose GPX is being aligned. */
  timing?: PunchTiming
  controls?: [number, number][]
  previewLeg?: number
  saveLabel?: string
  onBuild?: (project: Project) => void | Promise<void>
  onSave?: (work: Workspace, preview: boolean) => void | Promise<void>
  onClose?: () => void
  onError?: (error: Error) => void
}

export function mountEditor(host: HTMLElement, config: EditorOptions = {}) {
  const root = editorPage(host)
  const controls = config.controls ?? []
  const matchingEnabled = controls.length >= 2
  const get = <T extends HTMLElement = HTMLElement>(id: string) => root.getElementById(id) as T
  const input = (id: string) => get<HTMLInputElement>(id)
  const button = (id: string) => get<HTMLButtonElement>(id)
  const busy = get('busy')
  const marks = get<HTMLCanvasElement>('marks')
  const canvas = get<HTMLCanvasElement>('scene')
  const modes = Array.from(root.querySelectorAll<HTMLButtonElement>('#map-modes button'))
  let model: Model
  let project: Project
  let view: ScanView
  let editor: Editor
  let inspector: ContourInspector
  let matching: Matching
  let work: Workspace
  type Panel = 'settings' | 'editor' | 'matching' | 'review'
  let current: Panel = 'settings'
  let scale = 1
  let rulerScale = 0
  let layer: Layer = 'land'
  let beforeReview: Layer = 'land'
  let toast = 0
  let task: AbortController | undefined
  let destroyed = false

  createIcons({ root, icons: {
    ArrowLeft, Box, Check, ChevronUp, CircleHelp, Download, FileUp, Footprints, House, Layers,
    LoaderCircle, Map, Maximize, Minus, Mountain, Mouse, PencilLine, Plus, Route, Scan, Settings2,
    Spline, Trees, Undo2, Upload, X,
  } })
  const configure = setupDialog(root, (project, reset, file) => build(project, reset, undefined, file))

  function message(text: string) {
    clearTimeout(toast)
    const element = get('message')
    element.textContent = text
    element.hidden = false
    toast = window.setTimeout(() => element.hidden = true, 6200)
  }

  function loading(text = '') {
    busy.hidden = !text
    busy.querySelector('span')!.textContent = text
    get('sidebar').inert = !!text || !model
    const disabled = !!text || !model || current !== 'settings'
    button('upload').disabled = !!text || current !== 'settings'
    button('use-map').disabled = disabled
    button('use-map').hidden = !config.onSave || !model
    get('sidebar').hidden = !model
    get('empty').hidden = !!text || !!model
    for (const b of modes) b.disabled = disabled
    for (const b of root.querySelectorAll<HTMLButtonElement>('#tools button')) b.disabled = !model
  }

  function fail(error: unknown) {
    if (destroyed) return
    loading()
    const reason = error instanceof Error ? error : new Error('지도를 열 수 없습니다.')
    message(reason.message)
    config.onError?.(reason)
  }

  function renderMarks() {
    if (!model) return
    const width = current === 'editor' ? editor.previewWidthM : undefined
    const pixelsPerMeter = width ? scale * model.widthM / width : scale
    if (pixelsPerMeter !== rulerScale) {
      rulerScale = pixelsPerMeter
      const power = 10 ** Math.floor(Math.log10(110 / rulerScale))
      const meters = [5, 2, 1].find(n => n * power * rulerScale <= 110)! * power
      get('scale').style.width = meters * rulerScale + 'px'
      get('scale').innerHTML = '<span>' + Number(meters.toPrecision(3)) + ' m</span>'
    }
    const ctx = marks.getContext('2d')!
    const ratio = Math.min(devicePixelRatio, 2)
    if (marks.width !== canvas.width || marks.height !== canvas.height) {
      marks.width = canvas.width
      marks.height = canvas.height
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, marks.clientWidth, marks.clientHeight)
    if (current === 'editor') editor.render(ctx, scale)
    if (current === 'matching') matching.render(ctx)
    if (current === 'review') inspector.render(ctx, scale)
  }

  function onView(pixelsPerMeter: number, yaw: number) {
    scale = pixelsPerMeter
    get('compass').querySelector('svg')!.style.transform = 'rotate(' + yaw + 'rad)'
    renderMarks()
  }

  function options(): Options {
    return {
      source: get<HTMLSelectElement>('elevation-source').value as Options['source'],
      exaggeration: input('boost').valueAsNumber,
      trees: input('trees').checked, landmarks: input('landmarks').checked,
      contours: input('contours').checked, course: input('course').checked,
    }
  }

  function updateBoost() {
    const boost = input('boost')
    const label = boost.valueAsNumber === 0 ? '0× 평면' : boost.value + '×'
    get('boost-value').textContent = label
    boost.setAttribute('aria-valuetext', label)
    boost.style.setProperty('--pct', boost.valueAsNumber / Number(boost.max) * 100 + '%')
  }

  function display(): Display {
    const flat = layer === 'flat'
    const land = layer === 'land'
    const settings = options()
    const { source } = settings
    const base = source === 'dem'
    const assisted = !!model.reference && source !== 'scan'
    const heights = selectedHeights(model, source)
    modes.forEach(b => b.setAttribute('aria-pressed', String(b.value === layer)))
    for (const id of ['trees', 'landmarks', 'course']) input(id).disabled = !land
    input('boost').disabled = get<HTMLSelectElement>('elevation-source').disabled = button('export').disabled = flat
    updateBoost()
    get('how').querySelector('span')!.textContent = current === 'matching' ? '번호를 선택하고 원본에서 컨트롤 중심을 누르세요' :
      current === 'editor' ? '드래그로 이동 · 휠로 확대' :
      current === 'review' ? '등고선을 눌러 고도 확인 · 드래그로 이동 · 휠로 확대' :
      flat ? '클릭으로 높이 확인 · 드래그로 이동 · 휠로 확대' : '클릭으로 높이 확인 · 드래그로 회전 · 우클릭 드래그로 이동 · 휠로 확대'
    const { min, max } = extent(heights)
    const anchored = project.settings.edits.some(e => e.kind === 'height')
    get('range-label').textContent = assisted || anchored ? '추정 고도' : '상대 높이'
    get('range').textContent = Math.round(min) + ' – ' + Math.round(max) + ' m'
    get('method').textContent = base ? '표고 자료 원본' : anchored ? '입력 고도 우선' :
      !model.coverage ? assisted ? '평균 표고' : '등고선 없음' : assisted ? '등고선 기준 · 표고 참고' : '지도 등고선'
    const warning = base || settings.exaggeration === 0 ? '' : assisted && project.settings.invert ?
      '복원한 지형의 높낮이가 뒤집혀 있습니다. 지형 보정에서 높낮이 뒤집기를 확인하세요.' :
      !model.coverage && assisted && !anchored ? '등고선을 찾지 못해 평균 표고로 평평하게 표시합니다. 감도를 조정하거나 기준 고도를 찍어 주세요.' :
      !model.coverage ? '갈색 등고선을 찾지 못했습니다. 감도를 조정하거나 기준 고도를 찍어 주세요.' :
      !assisted && !anchored ? '등고선만으로 추정해 능선과 계곡이 뒤집힐 수 있습니다. 표고 자료와 비교하거나 기준 고도를 입력하세요.' : ''
    get('warning').textContent = warning
    get('warning').hidden = !warning
    return { ...settings, contours: current !== 'review' && settings.contours, layer, heights }
  }

  function panel(next: Panel, tool?: 'tie') {
    if (current === 'editor') editor.stop()
    if (current === 'matching') matching.stop()
    const reviewing = current === 'review'
    if (reviewing) inspector.stop()
    if (next === 'review') beforeReview = layer
    current = next
    const configuring = next === 'settings'
    get('editor').hidden = button('apply').hidden = next !== 'editor'
    get('map-modes').hidden = next === 'review' || next === 'editor'
    get('contour-review').hidden = button('close-review').hidden = next !== 'review'
    get('matching').hidden = button('cancel-matching').hidden = button('finish-matching').hidden = next !== 'matching'
    get('settings').hidden = button('edit').hidden = button('export').hidden = !configuring
    get('summary').setAttribute('aria-expanded', String(!configuring))
    root.querySelector('.scroll')!.scrollTop = 0
    layer = configuring ? (reviewing ? beforeReview : 'land') : 'flat'
    loading()
    if (next === 'editor') editor.start(project, { ...model, heights: display().heights }, tool)
    if (next === 'matching') {
      const { width, height } = project.scan.crop
      matching.start(controls, work.matches, width / height)
    }
  }

  function changePanel(next: Panel, tool?: 'tie') {
    panel(next, tool)
    const state = display()
    view.update(state)
    if (next === 'review') {
      inspector.start(model, state.heights, project.settings.interval, get('method').textContent!)
    } else renderMarks()
  }

  function show(next: Workspace, reset: boolean) {
    work = next
    project = work.project
    model = work.model
    const { scan, settings, ratio } = project
    panel('settings')
    input('boost').value = String(work.options.exaggeration)
    for (const id of ['trees', 'landmarks', 'course', 'contours'] as const) input(id).checked = work.options[id]
    get<HTMLSelectElement>('elevation-source').value = model.reference ? work.options.source : 'guided'
    const ready = !!project.transform
    get('registration').hidden = !matchingEnabled || (ready && !work.matches.length)
    get('alignment').textContent = ready ? '컨트롤 ' + work.matches.length + '개 연결' :
      '현재 코스와 같은 지도라면 컨트롤을 두 곳 이상 지정하세요.'
    const leg = config.previewLeg
    const preview = get('preview-leg')
    preview.hidden = !config.onSave || !ready || leg === undefined || !controls[leg] || !controls[leg + 1]
    if (leg !== undefined && !preview.hidden) {
      const start = leg === 0 ? '출발' : leg + '번'
      const finish = leg + 1 === controls.length - 1 ? '도착' : (leg + 1) + '번'
      preview.querySelector('span')!.textContent = start + ' → ' + finish + ' 구간부터 재생'
    }
    const ties = settings.edits.filter(e => e.kind === 'tie').length
    const residual = ties > 2 && model.residual !== undefined ? ' · 오차 ' + model.residual.toFixed(1) + ' m' : ''
    get('gps').querySelector('span')!.textContent = ties >= 2 ? 'GPS 기준점 ' + ties + '개' + residual :
      project.origin ? 'GPS 좌표 연결됨' : '지도 위치 맞추기'
    get('use-map').querySelector('span')!.textContent = !matchingEnabled ? config.saveLabel ?? '지도 저장' :
      ready ? '리플레이에 적용' : '컨트롤 맞추기'
    get('compare').hidden = !model.reference
    get('source').textContent = project.autoDEM ? '자동 표고 · Mapzen Terrain Tiles' : project.attribution ?? '내 기기에서 분석한 지도'
    get('source').title = project.attribution ?? ''
    get('map-name').textContent = scan.name
    get('map-name').title = scan.name
    get('map-scale').textContent = '1 : ' + ratio.toLocaleString('en-US') + ' · 등고선 ' + settings.interval + ' m'
    const { sensitivity } = settings
    const applied = sensitivity === 'auto' ? model.sensitivity : sensitivity
    get('map-sensitivity').textContent = applied === undefined ? '—' :
      (sensitivity === 'auto' ? '자동 · ' : '') + Math.round(applied * 100) + '%'
    get('size').textContent = Math.round(model.widthM).toLocaleString('en-US') + ' × ' + Math.round(model.heightM).toLocaleString('en-US') + ' m'
    const thumb = get<HTMLCanvasElement>('thumb')
    const { x, y, width, height } = scan.crop
    const side = Math.min(width, height) * .5
    const ctx = thumb.getContext('2d')!
    ctx.clearRect(0, 0, 144, 144)
    ctx.drawImage(scan.canvas, x + (width - side) / 2, y + (height - side) / 2, side, side, 0, 0, 144, 144)
    view.load(model, work.original, display(), reset)
  }

  function begin(text: string) {
    task?.abort()
    task = new AbortController()
    get('message').hidden = true
    loading(text)
    return task.signal
  }

  async function loadTrack(file?: File, gpxOnly = false) {
    const signal = begin('GPX 경로와 컨트롤 원을 맞추는 중…')
    try {
      await editor.loadTrack(file, signal, config.timing, gpxOnly)
      if (!signal.aborted) loading()
    } catch (error) {
      if (!signal.aborted) fail(error)
    }
  }

  async function build(next: Project, reset: boolean, matches = reset ? [] : work.matches, file?: File) {
    const settings = reset ? { ...defaults } : options()
    if (reset) {
      // A new crop resets registration but keeps the current vertical scale.
      if (next.scan.canvas === project?.scan.canvas) settings.exaggeration = input('boost').valueAsNumber
      else if (input('start-flat').checked) settings.exaggeration = 0
    }
    const signal = begin('스캔의 색상을 분석하는 중')
    try {
      if (current === 'editor' && editor.aligning) {
        next = await applyElevation(project, next.settings, input('auto-dem').checked, signal, loading)
        if (signal.aborted) return
      }
      await config.onBuild?.(next)
      if (signal.aborted) return
      const result = await reconstruct(next, loading, signal)
      if (signal.aborted) return
      if (!reset && current === 'editor' &&
          (settings.source === 'dem' || next.settings.dem !== project.settings.dem)) settings.source = 'guided'
      show({ ...result, matches, options: settings }, reset)
      if (file) {
        changePanel('editor', 'tie')
        await loadTrack(file)
      }
    } catch (error) {
      if (!signal.aborted) {
        if (current === 'editor' && editor.aligning) editor.showElevationOptions()
        fail(error)
      }
    }
  }

  async function open(files: File[]) {
    if (!files.length) return
    const maps = files.filter(file => !/\.gpx$/i.test(file.name))
    const gpx = files.find(file => /\.gpx$/i.test(file.name))
    if (maps.length !== 1 || files.length > 2) {
      message('지도 한 장과 보정용 GPX 한 개를 선택하거나 지도 한 장만 선택하세요.')
      return
    }
    const signal = begin('스캔 파일을 여는 중')
    try {
      const { scan, factor } = await decode(maps[0])
      if (signal.aborted) return
      loading()
      configure(initial(scan, factor, config.discipline), { gpx })
    } catch (error) {
      if (!signal.aborted) fail(error)
    }
  }

  async function apply(preview: boolean) {
    if (matchingEnabled && !project.transform) return changePanel('matching')
    const signal = begin('지도를 저장하는 중')
    try {
      await config.onSave?.({ ...work, options: options() }, preview)
      if (!signal.aborted) loading()
    } catch (error) {
      if (!signal.aborted) fail(error)
    }
  }

  function start() {
    view = new ScanView(canvas, onView)
    editor = new Editor(root, view, renderMarks, message)
    inspector = new ContourInspector(root, view, renderMarks, message)
    matching = new Matching(root, view, renderMarks, message)
    get('back').hidden = !config.onClose
    get('back').onclick = () => current === 'review' ? changePanel('settings') : config.onClose?.()
    get('use-map').onclick = () => apply(false)
    get('preview-leg').onclick = () => apply(true)
    let press: PointerEvent | undefined
    canvas.addEventListener('pointerdown', e => { press = e.isPrimary && e.button === 0 ? e : undefined })
    canvas.addEventListener('pointerup', e => {
      if (!model || (current !== 'settings' && current !== 'review') || !busy.hidden || !press || press.pointerId !== e.pointerId ||
          Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) > 4) return
      const rect = canvas.getBoundingClientRect()
      if (current === 'review') return inspector.pick(view.point(e.clientX - rect.left, e.clientY - rect.top), scale)
      const height = view.inspect(e.clientX - rect.left, e.clientY - rect.top)
      if (height !== undefined) message(get('range-label').textContent + ' ' + height.toFixed(1) + ' m')
    })
    get('upload').onclick = get('choose').onclick = () => input('file').click()
    input('file').onchange = () => {
      open(Array.from(input('file').files ?? []))
      input('file').value = ''
    }
    const track = input('fit-file')
    get('choose-track').onclick = () => track.click()
    get('punch-apply').onclick = () => loadTrack()
    get('gpx-only').onclick = () => loadTrack(undefined, true)
    track.onchange = () => {
      const file = track.files?.[0]
      track.value = ''
      if (file) loadTrack(file)
    }
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-close]')) b.onclick = () => b.closest('dialog')!.close()
    get('configure').onclick = () => configure(project, { model })
    get('help').onclick = get('source').onclick = () => get<HTMLDialogElement>('guide').showModal()
    get('summary').onclick = () => {
      const summary = get('summary')
      summary.setAttribute('aria-expanded', String(summary.getAttribute('aria-expanded') !== 'true'))
    }
    for (const b of modes) b.onclick = () => {
      layer = b.value as Layer
      view.update(display())
    }
    for (const id of ['trees', 'landmarks', 'course', 'contours', 'elevation-source']) input(id).onchange = () => view.update(display())
    input('boost').oninput = updateBoost
    input('boost').onchange = () => view.update(display())
    get('plus').onclick = () => view.zoom(1.4)
    get('minus').onclick = () => view.zoom(1 / 1.4)
    get('fit').onclick = () => view.fit()
    get('compass').onclick = () => view.north()
    const full = get('full')
    full.hidden = !document.fullscreenEnabled
    full.onclick = () => (root.fullscreenElement ? document.exitFullscreen() : get('stage').requestFullscreen()).catch(fail)
    get('stage').addEventListener('fullscreenchange', () => {
      full.replaceChildren(createElement(root.fullscreenElement ? Minimize : Maximize))
      full.title = root.fullscreenElement ? '전체 화면 종료' : '전체 화면'
      full.setAttribute('aria-label', full.title)
    })
    get('edit').onclick = () => changePanel('editor')
    get('review').onclick = () => changePanel('review')
    get('close-review').onclick = () => changePanel('settings')
    get('gps').onclick = () => changePanel('editor', 'tie')
    get('match').onclick = () => changePanel('matching')
    get('cancel-edit').onclick = get('cancel-matching').onclick = () => changePanel('settings')
    get('finish-matching').onclick = () => {
      const matches = matching.result()
      if (!matches) return
      const { width, height } = project.scan.crop
      const { transform } = registerScan(matches, controls, width / height)
      const { origin, grid } = config.map?.project ?? {}
      build({ ...project, transform, origin, grid }, false, matches)
    }
    get('apply').onclick = () => {
      const settings = editor.result()
      if (settings) build({ ...project, settings }, false)
    }
    get('export').onclick = async () => {
      const signal = begin('3D 모델을 저장하는 중')
      try {
        const file = await view.export()
        if (signal.aborted) return
        const link = document.createElement('a')
        link.download = project.scan.name + '.glb'
        link.href = URL.createObjectURL(file)
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      } catch {
        if (!signal.aborted) message('모델을 저장하지 못했습니다. 레이어를 줄여 다시 시도하세요.')
      } finally {
        if (!signal.aborted) loading()
      }
    }
    const layout = get('layout')
    layout.ondragover = e => {
      e.preventDefault()
      if (e.dataTransfer?.types.includes('Files') && !button('upload').disabled && !root.querySelector('dialog[open]')) {
        get('drop').hidden = false
      }
    }
    layout.ondragleave = e => { if (!layout.contains(e.relatedTarget as Node)) get('drop').hidden = true }
    layout.ondrop = e => {
      e.preventDefault()
      get('drop').hidden = true
      if (e.dataTransfer && !root.querySelector('dialog[open]') && !button('upload').disabled) {
        open(Array.from(e.dataTransfer.files))
      }
    }
  }

  function destroy() {
    if (destroyed) return
    destroyed = true
    task?.abort()
    clearTimeout(toast)
    view?.destroy()
    for (const dialog of root.querySelectorAll<HTMLDialogElement>('dialog[open]')) dialog.close()
    root.replaceChildren()
  }

  try {
    start()
    if (config.map) show(config.map, true)
    else loading()
  } catch (error) {
    destroy()
    const reason = error instanceof Error ? error : new Error('3D 지도를 열 수 없습니다.')
    const notice = document.createElement('p')
    notice.setAttribute('role', 'alert')
    notice.textContent = reason.message
    root.append(notice)
    config.onError?.(reason)
    return { destroy: () => notice.remove() }
  }

  return { destroy }
}
