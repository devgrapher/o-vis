import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TieAdjustment, withoutSuggestions } from '../src/scan/tie-adjustment.ts'
import { applyElevation } from '../src/scan/auto-dem.ts'
import { fitScan } from '../src/scan/dem.ts'

const tie = (u, v) => ({ kind: 'tie', point: { u, v, lat: 37 - v / 100, lon: 127 + u / 80 } })
const height = { kind: 'height', point: { u: .1, v: .1 }, meters: 45 }
const original = [tie(.1, .2), height, tie(.75, .1), tie(.5, .9)]
const points = edits => edits.filter(e => e.kind === 'tie').map(e => e.point)

test('moving one point previews new residuals without editing the saved GPS, other ties or heights', () => {
  const starting = structuredClone(original)
  const move = new TieAdjustment(original, original[2])
  const { lat, lon } = original[2].point
  move.place({ u: .72, v: .11 })
  assert.deepEqual(move.selected.point, { u: .72, v: .11, lat, lon })
  assert.notEqual(move.edits[2], original[2])
  for (const i of [0, 1, 3]) assert.equal(move.edits[i], original[i])
  assert.ok(fitScan(points(move.edits), 1).errorM > fitScan(points(original), 1).errorM)
  move.select(move.edits[3])
  move.place({ u: .51, v: .89 })
  assert.equal(move.edits[2].point.u, .72)
  assert.deepEqual(original, starting)
})

test('invalid moves are ignored and returning to the original location restores its identity', () => {
  const move = new TieAdjustment(original, original[0])
  for (const [u, v] of [[-.1, .2], [.1, 1.1], [NaN, .2], [.1, Infinity]]) {
    move.place({ u, v })
    assert.equal(move.selected, original[0])
  }
  move.place({ u: .12, v: .19 })
  move.place(original[0].point)
  assert.equal(move.selected, original[0])
})

test('clearing GPX suggestions keeps relocated points, manual points and elevation edits', () => {
  const move = new TieAdjustment(original, original[2])
  move.place({ u: .73, v: .1 })
  assert.deepEqual(withoutSuggestions(move.edits, [original[0].point, original[2].point]),
    [height, move.selected, original[3]])
  assert.deepEqual(withoutSuggestions(original, points(original)), [height])
})

test('only unchanged alignments can reuse an automatic elevation file', async () => {
  const file = new File([], 'existing.tif')
  const project = { settings: { edits: original, dem: file }, scan: { crop: { width: 600, height: 600 } }, autoDEM: {} }
  const apply = edits => applyElevation(project, { edits }, true, AbortSignal.abort(), () => {})
  const move = new TieAdjustment(original, original[0])
  assert.equal((await apply(move.edits)).settings.dem, file)
  move.place({ u: .11, v: .2 })
  await assert.rejects(apply(move.edits), { name: 'AbortError' })
  assert.equal((await apply(original)).settings.dem, file)
})
