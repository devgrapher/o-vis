import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parsePunchInput } from '../src/scan/punch-input.ts'

test('clearing both fields restores GPX-only matching', () => {
  assert.equal(parsePunchInput(' \n ', ' '), undefined)
  assert.throws(() => parsePunchInput('', '0'), /누적 시간/)
})

test('official cumulative times accept clocks, seconds and an optional zero start', () => {
  const splits = [0, 40, 130, 3602, 3723.5]
  for (const start of ['', '0 ', '0:00, ']) {
    assert.deepEqual(parsePunchInput(start + '40, 2:10\n60:02\t1:02:03.5', ''), { splits })
  }
  for (const offset of ['+5', '-2.5', '0']) {
    assert.deepEqual(parsePunchInput('40 52.5', offset), { splits: [0, 40, 52.5], startOffsetSeconds: Number(offset) })
  }
})

test('missing controls preserve the original visit numbers including finish', () => {
  assert.deepEqual(parsePunchInput('0 - 75 - - 160 - 3:00', ''), {
    splits: [0, 75, 160, 180], visits: [0, 2, 5, 7],
  })
  assert.throws(() => parsePunchInput('30 60 -', ''), /도착/)
  for (const text of ['30', '0 30', '- - 90']) assert.throws(() => parsePunchInput(text, ''), /컨트롤/)
})

test('invalid entries cannot silently shift a punch to a different visit', () => {
  for (const text of ['0 0 80', '30 30', '70 - 65', '10 0:60', '10 1:65:40', '1:3 90', '1e2 130',
                      '10,,90', '10, ,90', '10,90,', 'NaN 90', '-2 30']) {
    assert.throws(() => parsePunchInput(text, ''), /누적 시간/, text)
  }
  for (const offset of ['+', '1:30', '5s', 'Infinity', '0x40']) {
    assert.throws(() => parsePunchInput('20 30', offset), /출발 시차/)
  }
})

test('the 254-control limit counts missing visits and excludes start and finish', () => {
  const controls = Array(253).fill('-').join(' ')
  assert.deepEqual(parsePunchInput('0 10 ' + controls + ' 90', ''), {
    splits: [0, 10, 90], visits: [0, 1, 255],
  })
  assert.throws(() => parsePunchInput('0 10 ' + controls + ' - 90', ''), /254/)
})
