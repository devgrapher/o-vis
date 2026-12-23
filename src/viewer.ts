import layout from './viewer.html?raw'
import styles from './style.css?inline'
import {
  ArrowRight, ChevronDown, createElement, createIcons, Flag, Info, Map, Maximize, Minimize, Minus,
  Mountain, MountainSnow, Pause, Play, Plus, RotateCcw, Route, Scan, Settings, SkipBack, SkipForward, Video, X,
} from 'lucide'
import { clamp, clock, Race, type RaceData } from './race'
import { raceFromGpx, type GpxOptions } from './gpx'
import { projectGps, type MapDiscipline, type Place, type ReplayMap } from './map'
import { Profile } from './profile'
import { Standings } from './standings'
import { TerrainView } from './scene'
import type { Mode } from './camera'
import { mapSurface, preparePath, type Path, type Surface } from './path'

export type { ReplayMap } from './map'
export type { RaceData, Position, TrackPoint, Result } from './race'
export { parseGpx, raceFromGpx, raceFromPoints } from './gpx'
export { openMap } from './archive'

export interface ViewerOptions extends GpxOptions {
  map: ReplayMap
  /** Sprint replays open on the printed map. The layer can still be changed. */
  discipline?: MapDiscipline
  gpx?: File | string
  data?: RaceData
  athlete?: string
  event?: string
  category?: string
  date?: string
  note?: string
  places?: Place[]
  onSettings?: () => void
  onError?: (error: Error) => void
}

function picker(viewer: HTMLElement, id: string, choose: (value: string) => void) {
  const trigger = viewer.querySelector<HTMLButtonElement>(id + ' > button')!
  const menu = viewer.querySelector<HTMLElement>(id + ' .menu')!
  const buttons = Array.from(menu.querySelectorAll('button'))
  function toggle(open: boolean) {
    menu.hidden = !open
    trigger.setAttribute('aria-expanded', String(open))
  }
  const change = (button: HTMLButtonElement) => {
    trigger.querySelector('span')!.textContent = button.textContent
    buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)))
    toggle(false)
    choose(button.value)
  }
  buttons.forEach(button => button.onclick = () => change(button))
  trigger.onclick = () => toggle(!!menu.hidden)
  viewer.addEventListener('click', e => {
    if (!trigger.contains(e.target as Node)) toggle(false)
  })
  viewer.addEventListener('keydown', e => {
    if (e.key === 'Escape') toggle(false)
  })
  return (value: string) => change(buttons.find(button => button.value === value)!)
}

export function mountViewer(host: HTMLElement, options: ViewerOptions) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  const get = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector)!
  let session: ReturnType<typeof start> | undefined
  let active = options.map
  let surface: Surface
  let generation = 0
  let disposed = false

  function report(reason: unknown) {
    if (disposed) return
    const error = reason instanceof Error ? reason : new Error('3D 지도를 열 수 없습니다.')
    const status = get('#status')
    status.textContent = error.message
    status.hidden = false
    if (session) {
      const close = document.createElement('button')
      close.setAttribute('aria-label', '안내 닫기')
      close.append(createElement(X))
      close.onclick = () => { status.hidden = true }
      status.append(close)
    }
    options.onError?.(error)
  }

  async function load(gpx?: File | string) {
    const request = ++generation
    try {
      let race: Race | undefined
      if (gpx !== undefined) {
        const { origin } = active
        if (!origin) throw new Error('지도 편집기에서 GPS 기준점을 두 곳 이상 지정하세요.')
        if ((typeof gpx === 'string' ? gpx.length : gpx.size) > 32 * 1024 ** 2) throw new Error('32 MB 이내의 GPX를 선택하세요.')
        const xml = typeof gpx === 'string' ? gpx : await gpx.text()
        if (request !== generation) return
        race = raceFromGpx(xml, (lat, lon) => projectGps(origin, lat, lon), options)
      } else if (options.data) {
        race = new Race({
          ...options.data, splits: options.splits ?? options.data.splits, controls: options.controls ?? options.data.controls,
        }, options.standings, options.data.timed === false ? undefined : options.visits)
      }
      surface ??= mapSurface(active)
      const path = race ? preparePath(race, active, surface) : undefined
      session?.destroy()
      session = undefined
      session = start(race, path)
    } catch (error) {
      if (request !== generation) return
      if (!session && !options.data && gpx !== undefined && surface) {
        try { session = start() } catch (reason) { report(reason); return }
      }
      report(error)
    }
  }

  function start(race?: Race, path?: Path) {
    root.innerHTML = '<style>' + styles + '</style><div id="viewport">' + layout + '</div>'
    createIcons({ root, icons: {
      ArrowRight, ChevronDown, Flag, Info, Map, Maximize, Minus, Mountain, MountainSnow, Play, Plus,
      Route, Scan, Settings, SkipBack, SkipForward, Video, X,
    } })
    const viewer = get('#viewer')
    const canvas = get<HTMLCanvasElement>('#terrain')
    const status = get('#status')
    const dialog = get<HTMLDialogElement>('dialog')
    const play = get<HTMLButtonElement>('#play')
    const settings = get('#open-settings')
    const timed = !!race?.timed
    const duration = race?.duration ?? 0
    const splits = race?.data.splits ?? []
    const ranked = timed && !!race?.results.some(Boolean)
    const course = timed && splits.length > 2
    const elapsed = get('#elapsed')
    const distance = get('#distance')
    const altitude = get('#altitude')
    const [from, to] = get('#leg').querySelectorAll('span')
    const arrow = get<SVGElement>('#leg .lucide-arrow-right')
    const scope = new AbortController()
    const { signal } = scope
    let time = 0, targetTime = 0, speed = 60, previous = 0, frame = 0, activeUntil = 0
    let playing = false, immediate = true
    let view: TerrainView
    let profile: Profile | undefined, standings: Standings | undefined
    const observer = new ResizeObserver(resize)

    function destroy() {
      scope.abort()
      observer.disconnect()
      cancelAnimationFrame(frame)
      dialog.close()
      view?.destroy()
    }

    function metrics(seeking = false) {
      if (!race || !timed) return
      standings!.update(time, speed, seeking)
      const point = race.at(time)
      elapsed.textContent = clock(time)
      distance.textContent = (point.distance / 1000).toFixed(2)
      altitude.textContent = race.inGap(time) ? '—' : String(Math.round(point.alt))
      const next = race.nextControl(time)
      from.textContent = next === null ? '구간 기록 없음' : next === -1 ? '도착' : next === 1 ? '출발' : (next - 1) + '번'
      arrow.style.display = next === null || next === -1 ? 'none' : ''
      to.textContent = next === null || next === -1 ? '' : next === race.visits.at(-1) ? '도착' : next + '번'
      profile!.draw(time)
    }

    function wake() {
      if (signal.aborted || !canvas.clientWidth || !canvas.clientHeight) return
      activeUntil = performance.now() + 950
      if (!frame) {
        previous = performance.now()
        frame = requestAnimationFrame(tick)
      }
    }

    function tick(now: number) {
      if (!canvas.clientWidth || !canvas.clientHeight) { frame = 0; return }
      try {
        const dt = clamp((now - previous) / 1000, 0, .25)
        previous = now
        if (playing) {
          // Render the punch itself once, even if a fast frame crosses it.
          // Carry the remainder forward so the clock keeps the selected speed.
          targetTime = Math.min(duration, targetTime + dt * speed)
          time = splits.find(t => t > time && t <= targetTime) ?? targetTime
          if (time === duration) playback(false)
          metrics()
        }
        view.draw(time, dt, immediate, time === 0 && !playing)
        immediate = false
        frame = playing || now < activeUntil ? requestAnimationFrame(tick) : 0
      } catch (error) {
        frame = 0
        playing = false
        report(error)
      }
    }

    function playback(next: boolean) {
      if (!timed) return
      if (next && time >= duration) {
        time = 0
        metrics(true)
        view.director.reset(view.director.mode)
        immediate = true
      }
      playing = next
      targetTime = time
      const finished = time === duration
      const action = playing ? '일시 정지' : finished ? '다시 재생' : '재생'
      play.replaceChildren(createElement(playing ? Pause : finished ? RotateCcw : Play))
      play.setAttribute('aria-label', action)
      play.title = action + ' (Space)'
      viewer.classList.toggle('playing', playing)
      wake()
    }

    function seek(seconds: number) {
      if (!timed || !Number.isFinite(seconds)) return
      time = clamp(seconds, 0, duration)
      targetTime = time
      immediate = true
      if (!playing || time === duration) playback(false)
      metrics(true)
      wake()
    }

    function jump(seconds: number) { playing = false; seek(seconds) }

    function resize() {
      if (signal.aborted || !canvas.clientWidth || !canvas.clientHeight) return
      view.resize()
      profile?.resize()
      immediate = true
      metrics()
      wake()
    }

    function describeMap() {
      get('#choose-gpx').hidden = !!options.data || options.gpx !== undefined || !active.origin
      get('#add-origin').hidden = !!race || !!active.origin || !options.onSettings
      get('#title').textContent = get('h1').textContent = options.event || active.name
      const subtitle = [options.athlete, options.event && active.name, options.date].filter(Boolean).join(' · ')
      get('.subtitle').textContent = subtitle || (timed ? '개인 리플레이' : race ? '이동 경로' : '3D 지도')
      get('#event').textContent = subtitle
      get('#credits').textContent = active.attribution ?? ''
      get('#leg-help').hidden = !active.coursePoints?.length && !race?.hasControls
      const source = active.relative ? '상대 높이' : active.options.source === 'dem' ? '표고 원본' : '추정 고도'
      get('#terrain-description').textContent = [active.name, source, '높이 강조 ' + active.options.exaggeration + '배',
        active.attribution].filter(Boolean).join(' · ')
    }

    try {
      describeMap()
      get('.race-card small').hidden = !options.category
      get('.race-card small').textContent = options.category ?? ''
      get('#note').textContent = options.note ?? ''
      get('.standings').hidden = get('#rank-help').hidden = !ranked
      get('.summary').hidden = get('#play-help').hidden = get('.player').hidden = get('#camera-picker').hidden = !timed
      get('#leg').hidden = get('#prev').hidden = get('#next').hidden = !course
      altitude.parentElement!.hidden = get('#total-ascent').parentElement!.hidden = !race?.hasAltitude
      get('#duration').textContent = get('#total-time').textContent = clock(duration)
      if (race) {
        get('#total-distance').textContent = (race.data.distance / 1000).toFixed(2) + ' km'
        get('#total-ascent').textContent = Math.round(race.data.ascent) + ' m'
      }
      const input = get<HTMLInputElement>('#gpx')
      get('#choose-gpx').onclick = () => input.click()
      input.onchange = () => {
        const file = input.files?.[0]
        if (file) void load(file)
        input.value = ''
      }
      view = new TerrainView(race, canvas, jump, root, options.places ?? [])
      view.load(active, surface, path)
      if (race && timed) {
        get('#chart').classList.toggle('timeline', !race.hasAltitude)
        profile = new Profile(race, seek, () => time, root)
        standings = new Standings(race, root)
      }
      const { director } = view
      play.disabled = false
      play.onclick = () => playback(!playing)
      get('#prev').onclick = () => jump(splits.filter(t => t < time - 1).at(-1) ?? 0)
      get('#next').onclick = () => jump(splits.find(t => t > time) ?? duration)
      const selectSpeed = picker(viewer, '#speed-picker', value => speed = Number(value))
      if (duration < 180) selectSpeed('1')
      const selectCamera = picker(viewer, '#camera-picker', mode => {
        director.reset(mode as Mode)
        wake()
      })
      get('#reset').onclick = () => selectCamera('all')
      get('#compass').onclick = () => { director.north(time); wake() }
      get('#plus').onclick = () => { director.magnify(.72, time); wake() }
      get('#minus').onclick = () => { director.magnify(1 / .72, time); wake() }
      view.bindGestures(canvas, wake, () => time, signal)
      const map = get('#map'), land = get('#land')
      function setLayer(course: boolean) {
        view.showCourse(course)
        map.setAttribute('aria-pressed', String(course))
        land.setAttribute('aria-pressed', String(!course))
        wake()
      }
      map.onclick = () => setLayer(true)
      land.onclick = () => setLayer(false)
      if (options.discipline === 'sprint') setLayer(true)
      const full = get('#fullscreen')
      full.hidden = !document.fullscreenEnabled
      full.onclick = () => (root.fullscreenElement ? document.exitFullscreen() : get('#viewport').requestFullscreen()).catch(report)
      get('#viewport').addEventListener('fullscreenchange', () => {
        full.replaceChildren(createElement(root.fullscreenElement ? Minimize : Maximize))
        full.title = root.fullscreenElement ? '전체 화면 종료' : '전체 화면'
        full.setAttribute('aria-label', full.title)
      })
      get('#info').onclick = get('#details').onclick = () => { playback(false); dialog.showModal() }
      get('#close').onclick = () => dialog.close()
      dialog.onclick = event => {
        if (event.target !== dialog) return
        const { left, right, top, bottom } = dialog.getBoundingClientRect()
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close()
      }
      viewer.addEventListener('keydown', e => {
        if (!timed || dialog.open || e.altKey || e.metaKey || e.ctrlKey || e.target instanceof HTMLInputElement) return
        if (e.code === 'Space' && e.target === viewer) {
          e.preventDefault()
          if (!e.repeat) playback(!playing)
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          seek(time + (e.key === 'ArrowLeft' ? -10 : 10))
        }
      })
      canvas.addEventListener('pointerdown', () => viewer.focus({ preventScroll: true }))
      document.addEventListener('visibilitychange', () => { if (document.hidden) playback(false) }, { signal })
      settings.hidden = !options.onSettings
      settings.onclick = get('#add-origin').onclick = () => options.onSettings?.()
      observer.observe(canvas)
      observer.observe(get('header'))
      observer.observe(get('#dock'))
      status.hidden = true
      resize()
      return {
        destroy, playback, seek,
        isPlaying: () => playing,
        apply(map: ReplayMap, previewLeg?: number) {
          if (race && (active.origin?.lat !== map.origin?.lat || active.origin?.lon !== map.origin?.lon)) {
            throw new Error('GPS 원점이 바뀌었습니다. 새 지도와 경로를 함께 열어 주세요.')
          }
          const next = mapSurface(map)
          view.apply(map, next, race ? preparePath(race, map, next) : undefined)
          status.hidden = true
          surface = next
          active = map
          describeMap()
          resize()
          const preview = previewLeg === undefined ? -1 : race?.visits.indexOf(previewLeg) ?? -1
          if (preview >= 0) {
            selectCamera('auto')
            jump(splits[preview])
            playback(true)
          }
        },
      }
    } catch (error) {
      destroy()
      throw error
    }
  }

  root.innerHTML = '<div id="status" role="status">지도를 불러오는 중…</div>'
  void load(options.gpx)
  return {
    destroy() {
      if (disposed) return
      disposed = true
      generation++
      session?.destroy()
      session = undefined
      root.replaceChildren()
    },
    get playing() { return session?.isPlaying() ?? false },
    play() { session?.playback(true) },
    pause() { session?.playback(false) },
    seek(seconds: number) { session?.seek(seconds) },
    apply(map: ReplayMap, previewLeg?: number) { session?.apply(map, previewLeg) },
  }
}
