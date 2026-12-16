import './style.css'
import {
  ArrowRight, ChevronDown, createElement, createIcons, Flag, Info, Map, Maximize, Minimize, Minus,
  Mountain, MountainSnow, Pause, Play, Plus, RotateCcw, Route, Scan, Settings, SkipBack, SkipForward, Video, X,
} from 'lucide'
import { clamp, clock, loadRace } from './race'
import { Profile } from './profile'
import { Standings } from './standings'
import { TerrainView } from './scene'
import type { Mode } from './camera'
import { defaults, forReplay, reconstruct, sampleProject, type ReplayMap } from './scan/workspace'

const get = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const status = get('#status')
const play = get<HTMLButtonElement>('#play')
const dialog = get<HTMLDialogElement>('dialog')

createIcons({ icons: {
  ArrowRight, ChevronDown, Flag, Info, Map, Maximize, Minus, Mountain, MountainSnow, Play, Plus,
  Route, Scan, Settings, SkipBack, SkipForward, Video, X,
} })

function picker(id: string, choose: (value: string) => void) {
  const trigger = get(id + ' > button')
  const menu = get(id + ' .menu')
  const buttons = Array.from(menu.querySelectorAll('button'))
  function toggle(open: boolean) {
    menu.hidden = !open
    trigger.setAttribute('aria-expanded', String(open))
  }
  const change = (button: HTMLButtonElement) => {
    get(id + ' > button span').textContent = button.textContent
    buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)))
    toggle(false)
    choose(button.value)
  }
  buttons.forEach(button => button.onclick = () => change(button))
  trigger.onclick = () => toggle(!!menu.hidden)
  document.addEventListener('click', e => {
    if (!trigger.contains(e.target as Node)) toggle(false)
  })
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') toggle(false)
  })
  return (value: string) => change(buttons.find(button => button.value === value)!)
}

async function start() {
  const [race, project] = await Promise.all([loadRace(), sampleProject()])
  const result = await reconstruct(project, race, [], text => status.textContent = text)
  let active = forReplay({ ...result, matches: [], options: defaults }, race.data)
  const viewer = get('#viewer')
  const settingsButton = get<HTMLButtonElement>('#open-settings')
  status.textContent = '경기 경로를 지형에 맞추는 중…'
  const canvas = get<HTMLCanvasElement>('#terrain')
  let time = 0
  let speed = 60
  let playing = false
  let immediate = true
  let previous = 0
  let frame = 0
  let activeUntil = 0
  const view = new TerrainView(race, canvas, jump)
  await view.load(active)
  const profile = new Profile(race, seek, () => time)
  const standings = new Standings(race)
  const { director } = view
  const splits = race.data.splits
  const elapsed = get('#elapsed')
  const distance = get('#distance')
  const altitude = get('#altitude')
  const [from, to] = get('#leg').querySelectorAll('span')
  const arrow = get<SVGElement>('#leg .lucide-arrow-right')
  get('#duration').textContent = clock(race.duration)

  function metrics(seeking = false) {
    standings.update(time, speed, seeking)
    const point = race.at(time)
    elapsed.textContent = clock(time)
    distance.textContent = (point.distance / 1000).toFixed(2)
    altitude.textContent = String(Math.round(point.alt))
    const next = race.nextControl(time)
    from.textContent = next === -1 ? '도착' : next === 1 ? '출발' : (next - 1) + '번'
    arrow.style.display = next === -1 ? 'none' : ''
    to.textContent = next === -1 ? '' : next === 16 ? '도착' : next + '번'
    profile.draw(time)
  }

  function wake() {
    if (viewer.hidden) return
    activeUntil = performance.now() + 950
    if (!frame) {
      previous = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  function tick(now: number) {
    if (viewer.hidden) { frame = 0; return }
    const dt = clamp((now - previous) / 1000, 0, .25)
    previous = now
    if (playing) {
      time = Math.min(race.duration, time + dt * speed)
      if (time === race.duration) playback(false)
      metrics()
    }
    view.draw(time, dt, immediate, time === 0 && !playing)
    immediate = false
    frame = playing || now < activeUntil ? requestAnimationFrame(tick) : 0
  }

  function playback(next: boolean) {
    if (next && time >= race.duration) {
      time = 0
      metrics(true)
      director.reset(director.mode)
      immediate = true
    }
    playing = next
    const finished = time === race.duration
    const action = playing ? '일시 정지' : finished ? '다시 재생' : '재생'
    play.replaceChildren(createElement(playing ? Pause : finished ? RotateCcw : Play))
    play.setAttribute('aria-label', action)
    play.title = action + ' (Space)'
    document.body.classList.toggle('playing', playing)
    wake()
  }

  function seek(seconds: number) {
    time = clamp(seconds, 0, race.duration)
    immediate = true
    if (!playing || time === race.duration) playback(false)
    metrics(true)
    wake()
  }

  play.disabled = false
  play.onclick = () => playback(!playing)
  function jump(seconds: number) {
    playing = false
    seek(seconds)
  }
  get('#prev').onclick = () => jump(splits.filter(t => t < time - 1).at(-1) ?? 0)
  get('#next').onclick = () => jump(splits.find(t => t > time) ?? race.duration)
  picker('#speed-picker', value => speed = Number(value))
  const selectCamera = picker('#camera-picker', mode => {
    director.reset(mode as Mode)
    wake()
  })
  get('#reset').onclick = () => selectCamera('all')
  get('#compass').onclick = () => { director.north(time); wake() }
  get('#plus').onclick = () => { director.magnify(.72, time); wake() }
  get('#minus').onclick = () => { director.magnify(1 / .72, time); wake() }
  view.bindGestures(canvas, wake, () => time)

  const map = get<HTMLButtonElement>('#map')
  const land = get<HTMLButtonElement>('#land')
  function setLayer(course: boolean) {
    view.showCourse(course)
    map.setAttribute('aria-pressed', String(course))
    land.setAttribute('aria-pressed', String(!course))
    wake()
  }
  map.onclick = () => setLayer(true)
  land.onclick = () => setLayer(false)

  const full = get('#fullscreen')
  full.hidden = !document.fullscreenEnabled
  full.onclick = () => document.fullscreenElement ? document.exitFullscreen() : get('#viewer').requestFullscreen()
  document.addEventListener('fullscreenchange', () => {
    full.replaceChildren(createElement(document.fullscreenElement === viewer ? Minimize : Maximize))
    full.title = document.fullscreenElement === viewer ? '전체 화면 종료' : '전체 화면'
    full.setAttribute('aria-label', full.title)
  })
  get('#info').onclick = get('#details').onclick = () => { playback(false); dialog.showModal() }
  get('#close').onclick = () => dialog.close()
  dialog.onclick = event => {
    if (event.target !== dialog) return
    const { left, right, top, bottom } = dialog.getBoundingClientRect()
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close()
  }
  document.addEventListener('keydown', event => {
    if (viewer.hidden || dialog.open || event.altKey || event.metaKey || event.ctrlKey) return
    if (event.code === 'Space' && event.target !== settingsButton) {
      event.preventDefault()
      if (!event.repeat) playback(!playing)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      seek(time + (event.key === 'ArrowLeft' ? -10 : 10))
    }
  })
  document.onvisibilitychange = () => {
    if (document.hidden) playback(false)
  }
  const resize = () => {
    if (viewer.hidden) return
    view.resize()
    profile.resize()
    immediate = true
    metrics()
    wake()
  }
  const layout = new ResizeObserver(resize)
  layout.observe(canvas)
  layout.observe(get('header'))
  layout.observe(get('#dock'))
  document.fonts.ready.then(resize)
  function describeMap() {
    const { project, model, options } = active
    const source = options.source === 'dem' ? '비교용 표고 원본' :
      model.reference && options.source === 'guided' ? '등고선 우선 · 표고 보조' : '스캔만 사용'
    get('#terrain-description').textContent =
      '현재 지도 · ' + project.scan.name + ' · ' + source + ' · 높이 강조 ' + options.exaggeration + '배'
  }

  let settings: typeof import('./scan/app') | undefined
  let resume = false
  let preview = false
  const title = document.title
  function back() {
    if (history.state?.fromReplay) history.back()
    else {
      history.replaceState(null, '', location.pathname + location.search)
      route()
    }
  }
  function commit(next: ReplayMap, leg: boolean) {
    if (active.model !== next.model || Object.keys(next.options).some(key => {
      const option = key as keyof typeof next.options
      return active.options[option] !== next.options[option]
    })) view.apply(next)
    active = next
    describeMap()
    preview = leg
    back()
  }

  async function route() {
    if (location.hash === '#settings') {
      if (viewer.hidden || settingsButton.disabled) return
      resume = playing
      playback(false)
      dialog.close()
      settingsButton.disabled = true
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
        settings ??= await import('./scan/app')
        if (location.hash !== '#settings') return
        viewer.hidden = true
        settings.enter(active, race, commit, back)
        document.title = '지도 설정 | o-vis'
      } catch (error) {
        console.error(error)
        settings?.leave()
        viewer.hidden = false
        history.replaceState(null, '', location.pathname + location.search)
        status.textContent = '지도 설정을 열 수 없습니다. 다시 시도하세요.'
        status.hidden = false
        resize()
      } finally {
        settingsButton.disabled = false
      }
    } else if (viewer.hidden) {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
      settings?.leave()
      document.title = title
      viewer.hidden = false
      status.hidden = true
      resize()
      if (preview) {
        selectCamera('auto')
        jump(splits[11])
      }
      if (preview || resume) playback(true)
      preview = resume = false
      play.focus({ preventScroll: true })
    }
  }
  settingsButton.onclick = () => {
    history.pushState({ fromReplay: true }, '', '#settings')
    route()
  }
  window.addEventListener('hashchange', route)
  describeMap()
  status.hidden = true
  resize()
  route()
}

start().catch(error => {
  console.error(error)
  status.textContent = '지도를 열 수 없습니다. WebGL 2 지원과 데이터 로딩 상태를 확인하세요.'
})
