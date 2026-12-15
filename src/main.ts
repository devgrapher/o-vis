import './style.css'
import {
  ArrowRight, ChevronDown, createElement, createIcons, Flag, Info, Map, Maximize, Minimize, Minus,
  Mountain, MountainSnow, Pause, Play, Plus, RotateCcw, Route, Scan, SkipBack, SkipForward, Video, X,
} from 'lucide'
import { clamp, clock, loadRace } from './race'
import { Profile } from './profile'
import { Standings } from './standings'
import { TerrainView } from './scene'
import type { Mode } from './camera'

const get = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const status = get('#status')
const play = get<HTMLButtonElement>('#play')
const dialog = get<HTMLDialogElement>('dialog')

createIcons({ icons: {
  ArrowRight, ChevronDown, Flag, Info, Map, Maximize, Minus, Mountain, MountainSnow, Play, Plus,
  Route, Scan, SkipBack, SkipForward, Video, X,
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
  const race = await loadRace()
  const canvas = get<HTMLCanvasElement>('#terrain')
  let time = 0
  let speed = 60
  let playing = false
  let immediate = true
  let previous = 0
  let frame = 0
  let activeUntil = 0
  const view = new TerrainView(race, canvas, jump)
  await view.load()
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
    activeUntil = performance.now() + 950
    if (!frame) {
      previous = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  function tick(now: number) {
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
  async function setLayer(course: boolean) {
    map.disabled = land.disabled = true
    try {
      if (course) {
        status.textContent = '대회 지도를 불러오는 중…'
        status.hidden = false
      }
      await view.showCourse(course)
      map.setAttribute('aria-pressed', String(course))
      land.setAttribute('aria-pressed', String(!course))
      status.hidden = true
      wake()
    } catch (error) {
      console.error(error)
      status.hidden = false
      status.textContent = '대회 지도를 열 수 없습니다. 지도 버튼을 눌러 다시 시도하세요.'
    } finally {
      map.disabled = land.disabled = false
    }
  }
  map.onclick = () => setLayer(true)
  land.onclick = () => setLayer(false)

  const full = get('#fullscreen')
  full.hidden = !document.fullscreenEnabled
  full.onclick = () => document.fullscreenElement ? document.exitFullscreen() : get('#viewer').requestFullscreen()
  document.onfullscreenchange = () => {
    full.replaceChildren(createElement(document.fullscreenElement ? Minimize : Maximize))
    full.title = document.fullscreenElement ? '전체 화면 종료' : '전체 화면'
    full.setAttribute('aria-label', full.title)
  }
  get('#info').onclick = get('#details').onclick = () => { playback(false); dialog.showModal() }
  get('#close').onclick = () => dialog.close()
  dialog.onclick = event => {
    if (event.target !== dialog) return
    const { left, right, top, bottom } = dialog.getBoundingClientRect()
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close()
  }
  document.addEventListener('keydown', event => {
    if (dialog.open || event.altKey || event.metaKey || event.ctrlKey) return
    if (event.code === 'Space') {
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
  status.hidden = true
  resize()
}

start().catch(error => {
  console.error(error)
  status.textContent = '지도를 열 수 없습니다. WebGL 2 지원과 데이터 로딩 상태를 확인하세요.'
})
