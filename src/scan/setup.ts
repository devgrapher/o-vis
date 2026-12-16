import type { Settings } from './model'
import type { Scan } from './input'

export interface Project {
  scan: Scan
  factor: number
  ratio: number
  settings: Settings
}

export function initial(scan: Scan, factor: number): Project {
  return {
    scan, factor, ratio: scan.sample ? 7500 : 10000,
    settings: {
      widthM: 1104, heightM: 2227, interval: 5, sensitivity: .5,
      sample: scan.sample, edits: [], invert: false,
    },
  }
}

export function setupDialog(root: ShadowRoot, build: (p: Project, reset: boolean) => void) {
  const dialog = root.querySelector<HTMLDialogElement>('#setup')!
  const form = dialog.querySelector('form')!
  const input = (id: string) => form.querySelector<HTMLInputElement>('#' + id)!
  const preview = form.querySelector<HTMLCanvasElement>('#crop')!
  const ctx = preview.getContext('2d')!
  const error = form.querySelector<HTMLElement>('#setting-error')!
  const ratio = input('ratio'), title = input('title'), dpi = input('dpi')
  const interval = input('interval'), sense = input('sensitivity')
  const clear = form.querySelector<HTMLButtonElement>('#clear-crop')!
  let current: Project | undefined
  let registered: { widthM: number, heightM: number } | undefined
  let crop: Scan['crop']
  let reset = true
  let start: { x: number, y: number } | undefined

  function dimensions() {
    if (!current) return { widthM: 0, heightM: 0 }
    const m = current.factor * ratio.valueAsNumber * .0254 / dpi.valueAsNumber
    if (current.scan.sample) return { widthM: 1104, heightM: 2227 }
    if (registered && JSON.stringify(crop) === JSON.stringify(current.scan.crop)) return registered
    return { widthM: crop.width * m, heightM: crop.height * m }
  }

  function refresh() {
    if (!current) return
    const { canvas, sample } = current.scan
    ctx.clearRect(0, 0, preview.width, preview.height)
    ctx.drawImage(canvas, 0, 0, preview.width, preview.height)
    const sx = preview.width / canvas.width, sy = preview.height / canvas.height
    ctx.fillStyle = '#182e268f'
    ctx.beginPath()
    ctx.rect(0, 0, preview.width, preview.height)
    ctx.rect(crop.x * sx, crop.y * sy, crop.width * sx, crop.height * sy)
    ctx.fill('evenodd')
    clear.hidden = sample || (canvas.width === crop.width && canvas.height === crop.height)
    if (!clear.hidden) {
      ctx.strokeStyle = '#31f6ad'
      ctx.lineWidth = 3
      ctx.strokeRect(crop.x * sx, crop.y * sy, crop.width * sx, crop.height * sy)
    }
    const { widthM, heightM } = dimensions()
    form.querySelector('#dimensions')!.textContent = Number.isFinite(widthM) ? '약 ' + Math.round(widthM) + ' × ' + Math.round(heightM) + ' m' : ''
    sense.style.setProperty('--pct', sense.value + '%')
    form.querySelector('#sense-value')!.textContent = sense.value + '%'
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
    if (!current || current.scan.sample || !e.isPrimary) return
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
    const changed = JSON.stringify(crop) !== JSON.stringify(current.scan.crop)
    const settings = { ...current.settings, interval: interval.valueAsNumber, sensitivity: sense.valueAsNumber / 100, widthM, heightM }
    if (changed) {
      settings.edits = []
      settings.dem = undefined
    }
    const scan = { ...current.scan, crop, name: title.value.trim(), dpi: dpi.valueAsNumber }
    dialog.close()
    build({ scan, ratio: ratio.valueAsNumber, factor: current.factor, settings }, reset || changed)
  }
  dialog.onclose = () => { current = undefined }
  return (project: Project, fresh: boolean, dimensions?: { widthM: number, heightM: number }) => {
    current = project
    registered = dimensions
    reset = fresh
    const { canvas, sample } = project.scan
    crop = project.scan.crop
    const scale = 680 / Math.max(canvas.width, canvas.height)
    preview.width = Math.round(canvas.width * scale)
    preview.height = Math.round(canvas.height * scale)
    preview.style.cursor = sample ? 'default' : 'crosshair'
    title.value = project.scan.name
    ratio.value = String(project.ratio)
    dpi.value = String(sample ? 518 : project.scan.dpi)
    ratio.disabled = dpi.disabled = sample
    interval.value = String(project.settings.interval)
    sense.value = String(project.settings.sensitivity * 100)
    error.textContent = ''
    form.querySelector<HTMLElement>('#load-sample')!.hidden = sample
    form.querySelector('#crop-help')!.textContent = sample
      ? '도솔산 지도는 기존 GPS 기록으로 크기와 위치를 맞췄습니다.'
      : '드래그로 범례와 여백을 잘라내고 실제 축척과 DPI를 확인하세요.' +
        (registered ? ' 연결된 지도는 기준점 사이 거리로 크기를 정합니다.' : '') +
        (project.settings.edits.length || registered ? ' 영역을 바꾸면 보정과 연결이 초기화됩니다.' : '')
    refresh()
    dialog.showModal()
  }
}
