import {
  BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide,
  Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh, Mesh, MeshStandardMaterial,
  Object3D, PlaneGeometry,
} from 'three'
import { extent, heightAt } from './model.ts'
import type { Model } from './model.ts'

function mapped(model: Model, x: number, z: number) {
  const { ground, cols, rows } = model
  if (x < 0 || x >= cols - 1 || z < 0 || z >= rows - 1) return false
  const u = Math.floor((x + .5) / (cols - 1) * ground.width)
  const v = Math.floor((z + .5) / (rows - 1) * ground.height)
  return ground.data[(v * ground.width + u) * 4 + 3] > 120
}

// A cutaway edge follows the actual mapped area, including the sample's alpha mask.
export function surface(model: Model, heights: Float32Array, exaggeration: number) {
  const { widthM, heightM, cols, rows } = model
  const { min, max } = extent(heights)
  const middle = (max + min) / 2
  const y = heights.map(h => (h - middle) * exaggeration)
  const grid = new PlaneGeometry(widthM, heightM, cols - 1, rows - 1)
  grid.rotateX(-Math.PI / 2)
  const position = grid.getAttribute('position')
  for (let i = 0; i < y.length; i++) position.setY(i, y[i])
  const faces: number[] = [], walls: number[] = [], colors: number[] = []
  const floor = (min - middle) * exaggeration - Math.max(widthM, heightM) * .026
  const soil = new Color(0x998364), bedrock = new Color(0xc2b899), rim = new Color(0x656c42)
  const inside = (x: number, z: number) => mapped(model, x, z)
  function side(a: number, b: number) {
    const depth = Math.max(widthM, heightM) * .0035
    const vertex = (i: number, h: number, c: Color) => {
      walls.push(position.getX(i), h, position.getZ(i))
      colors.push(c.r, c.g, c.b)
    }
    for (const top of [true, false]) {
      const t = top ? rim : soil, bottom = top ? rim : bedrock
      const ya = y[a] - depth, yb = y[b] - depth
      vertex(a, top ? y[a] : ya, t)
      vertex(a, top ? ya : floor, bottom)
      vertex(b, top ? y[b] : yb, t)
      vertex(b, top ? y[b] : yb, t)
      vertex(a, top ? ya : floor, bottom)
      vertex(b, top ? yb : floor, bottom)
    }
  }
  for (let z = 0; z < rows - 1; z++) {
    for (let x = 0; x < cols - 1; x++) {
      if (!inside(x, z)) continue
      const i = z * cols + x
      faces.push(i, i + cols, i + 1, i + cols, i + cols + 1, i + 1)
      if (!inside(x - 1, z)) side(i, i + cols)
      if (!inside(x + 1, z)) side(i + cols + 1, i + 1)
      if (!inside(x, z - 1)) side(i + 1, i)
      if (!inside(x, z + 1)) side(i + cols, i + cols + 1)
    }
  }
  grid.setIndex(faces)
  grid.computeVertexNormals()
  // Masked vertices are unreferenced but GLB still requires unit normals.
  const normals = grid.getAttribute('normal')
  for (let i = 0; i < normals.count; i++) {
    if (!normals.getY(i)) normals.setXYZ(i, 0, 1, 0)
  }
  const sides = new BufferGeometry()
  sides.setAttribute('position', new Float32BufferAttribute(walls, 3))
  sides.setAttribute('color', new Float32BufferAttribute(colors, 3))
  sides.computeVertexNormals()
  const edge = new Mesh(sides, new MeshStandardMaterial({ vertexColors: true, side: DoubleSide }))
  edge.name = 'Cutaway'
  return { grid, edge, floor, middle, y }
}

export function features(model: Model, y: Float32Array | ((u: number, v: number) => number)) {
  const { objects, widthM, heightM, cols, rows } = model
  const trees = new Group(), landmarks = new Group()
  trees.name = 'Vegetation'
  landmarks.name = 'Structures'
  const counts = [0, 0, 0, 0, 0]
  const placements: number[] = []
  for (let i = 0; i < objects.length; i += 6) {
    if (!mapped(model, Math.floor(objects[i] * (cols - 1)), Math.floor(objects[i + 1] * (rows - 1)))) continue
    placements.push(i)
    counts[objects[i + 4]]++
  }
  const instance = (geometry: BufferGeometry, count: number, parent: Group) => {
    const mesh = new InstancedMesh(geometry, new MeshStandardMaterial({ flatShading: true }), count)
    mesh.count = 0
    parent.add(mesh)
    return mesh
  }
  const meshes = [
    instance(new ConeGeometry(1, 1, 7), counts[0], trees),
    instance(new IcosahedronGeometry(1), counts[1], trees),
    instance(new IcosahedronGeometry(1), counts[2], trees),
    instance(new BoxGeometry(1, 1, 1), counts[3], landmarks),
    instance(new IcosahedronGeometry(1), counts[4], landmarks),
  ]
  const trunks = instance(new CylinderGeometry(.65, 1, 1, 5), counts[0] + counts[1], trees)
  const tree = new Object3D(), color = new Color()
  for (const i of placements) {
    const u = objects[i], v = objects[i + 1]
    const h = objects[i + 2], r = objects[i + 3], kind = objects[i + 4]
    const mesh = meshes[kind]
    const ground = typeof y === 'function' ? y(u, v) : heightAt(y, cols, rows, u, v)
    tree.position.set((u - .5) * widthM, ground, (v - .5) * heightM)
    tree.rotation.y = kind === 3 ? 0 : i * 2.4
    if (kind < 2) {
      tree.position.y += h * .16
      tree.scale.set(r * .105, h * .55, r * .105)
      tree.updateMatrix()
      trunks.setColorAt(trunks.count, color.setHex(0x6d5038))
      trunks.setMatrixAt(trunks.count++, tree.matrix)
      tree.position.y = ground + h * .59
      tree.scale.set(r, h * (kind === 0 ? .85 : .42), r * .93)
    } else if (kind === 3) {
      tree.position.y = ground + (h - r * .6) / 2
      tree.scale.set(2 * r, h + r * .6, 1.65 * r)
    } else {
      tree.position.y = ground + h * .32
      tree.scale.set(r, h * .72, r * .91)
    }
    tree.updateMatrix()
    mesh.setColorAt(mesh.count, color.setHex(objects[i + 5]))
    mesh.setMatrixAt(mesh.count++, tree.matrix)
  }
  for (const mesh of [...meshes, trunks]) mesh.visible = mesh.count > 0
  return { trees, landmarks }
}
