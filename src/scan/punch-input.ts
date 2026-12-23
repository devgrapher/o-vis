import type { PunchTiming } from './punches.ts'

function elapsed(token: string) {
  if (token === '-') return null
  if (!/^\d+(?::[0-5]\d){0,2}(?:\.\d+)?$/.test(token)) {
    throw new Error('누적 시간은 초, 분:초 또는 시:분:초로 입력하고 빠진 기록은 -로 표시하세요.')
  }
  const seconds = token.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
  if (seconds > Number.MAX_SAFE_INTEGER) throw new Error('누적 시간이 너무 큽니다. 단위를 확인하세요.')
  return seconds
}

export function parsePunchInput(text: string, offset: string): PunchTiming | undefined {
  text = text.trim()
  offset = offset.trim()
  if (!text && !offset) return undefined
  if (!text) throw new Error('출발 시차를 적용하려면 누적 시간도 입력하세요.')

  // Leave space for an explicit start, 254 controls, finish and one excess token.
  const times = text.split(/\s*,\s*|\s+/, 257).map(elapsed)
  if (times[0] === 0) times.shift()
  if (times.length > 255) throw new Error('컨트롤은 254개까지 입력할 수 있습니다.')
  if (times.at(-1) === null) throw new Error('마지막에 도착 시간을 입력하세요.')

  const splits = [0], visits = [0]
  for (const [i, time] of times.entries()) {
    if (time === null) continue
    if (time <= splits.at(-1)!) throw new Error('누적 시간은 이전 기록보다 커야 합니다.')
    splits.push(time)
    visits.push(i + 1)
  }
  if (splits.length < 3) throw new Error('컨트롤 기록 한 개 이상과 도착 시간을 입력하세요.')
  const timing: PunchTiming = { splits }
  if (splits.length !== times.length + 1) timing.visits = visits
  if (offset) {
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(offset) || Math.abs(Number(offset)) > Number.MAX_SAFE_INTEGER) {
      throw new Error('출발 시차는 +5 또는 -5처럼 초 단위로 입력하세요.')
    }
    timing.startOffsetSeconds = Number(offset)
  }
  return timing
}
