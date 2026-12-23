import './style.css'
import { openMap, saveMap } from '../src/archive'
import type { Workspace } from '../src/editor'
import type { ReplayMap, mountViewer } from '../src/viewer'

const get = (id: string) => document.getElementById(id)!
const player = get('replay')
const settings = get('editor')
const progress = get('progress')
const archive = get('archive') as HTMLInputElement
const query = new URLSearchParams(location.search)
const sample = query.has('demo')
const requested = sample ? 'forest' : query.get('discipline')
const discipline = requested === 'sprint' || requested === 'forest' ? requested : undefined
let demo: Awaited<ReturnType<typeof import('./dosolsan').loadDemo>> | undefined
let work: Workspace | undefined
let map: ReplayMap | undefined
let viewer: ReturnType<typeof mountViewer> | undefined
let editor: { destroy(): void } | undefined
let resume = false
let revision = 0

function message(text: string) {
  progress.textContent = text
  progress.hidden = !text
}
function fail(error: unknown) {
  message(error instanceof Error ? error.message : '지도를 열 수 없습니다.')
}
progress.onclick = () => message('')

function toolbar() {
  get('new').hidden = !map
  get('demo').hidden = !!demo
  get('personal').hidden = !demo
  get('save').hidden = !map || !!editor
  document.querySelector('nav')!.hidden = !!map && !!editor
}

function back() {
  if (history.state?.fromReplay) history.back()
  else {
    history.replaceState(null, '', location.pathname + location.search)
    void route()
  }
}

async function route() {
  const token = ++revision
  if (map && location.hash !== '#settings') {
    editor?.destroy()
    editor = undefined
    settings.hidden = true
    player.hidden = false
    if (resume) viewer?.play()
    resume = false
    toolbar()
    return
  }
  resume = !!viewer?.playing
  viewer?.pause()
  const { mountEditor, forReplay } = await import('../src/editor')
  if (token !== revision) return
  if (document.fullscreenElement) await document.exitFullscreen()
  editor?.destroy()
  player.hidden = true
  settings.hidden = false
  editor = mountEditor(settings, {
    discipline,
    saveLabel: '지도 열기', map: work, controls: demo?.replay.data?.controls, previewLeg: demo?.previewLeg,
    onClose: map ? back : undefined,
    async onSave(next, preview) {
      const prepared = { ...forReplay(next), ...demo?.extras }
      const sameOrigin = map?.origin?.lat === prepared.origin?.lat && map?.origin?.lon === prepared.origin?.lon
      if (viewer && sameOrigin && (demo || work?.project.scan.canvas === next.project.scan.canvas)) {
        viewer.apply(prepared, preview ? demo?.previewLeg : undefined)
        map = prepared
        work = next
      } else {
        work = next
        await show(prepared)
      }
      if (location.hash === '#settings') back()
      else await route()
    },
  })
  toolbar()
}

async function show(next: ReplayMap) {
  const { mountViewer } = await import('../src/viewer')
  message('')
  viewer?.destroy()
  player.hidden = false
  map = next
  viewer = mountViewer(player, {
    map, discipline, ...demo?.replay,
    onSettings: work ? () => {
      history.pushState({ fromReplay: true }, '', '#settings')
      void route().catch(fail)
    } : undefined,
  })
}

get('save').onclick = async () => {
  if (!map) return
  try {
    message('지도 파일을 만드는 중…')
    const file = await saveMap(map)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = map.name + '.ovis'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    message('')
  } catch (error) { fail(error) }
}
get('open').onclick = () => archive.click()
archive.onchange = async () => {
  const file = archive.files?.[0]
  if (!file) return
  archive.value = ''
  try {
    message('저장한 지도를 여는 중…')
    const next = await openMap(file)
    demo = work = undefined
    history.replaceState(null, '', location.pathname)
    await show(next)
    await route()
  } catch (error) { fail(error) }
}
get('personal').onclick = async () => {
  if (!map) return
  demo = undefined
  history.replaceState(null, '', location.pathname)
  await show(map)
  toolbar()
}

async function start() {
  if (sample) {
    document.querySelector('nav')!.hidden = true
    message('도솔산 예제를 여는 중…')
    const { loadDemo } = await import('./dosolsan')
    demo = await loadDemo(message)
    work = demo.work
    const { forReplay } = await import('../src/editor')
    await show({ ...forReplay(work), ...demo.extras })
  }
  await route()
  window.addEventListener('hashchange', () => { void route().catch(fail) })
}

void start().catch(error => {
  get('new').hidden = false
  document.querySelector('nav')!.hidden = false
  fail(error)
})
