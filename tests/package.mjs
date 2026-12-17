import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { MapEditor, ReplayViewer } from 'o-vis'
import { buildTerrain } from 'o-vis/builder'
import { courseCircles, createMap } from 'o-vis/map'
import { packMap, unpackMap } from 'o-vis/archive'
import { createCanvas } from '@napi-rs/canvas'

test('React components can render on the server without a browser or a running event service', () => {
  for (const component of [ReplayViewer, MapEditor]) {
    const html = renderToString(createElement(component, { className: 'widget', style: { height: 560 } }))
    assert.match(html, /class="widget"/)
    assert.match(html, /height:560px/)
  }
})

test('package subpaths build, store and read a map without a demo or GPX', async () => {
  const canvas = createCanvas(128, 128)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, 128, 128)
  const model = await buildTerrain({
    widthM: 400, heightM: 400, interval: 5, sensitivity: .5, invert: false, edits: [],
    image: ctx.getImageData(0, 0, 128, 128),
  })
  const texture = new Blob([canvas.toBuffer('image/png')], { type: 'image/png' })
  const file = packMap(createMap(model, { name: 'Test' }), texture)
  const { map } = await unpackMap(file)
  assert.equal(map.origin, undefined)
  assert.equal(map.relative, true)
  assert.equal(map.model.widthM, 400)
  assert.deepEqual(courseCircles(map.model.course, 128, 128), [])
  assert.deepEqual(map.transform, [400, 0, -200, 0, 400, -200])
  assert.equal(typeof (await import('o-vis/viewer')).mountViewer, 'function')
  assert.equal(typeof (await import('o-vis/editor')).mountEditor, 'function')
})
