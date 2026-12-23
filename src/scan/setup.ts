import type { ElevationGrid, Model, Settings } from './model'
import type { GpsOrigin } from './dem'
import type { Transform } from './registration'
import type { Scan } from './input'
import type { MapDiscipline } from '../map'

export interface Project {
  scan: Scan
  factor: number
  ratio: number
  settings: Settings
  transform?: Transform
  origin?: GpsOrigin
  grid?: ElevationGrid
  attribution?: string
  // Auto is the default. Preserve the map's own credits when removing a downloaded DEM.
  autoDEM?: false | { mapAttribution?: string }
}

function printedDimensions(crop: Scan['crop'], factor: number, ratio: number, dpi: number) {
  const metres = factor * ratio * .0254 / dpi
  return { widthM: crop.width * metres, heightM: crop.height * metres }
}

const presets = {
  sprint: { ratio: 4000, interval: 2.5 },
  forest: { ratio: 7500, interval: 5 },
}

export function initial(scan: Scan, factor: number, scale: number | MapDiscipline = 10000): Project {
  const { ratio, interval } = typeof scale === 'number' ? { ratio: scale, interval: 5 } : presets[scale]
  return {
    scan, factor, ratio,
    settings: {
      ...printedDimensions(scan.crop, factor, ratio, scan.dpi),
      interval, sensitivity: 'auto', edits: [], invert: false,
    },
  }
}

export function setupDialog(root: ShadowRoot, build: (p: Project, reset: boolean, track?: File) => void) {
  const dialog = root.querySelector<HTMLDialogElement>('#setup')!
  const form = dialog.querySelector('form')!
  const input = (id: string) => form.querySelector<HTMLInputElement>('#' + id)!
  const preview = form.querySelector<HTMLCanvasElement>('#crop')!
  const ctx = preview.getContext('2d')!
  const error = form.querySelector<HTMLElement>('#setting-error')!
  const ratio = input('ratio'), title = input('title'), dpi = input('dpi')
  const interval = input('interval'), sense = input('sensitivity')
  const auto = input('auto-sensitivity')
  const senseValue = form.querySelector<HTMLOutputElement>('#sense-value')!
  const clear = form.querySelector<HTMLButtonElement>('#clear-crop')!
  let current: Project | undefined
  let registered: { widthM: number, heightM: number } | undefined
  let detected: number | undefined
  let crop: Scan['crop']
  let reset = true
  let start: { x: number, y: number } | undefined
  let track: File | undefined
  const file = input('setup-gpx')
  const add = form.querySelector<HTMLButtonElement>('#add-track')!
  const selected = form.querySelector<HTMLElement>('#setup-track-file')!

  function selectTrack(next?: File) {
    track = next
    selected.hidden = !next
    add.hidden = !!next
    selected.querySelector('b')!.textContent = next?.name ?? ''
  }
  add.onclick = () => file.click()
  file.onchange = () => {
    selectTrack(file.files?.[0])
    file.value = ''
  }
  form.querySelector<HTMLButtonElement>('#remove-track')!.onclick = () => selectTrack()

  function sameCrop(original: Scan['crop']) {
    return crop.x === original.x && crop.y === original.y && crop.width === original.width && crop.height === original.height
  }

  function dimensions() {
    if (!current) return { widthM: 0, heightM: 0 }
    if (registered && sameCrop(current.scan.crop)) return registered
    return printedDimensions(crop, current.factor, ratio.valueAsNumber, dpi.valueAsNumber)
  }

  function refresh() {
    if (!current) return
    const { canvas } = current.scan
    ctx.clearRect(0, 0, preview.width, preview.height)
    ctx.drawImage(canvas, 0, 0, preview.width, preview.height)
    const sx = preview.width / canvas.width, sy = preview.height / canvas.height
    ctx.fillStyle = '#182e268f'
    ctx.beginPath()
    ctx.rect(0, 0, preview.width, preview.height)
    ctx.rect(crop.x * sx, crop.y * sy, crop.width * sx, crop.height * sy)
    ctx.fill('evenodd')
    clear.hidden = canvas.width === crop.width && canvas.height === crop.height
    if (!clear.hidden) {
      ctx.strokeStyle = '#31f6ad'
      ctx.lineWidth = 3
      ctx.strokeRect(crop.x * sx, crop.y * sy, crop.width * sx, crop.height * sy)
    }
    const { widthM, heightM } = dimensions()
    form.querySelector('#dimensions')!.textContent = Number.isFinite(widthM) ? '약 ' + Math.round(widthM) + ' × ' + Math.round(heightM) + ' m' : ''
    const estimate = detected !== undefined && sameCrop(current.scan.crop) ? Math.round(detected * 100) + '%' : ''
    const manual = sense.value + '%'
    sense.hidden = auto.checked
    sense.style.setProperty('--pct', manual)
    sense.setAttribute('aria-valuetext', manual)
    senseValue.value = auto.checked ? estimate : manual
  }

  function point(e: PointerEvent) {
    const rect = preview.getBoundingClientRect()
    const { width, height } = current!.scan.canvas
    return {
      x: Math.round(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * width),
      y: Math.round(Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)) * height),
    }
  }

  preview.onpointerdown = e => {
    if (!current || !e.isPrimary) return
    preview.setPointerCapture(e.pointerId)
    start = point(e)
  }
  preview.onpointermove = e => {
    if (!start || !e.isPrimary) return
    const { x, y } = point(e)
    crop = { x: Math.min(x, start.x), y: Math.min(y, start.y), width: Math.abs(x - start.x), height: Math.abs(y - start.y) }
    refresh()
  }
  preview.onlostpointercapture = () => { start = undefined }
  clear.onclick = () => {
    if (!current) return
    const { width, height } = current.scan.canvas
    crop = { x: 0, y: 0, width, height }
    refresh()
  }
  form.oninput = () => { error.textContent = ''; refresh() }
  form.onsubmit = e => {
    e.preventDefault()
    if (!current) return
    const { widthM, heightM } = dimensions()
    if (!title.value.trim()) { error.textContent = '지도 이름을 입력하세요.'; return }
    if (Math.min(crop.width, crop.height) < 64 || Math.max(crop.width, crop.height) > Math.min(crop.width, crop.height) * 12) {
      error.textContent = '가로와 세로가 각각 64픽셀 이상이고 비율이 12배 이내인 영역을 선택하세요.'
      return
    }
    if (Math.min(widthM, heightM) < 10 || Math.max(widthM, heightM) > 100000) {
      error.textContent = '실제 지도 크기가 10m~100km 범위인지 축척과 DPI를 확인하세요.'
      return
    }
    const changed = !sameCrop(current.scan.crop)
    const settings: Settings = {
      ...current.settings, interval: interval.valueAsNumber, sensitivity: auto.checked ? 'auto' : sense.valueAsNumber / 100,
      ...printedDimensions(crop, current.factor, ratio.valueAsNumber, dpi.valueAsNumber),
    }
    if (changed) {
      settings.edits = []
      settings.dem = undefined
    }
    const scan = { ...current.scan, crop, name: title.value.trim(), dpi: dpi.valueAsNumber }
    dialog.close()
    const next = { ...current, scan, ratio: ratio.valueAsNumber, settings }
    if (changed) {
      if (current.autoDEM) {
        next.attribution = current.autoDEM.mapAttribution
        delete next.autoDEM
      }
      delete next.transform
      delete next.origin
      delete next.grid
    }
    build(next, reset || changed, track)
  }
  dialog.onclose = () => { current = undefined; selectTrack() }
  return (project: Project, { model, gpx }: { model?: Model, gpx?: File }) => {
    current = project
    form.querySelector<HTMLElement>('#setup-track')!.hidden = !!model
    form.querySelector<HTMLElement>('#flat-option')!.hidden = !!model
    input('start-flat').checked = false
    selectTrack(gpx)
    const calibrated = project.transform || project.settings.edits.some(e => e.kind === 'tie')
    registered = model && calibrated ? { widthM: model.widthM, heightM: model.heightM } : undefined
    reset = !model
    const { canvas } = project.scan
    crop = project.scan.crop
    const scale = 680 / Math.max(canvas.width, canvas.height)
    preview.width = Math.round(canvas.width * scale)
    preview.height = Math.round(canvas.height * scale)
    title.value = project.scan.name
    ratio.value = String(project.ratio)
    dpi.value = String(project.scan.dpi)
    interval.value = String(project.settings.interval)
    const { sensitivity } = project.settings
    auto.checked = sensitivity === 'auto'
    detected = auto.checked ? model?.sensitivity : undefined
    const manual = sensitivity === 'auto' ? detected ?? .5 : sensitivity
    sense.value = String(Math.round(manual * 100))
    error.textContent = ''
    form.querySelector('#crop-help')!.textContent = '드래그로 범례와 여백을 잘라내고 실제 축척과 DPI를 확인하세요.' +
      (registered ? ' 연결된 지도는 기준점 사이 거리로 크기를 정합니다.' : '') +
      (project.settings.edits.length || registered ? ' 영역을 바꾸면 보정과 연결이 초기화됩니다.' : '')
    refresh()
    dialog.showModal()
  }
}
