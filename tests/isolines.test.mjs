import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isolines } from '../src/scan/isolines.ts'
import { heightAt } from '../src/scan/model.ts'

function segments(values, cols, interval = 10, datum = 0) {
  const lines = isolines(Float32Array.from(values), cols, values.length / cols, interval, datum)
  const pairs = []
  for (let i = 0; i < lines.length; i += 4) {
    pairs.push([[lines[i], lines[i + 1]], [lines[i + 2], lines[i + 3]]].sort())
  }
  return pairs.sort()
}

test('a saddle follows the mesh diagonal from top right to bottom left', () => {
  assert.deepEqual(segments([0, 10, 10, 0], 2, 10, 5), [
    [[0, .5], [.5, 0]], [[.5, 1], [1, .5]],
  ])
})

test('flat areas and isolated touches emit no segments, but a crossing can pass through a vertex', () => {
  assert.deepEqual(segments([0, 0, 0, 0], 2), [])
  assert.deepEqual(segments([-1, 0, -1, -1], 2), [])
  assert.deepEqual(segments([-1, 0, 1, -1], 2), [
    [[0, .5], [1, 0]], [[.5, 1], [1, 0]],
  ])
})

test('shared level edges appear once on plateaus, ridges, valleys and sheet boundaries', () => {
  for (const [a, b] of [[1, 1], [-1, -1], [-1, 1], [0, -1], [1, 0]]) {
    assert.deepEqual(segments([a, 0, 0, b], 2), [[[0, 1], [1, 0]]])
  }
  assert.deepEqual(segments([1, 0, 1, 1, 0, 1], 3), [[[.5, 0], [.5, 1]]])
  assert.deepEqual(segments([1, 1, 0, 0, 1, 1], 2), [[[0, .5], [1, .5]]])
  assert.deepEqual(segments([.3, .3, 1, 1], 2, 2, .3), [[[0, 0], [1, 0]]])
})

test('fractional datum and both signs of the level index agree with heightAt throughout each segment', () => {
  const grid = Float32Array.of(-8, 2, 6, 7, 12, -4, -3, 1, 5, 0, -2, 9)
  const before = grid.slice()
  const lines = isolines(grid, 4, 3, 2.5, 1.25)
  assert.ok(lines instanceof Float32Array && lines.every(v => v >= 0 && v <= 1))
  const levels = new Set()
  for (let i = 0; i < lines.length; i += 4) {
    const [u, v, s, t] = lines.subarray(i, i + 4)
    assert.ok(u !== s || v !== t)
    const n = Math.round((heightAt(grid, 4, 3, u, v) - 1.25) / 2.5)
    levels.add(n)
    for (const a of [0, .5, 1]) {
      const h = heightAt(grid, 4, 3, u + (s - u) * a, v + (t - v) * a)
      assert.ok(Math.abs(h - (1.25 + n * 2.5)) < .00001)
    }
  }
  assert.deepEqual(levels, new Set([-3, -2, -1, 0, 1, 2, 3, 4]))
  assert.deepEqual(grid, before)
})

test('large outputs grow safely and invalid or excessive ranges are rejected', () => {
  const grid = Float32Array.of(0, 1500, 0, 1500)
  assert.equal(isolines(grid, 2, 2, 1, .5).length, 1500 * 2 * 4)
  for (const interval of [0, -1, NaN, Infinity, Number.MIN_VALUE, .00001]) {
    assert.throws(() => isolines(grid, 2, 2, interval, 0), /간격/)
  }
  assert.throws(() => isolines(grid, 2, 2, 5, NaN), /기준 고도/)
  assert.throws(() => isolines(grid, 3, 2, 5, 0), /격자/)
  assert.throws(() => isolines(Float32Array.of(0, 0, 1, NaN), 2, 2, 5, 0), /고도/)
})
