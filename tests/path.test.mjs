import test from 'node:test'
import assert from 'node:assert/strict'
import { tracePath } from '../src/path.ts'
import { Race } from '../src/race.ts'

test('sparse timed paths follow the terrain and skip gaps and holes in the map', () => {
  const race = new Race({
    track: [[0, 0, 800], [10, 0, 790], [20, 0, 780], [22, 0, 700]],
    times: [0, 5, 80, 91.75], breaks: [2],
  })
  const surface = { inside: x => x < 5 || x > 7, terrain: x => x ** 2 }
  const { starts, ends, vertices } = tracePath(race, surface, 2)
  assert.deepEqual(starts, [0, 1, 4, 80])
  assert.deepEqual(ends, [1, 2, 5, 91.75])
  for (let i = 0; i < vertices.length; i += 3) assert.equal(vertices[i + 1], vertices[i] ** 2 + 2)
  assert.equal(race.hasControls, false)
})

test('wholly disconnected and mostly off-map paths fail before replacing the active replay', () => {
  const track = [[3, 3, 1], [20, 0, 1], [30, 0, 1]]
  const terrain = () => 0
  assert.throws(() => tracePath(new Race({ track, breaks: [1, 2] }), { inside: () => true, terrain }, 1), /이어지는/)
  assert.throws(() => tracePath(new Race({ track }), { inside: x => x < 10, terrain }, 1), /지도 범위/)
})
