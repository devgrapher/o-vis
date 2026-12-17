import { Race, shortClock } from './race.ts'

const displaySeconds = 2.5
const scaleSeconds = 20 * 60

function showGap(root: ShadowRoot, side: 'ahead' | 'behind', seconds: number | null, previous: number | null) {
  const box = root.getElementById(side)!
  const change = seconds === null || previous === null ? 0 : seconds - previous
  const direction = change < -1 ? '↘' : change > 1 ? '↗' : ''
  const gain = side === 'ahead' ? -change : change
  const sign = side === 'ahead' ? '−' : '+'
  box.querySelector('b')!.textContent = seconds === null ? '—' : sign + shortClock(seconds)
  box.querySelector('.trend')!.textContent = direction
  box.classList.toggle('gain', gain > 1)
  box.classList.toggle('loss', gain < -1)
  box.style.setProperty('--extent', Math.min(100, (seconds ?? 0) / scaleSeconds * 100) + '%')
}

export class Standings {
  private label: HTMLElement
  private rank: HTMLElement
  private bubble: HTMLElement
  private recent: { id: number, age: number }[] = []
  private previous = -1

  constructor(private race: Race, private root: ShadowRoot) {
    this.label = root.getElementById('rank-label')!
    this.rank = root.getElementById('rank')!
    this.bubble = root.getElementById('runner-label')!
  }

  private updateRank(time: number, seek: boolean) {
    const standing = this.race.standingAt(time)
    const earlier = this.race.standingAt(time - 20)
    const finished = time === this.race.duration
    this.label.textContent = finished ? '최종 순위' : seek && standing?.official ? '공식 종합' : '종합 추정'
    this.rank.textContent = standing ? standing.rank + '위' : '—'

    // Reset the trend when overtaking changes which positions we compare.
    const baseline = !finished && earlier?.rank === standing?.rank ? earlier : null
    showGap(this.root, 'ahead', standing?.ahead ?? null, baseline?.ahead ?? null)
    showGap(this.root, 'behind', standing?.behind ?? null, baseline?.behind ?? null)
  }

  private splitRow(id: number) {
    const { splits } = this.race.data
    const result = this.race.results[id]
    const row = document.createElement('span')
    row.className = 'punch'
    const name = id === splits.length - 1 ? '도착' : this.race.visits[id] + '번'
    if (!this.race.hasLeg(id) || result?.split === 0) {
      row.append(name + ' · 누적 ' + shortClock(splits[id]))
      return row
    }
    const duration = shortClock(splits[id] - splits[id - 1])
    row.append(name + ' · ' + duration)
    if (!result) return row
    const rank = document.createElement('b')
    rank.textContent = '구간 ' + (result.tied ? '공동 ' : '') + result.split + '위'
    if (result.split === 1) rank.classList.add('first')
    row.append(rank)
    return row
  }

  update(time: number, speed: number, seek = false) {
    if (!seek && time === this.previous) return
    if (this.race.results.length &&
        (seek || time === this.race.duration || Math.floor(time) !== Math.floor(this.previous))) {
      this.updateRank(time, seek)
    }

    // Age badges in playback seconds. Pausing holds them, and fast playback
    // can show consecutive punches together.
    const before = this.recent.length
    if (seek) this.recent = []
    const elapsed = (time - this.previous) / speed
    for (const entry of this.recent) entry.age += elapsed
    this.recent = this.recent.filter(entry => entry.age < displaySeconds)
    const from = seek ? time - 5 : this.previous
    const splits = this.race.data.splits
    for (let id = 1; id < splits.length; id++) {
      if (splits[id] > from && splits[id] <= time) {
        this.recent.push({ id, age: (time - splits[id]) / speed })
      }
    }
    const showStartUntil = Math.min(30, splits[1], this.race.duration / 4)
    const start = time < showStartUntil
    const last = this.recent.at(-1)?.id
    const control = last ? String(this.race.visits[last]) : ''
    if (seek || before !== this.recent.length || this.bubble.dataset.control !== control || start !== (this.previous < showStartUntil)) {
      this.bubble.dataset.control = control
      this.bubble.hidden = !start && !last
      this.bubble.replaceChildren(...this.recent.map(entry => this.splitRow(entry.id)))
      if (start) this.bubble.textContent = '출발'
    }
    this.previous = time
  }
}
