import { Race, shortClock } from './race.ts'

const displaySeconds = 1.5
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
  private punch = -1
  private age = 0
  private previous = -1

  constructor(private race: Race, private root: ShadowRoot) {
    this.label = root.getElementById('rank-label')!
    this.rank = root.getElementById('rank')!
    this.bubble = root.getElementById('runner-label')!
  }

  private updateRank(time: number) {
    const standing = this.race.standingAt(time)
    const earlier = this.race.standingAt(time - 20)
    const finished = time === this.race.duration
    this.label.textContent = finished ? '최종 순위' :
      this.punch > 0 ? this.race.visits[this.punch] + '번 종합' : standing ? '종합 추정' : '종합 순위'
    this.rank.textContent = standing ? standing.rank + '위' : '—'

    // Reset the trend when overtaking changes which positions we compare.
    const baseline = !finished && earlier?.rank === standing?.rank ? earlier : null
    showGap(this.root, 'ahead', standing?.ahead ?? null, baseline?.ahead ?? null)
    showGap(this.root, 'behind', standing?.behind ?? null, baseline?.behind ?? null)
  }

  private splitRow(id: number) {
    const splits = this.race.data.resultSplits ?? this.race.data.splits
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
    const splits = this.race.data.splits
    const before = this.punch
    const id = splits.indexOf(time, 1)
    if (seek || id > 0) {
      this.punch = id
      this.age = 0
    } else if (this.punch > 0) {
      this.age += (time - this.previous) / speed
      const halfway = (splits[this.punch] + splits[this.punch + 1]) / 2
      if (this.age >= displaySeconds || time >= halfway || this.race.inGap(time)) this.punch = -1
    }
    // The bubble and comparison share one punch until live estimates resume.
    const changed = seek || this.punch !== before
    if (this.race.results.length &&
        (changed || (this.punch < 0 && Math.floor(time) !== Math.floor(this.previous)))) {
      this.updateRank(this.punch > 0 ? splits[this.punch] : time)
    }

    const showStartUntil = Math.min(30, splits[1], this.race.duration / 4)
    const start = time < showStartUntil
    if (changed || start !== (this.previous < showStartUntil)) {
      this.bubble.dataset.control = this.punch > 0 ? String(this.race.visits[this.punch]) : ''
      this.bubble.hidden = !start && this.punch < 0
      if (this.punch > 0) this.bubble.replaceChildren(this.splitRow(this.punch))
      else this.bubble.textContent = start ? '출발' : ''
    }
    this.previous = time
  }
}
