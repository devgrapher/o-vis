import { reviewContours, type ContourReview } from './contour-review'
import type { Model, Point } from './model'
import { colour, reverseColour, ReviewOverlay, type ReviewMode, type Status } from './review-overlay'
import type { ScanView } from './view'

function metres(h: number) { return h.toFixed(2) + ' m' }

export class ContourInspector {
  private get = (id: string) => this.root.getElementById(id)!
  private modes: HTMLButtonElement[]
  private filters: HTMLButtonElement[]
  private review!: ContourReview
  private overlay?: ReviewOverlay
  private interval = 0
  private mode: ReviewMode = 'spread'
  private filter?: Status
  private indices: number[] = []
  private selected = -1

  constructor(private root: ShadowRoot, private view: ScanView, private draw: () => void, private message: (text: string) => void) {
    this.modes = Array.from(root.querySelectorAll<HTMLButtonElement>('#review-modes button'))
    this.filters = Array.from(root.querySelectorAll<HTMLButtonElement>('#review-filters button'))
    for (const b of this.modes) b.onclick = () => {
      this.mode = b.value as ReviewMode
      this.refresh()
    }
    for (const b of this.filters) {
      const status = b.value as Status
      b.style.setProperty('--ink', colour[status])
      b.append(document.createElement('b'))
      b.onclick = () => {
        this.mode = 'spread'
        this.list(this.filter === status ? undefined : status)
        this.select(-1)
      }
    }
    this.get('review-all').onclick = () => {
      this.list()
      this.select(-1)
      this.view.fit()
    }
    this.get('review-prev').onclick = () => this.move(-1)
    this.get('review-next').onclick = () => this.move(1)
    this.get('line-focus').onclick = () => this.select(this.selected, true)
  }

  start(model: Model, heights: Float32Array, interval: number, method: string) {
    this.interval = interval
    this.review = reviewContours(model, heights, interval)
    this.overlay = new ReviewOverlay(model, heights, interval, this.review)
    const { lines } = this.review
    this.get('review-count').textContent = '총 ' + lines.length.toLocaleString() + '개'
    this.get('review-source').textContent = method + ' · ' + interval + ' m 간격'
    this.get('review-empty').hidden = !!lines.length
    this.get('review-data').hidden = !lines.length
    this.get('review-modes').hidden = !lines.length
    for (const b of this.filters) {
      const count = lines.filter(l => l.status === b.value).length
      b.querySelector('b')!.textContent = count.toLocaleString()
      b.disabled = !count
    }
    this.mode = 'spread'
    this.list()
    this.select(-1)
  }

  stop() {
    this.overlay = undefined
    this.review = { lines: [], datum: 0 }
    this.get('review-modes').hidden = this.get('review-legend').hidden = true
  }

  private list(filter?: Status) {
    this.filter = filter
    const { lines } = this.review
    this.indices = lines.map((_, i) => i).filter(i => !filter || lines[i].status === filter)
      .sort((a, b) => lines[b].spread - lines[a].spread)
    for (const b of this.filters) b.setAttribute('aria-pressed', String(b.value === filter))
  }

  private move(delta: number) {
    const pos = this.indices.indexOf(this.selected)
    const n = this.indices.length
    this.select(this.indices[(pos + delta + n) % n], true)
  }

  private select(index: number, focus = false) {
    this.selected = index
    const line = this.review.lines[index]
    if (line && this.mode === 'original') this.mode = 'spread'
    if (focus && line) this.overlay?.focus(this.view, line)
    this.refresh()
    if (line) {
      this.get('summary').setAttribute('aria-expanded', 'true')
      this.get('review-details').scrollIntoView({ block: 'nearest' })
    }
  }

  private refresh() {
    const { lines, datum } = this.review
    const line = lines[this.selected]
    const legend = this.get('review-legend')
    if (this.mode === 'reverse') {
      try {
        const visible = this.overlay!.compare(line?.mean ?? datum)
        legend.style.setProperty('--ink', reverseColour)
        const origin = line ? '선택한 선 ' + metres(line.mean) : '전체 추정값'
        legend.textContent = visible ? '복원선 · ' + origin + ' 기준 · ' + this.interval + ' m 간격' : '표시할 복원선이 없습니다.'
      } catch (error) {
        this.mode = 'spread'
        this.message(error instanceof Error ? error.message : '복원선을 표시하지 못했습니다.')
      }
    }
    if (this.mode === 'spread' && line) {
      legend.style.setProperty('--ink', colour[line.status])
      legend.textContent = '#' + (this.selected + 1) + ' · 평균 ' + metres(line.mean) + ' · 편차 ' + metres(line.spread)
    }
    legend.hidden = this.mode === 'original' || (this.mode === 'spread' && !line)
    for (const b of this.modes) b.setAttribute('aria-pressed', String(b.value === this.mode))
    const pos = this.indices.indexOf(this.selected)
    const prev = this.get('review-prev') as HTMLButtonElement
    const next = this.get('review-next') as HTMLButtonElement
    prev.disabled = !line || this.indices.length === 1
    next.querySelector('span')!.textContent = line ? '다음 선 · ' + (pos + 1) + ' / ' + this.indices.length : '편차가 가장 큰 선'
    next.disabled = !this.indices.length || (!!line && this.indices.length === 1)
    this.get('review-selected').hidden = !line
    this.get('review-prompt').hidden = !!line
    if (line) {
      const title = this.get('line-title')
      title.textContent = '등고선 #' + (this.selected + 1)
      title.style.setProperty('--ink', colour[line.status])
      for (const key of ['mean', 'min', 'max', 'spread'] as const) this.get('line-' + key).textContent = metres(line[key])
      this.get('line-direction').textContent = line.status === 'uncertain' ? '불확실' : '판정 가능'
      const neighbours = this.get('line-neighbours')
      neighbours.replaceChildren()
      if (!line.neighbours.length) neighbours.textContent = '확인된 이웃이 없습니다.'
      for (const id of line.neighbours) {
        const b = document.createElement('button')
        const delta = lines[id].mean - line.mean
        b.textContent = '#' + (id + 1) + '  ' + (delta > 0 ? '+' : '') + metres(delta)
        b.title = '이웃한 등고선으로 이동'
        b.onclick = () => {
          this.list()
          this.select(id, true)
        }
        neighbours.append(b)
      }
    }
    this.draw()
  }

  pick(point: Point, scale: number) {
    if (this.overlay) this.select(this.overlay.nearest(point, scale, this.indices))
  }

  render(ctx: CanvasRenderingContext2D, scale: number) {
    this.overlay?.render(ctx, this.view, scale, this.mode, this.filter, this.selected)
  }
}
