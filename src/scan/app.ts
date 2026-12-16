import { host, root } from './page'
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
import { defaults, forReplay, reconstruct, sampleProject, selectedHeights, type Options, type ReplayMap, type Workspace } from './workspace'
import type { Race } from '../race'
import { Editor } from './editor'

const get = <T extends HTMLElement = HTMLElement>(id: string) => root.getElementById(id) as T
const input = (id: string) => get<HTMLInputElement>(id)
const button = (id: string) => get<HTMLButtonElement>(id)
const busy = get('busy')
const marks = get<HTMLCanvasElement>('marks')
const canvas = get<HTMLCanvasElement>('scene')
const modes = Array.from(root.querySelectorAll<HTMLButtonElement>('.modes button'))
let model: Model
let project: Project
let view: ScanView
let editor: Editor
let matching: Matching
let race: Race
let work: Workspace
type Panel = 'settings' | 'editor' | 'matching'
let current: Panel = 'settings'
let scale = 1
let layer: Layer = 'land'
let toast = 0
let task: AbortController | undefined

createIcons({ root, icons: {
  ArrowLeft, Box, Check, ChevronUp, CircleHelp, Download, FileUp, Footprints, House, Layers,
  LoaderCircle, Map, Maximize, Minus, Mountain, Mouse, PencilLine, Plus, Route, Scan, Settings2,
  Spline, Trees, Undo2, Upload, X,
} })
const configure = setupDialog(root, build)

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
  button('use-map').disabled = button('upload').disabled = disabled
  for (const b of modes) b.disabled = disabled
  for (const b of root.querySelectorAll<HTMLButtonElement>('#tools button')) b.disabled = !model
}

function fail(error: unknown) {
  loading()
  message(error instanceof Error ? error.message : '지도를 열 수 없습니다.')
}

function renderMarks() {
  if (!model) return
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
}

function onView(pixelsPerMeter: number, yaw: number) {
  scale = pixelsPerMeter
  const power = 10 ** Math.floor(Math.log10(110 / scale))
  const meters = [5, 2, 1].find(n => n * power * scale <= 110)! * power
  get('scale').style.width = meters * scale + 'px'
  get('scale').innerHTML = '<span>' + Number(meters.toPrecision(3)) + ' m</span>'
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

function display(): Display {
  const flat = layer === 'flat'
  const land = layer === 'land'
  const { source } = options()
  const base = source === 'dem'
  const assisted = !!model.reference && source !== 'scan'
  const heights = selectedHeights(model, source)
  modes.forEach(b => b.setAttribute('aria-pressed', String(b.value === layer)))
  for (const id of ['trees', 'landmarks', 'course']) input(id).disabled = !land
  input('boost').disabled = get<HTMLSelectElement>('elevation-source').disabled = button('export').disabled = flat
  const boost = input('boost')
  get('boost-value').textContent = boost.value + '×'
  boost.style.setProperty('--pct', (boost.valueAsNumber - 1) * 50 + '%')
  get('how').querySelector('span')!.textContent = current === 'matching' ? '번호를 선택하고 원본에서 컨트롤 중심을 누르세요' :
    current === 'editor' ? '원본 위에 보정할 위치를 표시하세요' :
    flat ? '클릭으로 높이 확인 · 드래그로 이동 · 휠로 확대' : '클릭으로 높이 확인 · 드래그로 회전 · 우클릭 드래그로 이동 · 휠로 확대'
  const { min, max } = extent(heights)
  const anchored = project.settings.edits.some(e => e.kind === 'height')
  get('range-label').textContent = assisted || anchored ? '추정 고도' : '상대 높이'
  get('range').textContent = Math.round(min) + ' – ' + Math.round(max) + ' m'
  get('method').textContent = base ? '표고 자료 원본' : anchored ? '지도 기준점 우선' :
    !model.coverage ? assisted ? '표고 자료' : '등고선 없음' : assisted ? '지도 등고선 우선' : '지도 등고선'
  const warning = !model.coverage ? '갈색 등고선을 찾지 못했습니다. 감도를 조정하거나 기준 고도를 찍어 주세요.' :
    !assisted && !anchored ? '스캔에서 추정한 높이입니다. 지도에 적힌 고도를 직접 보정에서 지정하세요.' :
    model.residual !== undefined && project.settings.edits.filter(e => e.kind === 'tie').length >= 3
      ? '기준점 정렬 오차 약 ' + model.residual.toFixed(1) + ' m' : ''
  get('warning').textContent = warning
  get('warning').hidden = !warning
  return { ...options(), layer, heights }
}

function panel(next: Panel) {
  if (current === 'editor') editor.stop()
  if (current === 'matching') matching.stop()
  current = next
  const configuring = next === 'settings'
  get('editor').hidden = button('apply').hidden = next !== 'editor'
  get('matching').hidden = button('cancel-matching').hidden = button('finish-matching').hidden = next !== 'matching'
  get('settings').hidden = button('edit').hidden = button('export').hidden = !configuring
  get('summary').setAttribute('aria-expanded', String(!configuring))
  root.querySelector('.scroll')!.scrollTop = 0
  layer = configuring ? 'land' : 'flat'
  loading()
  if (next === 'editor') editor.start(project.settings, { ...model, heights: display().heights })
  if (next === 'matching') {
    const { width, height } = project.scan.crop
    matching.start(race.data.controls, work.matches, width / height)
  }
}

function changePanel(next: Panel) {
  panel(next)
  view.update(display())
  renderMarks()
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
  const ready = scan.sample || work.matches.length >= 2
  get('registration').hidden = scan.sample
  get('alignment').textContent = ready ? '도솔산 M21E · ' + work.matches.length + '개 지점 연결' :
    '도솔산 M21E 경기와 같은 지도라면 컨트롤을 두 곳 이상 지정하세요.'
  get('preview-leg').hidden = !ready
  get('use-map').querySelector('span')!.textContent = ready ? '리플레이에 적용' : '컨트롤 맞추기'
  get('compare').hidden = !model.reference
  get('source').textContent = scan.sample ? '© 대한오리엔티어링연맹 · Copernicus DEM' :
    model.reference && !settings.dem ? '내 지도 · Copernicus DEM' : '내 기기에서 분석한 지도'
  get('map-name').textContent = scan.name
  get('map-name').title = scan.name
  get('sample').hidden = !scan.sample
  get('map-scale').textContent = '1 : ' + ratio.toLocaleString('en-US') + ' · 등고선 ' + settings.interval + ' m'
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

async function build(next: Project, reset: boolean, matches = reset ? [] : work.matches) {
  const signal = begin('스캔의 색상을 분석하는 중')
  try {
    const result = await reconstruct(next, race, matches, loading, signal)
    if (signal.aborted) return
    const settings = reset ? defaults : options()
    if (!reset && current === 'editor' && settings.source === 'dem') settings.source = 'guided'
    show({ ...result, matches, options: settings }, reset)
  } catch (error) {
    if (!signal.aborted) fail(error)
  }
}

async function open(file?: File) {
  const signal = begin(file ? '스캔 파일을 여는 중' : '도솔산 지도를 여는 중')
  try {
    if (!file) {
      const sample = await sampleProject()
      if (!signal.aborted) build(sample, true)
      return
    }
    const { scan, factor } = await decode(file)
    if (signal.aborted) return
    loading()
    configure(initial(scan, factor), true)
  } catch (error) {
    if (!signal.aborted) fail(error)
  }
}

function start(commit: (map: ReplayMap, leg: boolean) => void, back: () => void) {
  view = new ScanView(canvas, onView)
  editor = new Editor(view, renderMarks, message)
  matching = new Matching(root, view, renderMarks, message)
  function apply(leg: boolean) {
    if (!work.project.scan.sample && !work.matches.length) return changePanel('matching')
    try {
      commit(forReplay({ ...work, options: options() }, race.data), leg)
    } catch (error) { fail(error) }
  }
  get('back').onclick = back
  get('use-map').onclick = () => apply(false)
  get('preview-leg').onclick = () => apply(true)
  let press: PointerEvent | undefined
  canvas.addEventListener('pointerdown', e => { press = e.isPrimary && e.button === 0 ? e : undefined })
  canvas.addEventListener('pointerup', e => {
    if (!model || current !== 'settings' || !busy.hidden || !press || press.pointerId !== e.pointerId ||
        Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) > 4) return
    const rect = canvas.getBoundingClientRect()
    const height = view.inspect(e.clientX - rect.left, e.clientY - rect.top)
    if (height !== undefined) message(get('range-label').textContent + ' ' + height.toFixed(1) + ' m')
  })
  get('upload').onclick = () => input('file').click()
  input('file').onchange = () => {
    const file = input('file').files?.[0]
    if (file) open(file)
    input('file').value = ''
  }
  for (const b of root.querySelectorAll<HTMLButtonElement>('[data-close]')) b.onclick = () => b.closest('dialog')!.close()
  get('configure').onclick = () => {
    const calibrated = work.matches.length || project.settings.dem
    configure(project, false, calibrated ? { widthM: model.widthM, heightM: model.heightM } : undefined)
  }
  get('load-sample').onclick = () => { get<HTMLDialogElement>('setup').close(); open() }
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
  input('boost').oninput = () => {
    get('boost-value').textContent = input('boost').value + '×'
    input('boost').style.setProperty('--pct', (input('boost').valueAsNumber - 1) * 50 + '%')
  }
  input('boost').onchange = () => view.update(display())
  get('plus').onclick = () => view.zoom(1.4)
  get('minus').onclick = () => view.zoom(1 / 1.4)
  get('fit').onclick = () => view.fit()
  get('compass').onclick = () => view.north()
  const full = get('full')
  full.hidden = !document.fullscreenEnabled
  full.onclick = () => document.fullscreenElement ? document.exitFullscreen() : get('stage').requestFullscreen()
  document.addEventListener('fullscreenchange', () => {
    full.replaceChildren(createElement(root.fullscreenElement ? Minimize : Maximize))
    full.title = root.fullscreenElement ? '전체 화면 종료' : '전체 화면'
    full.setAttribute('aria-label', full.title)
  })
  get('edit').onclick = () => changePanel('editor')
  get('match').onclick = () => changePanel('matching')
  get('cancel-edit').onclick = get('cancel-matching').onclick = () => changePanel('settings')
  get('finish-matching').onclick = () => {
    const matches = matching.result()
    if (matches) build(project, false, matches)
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
  host.ondragover = e => {
    e.preventDefault()
    if (e.dataTransfer?.types.includes('Files') && !root.querySelector('dialog[open]')) get('drop').hidden = false
  }
  host.ondragleave = e => { if (!e.relatedTarget) get('drop').hidden = true }
  host.ondrop = e => {
    e.preventDefault()
    const file = e.dataTransfer?.files[0]
    get('drop').hidden = true
    if (file && !root.querySelector('dialog[open]') && !button('upload').disabled) open(file)
  }
}

export function enter(active: ReplayMap, data: Race, commit: (map: ReplayMap, leg: boolean) => void, back: () => void) {
  race = data
  host.hidden = false
  if (!view) start(commit, back)
  view.resize()
  show(active, true)
  get('back').focus()
}

export function leave() {
  task?.abort()
  if (current !== 'settings') panel('settings')
  for (const dialog of root.querySelectorAll<HTMLDialogElement>('dialog[open]')) dialog.close()
  get('drop').hidden = get('message').hidden = host.hidden = true
}
