import {
  BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, Fog, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  Scene, SRGBColorSpace, TextureLoader, WebGLRenderer,
  AmbientLight, DirectionalLight, ConeGeometry, IcosahedronGeometry, InstancedMesh, Object3D, Group,
} from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { Director } from './camera'
import { Race } from './race'
import { Labels } from './labels'
import { worldAt } from './scan/registration'
import { replaySurface } from './scan/replay-surface'
import { features } from './scan/terrain'
import { mapCanvas } from './scan/texture'
import { relativeHeights, selectedHeights, type ReplayMap } from './scan/workspace'

function legMaterial(opacity: number) {
  return new LineMaterial({
    color: 0x8c279f, dashed: true, dashSize: 11, gapSize: 6,
    depthTest: false, depthWrite: false, fog: false, transparent: true, opacity,
  })
}

export class TerrainView {
  readonly director: Director
  private renderer: WebGLRenderer
  private scene = new Scene()
  private mist = new Fog(0xe4ece1)
  private labels: Labels
  private terrain = new Group()
  private overlay = new MeshLambertMaterial({
    alphaTest: .4, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    depthWrite: false,
  })
  private paper?: CanvasTexture
  private ground?: CanvasTexture
  private course = false
  private legs: Line2[] = []
  private normalLeg = legMaterial(.68)
  private activeLeg = legMaterial(1)
  private route = new LineGeometry()
  private lastPartial = -1
  private land = new MeshBasicMaterial()
  private forest = new Group()
  private outline!: LineMaterial
  private trail!: LineMaterial
  private width = 1
  private height = 1

  constructor(private race: Race, canvas: HTMLCanvasElement, seek: (time: number) => void) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.director = new Director(race)
    this.scene.background = new Color(this.mist.color)
    this.scene.fog = this.mist
    this.labels = new Labels(race, seek)
  }

  private texture(canvas: HTMLCanvasElement) {
    const texture = new CanvasTexture(canvas)
    texture.colorSpace = SRGBColorSpace
    texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
    return texture
  }

  private addTrees(inside: (x: number, z: number) => boolean) {
    const trees = this.race.trees
    const foliage = new MeshLambertMaterial({ flatShading: true })
    const trunks = new InstancedMesh(new CylinderGeometry(.42, .55, 1, 5),
      new MeshLambertMaterial({ color: 0x64553e }), trees.length / 4)
    const pines = new InstancedMesh(new ConeGeometry(1, 1, 7), foliage, trees.length / 4)
    const crowns = new InstancedMesh(new IcosahedronGeometry(1), foliage, trees.length / 4)
    const palette = [0x28654c, 0x3c7651, 0x4e8855, 0x5e8b54, 0x77a454,
      0x689751, 0x4e854c, 0x719745, 0x5d8a4b, 0x488159].map(tint => new Color(tint))
    const tree = new Object3D()
    trunks.count = pines.count = crowns.count = 0
    for (let i = 0; i < trees.length; i += 4) {
      const x = trees[i] / 10
      const z = trees[i + 1] / 10
      if (inside(x, z)) continue
      const size = trees[i + 2] / 10
      const species = trees[i + 3]
      const pine = species < 4
      const mesh = pine ? pines : crowns
      const ground = this.race.terrain(x, z)
      tree.position.set(x, ground + size * .11, z)
      tree.scale.set(1, size * .5, 1)
      tree.updateMatrix()
      trunks.setMatrixAt(trunks.count++, tree.matrix)
      tree.position.y = ground + size * .52
      tree.rotation.y = i
      const radius = size * (pine ? .31 : .41)
      tree.scale.set(radius, size * (pine ? .9 : .49), radius)
      tree.updateMatrix()
      mesh.setColorAt(mesh.count, palette[species])
      mesh.setMatrixAt(mesh.count++, tree.matrix)
    }
    this.forest.add(trunks, pines, crowns)
  }

  async load(map: ReplayMap) {
    this.land.map = await new TextureLoader().loadAsync('./data/terrain.webp')
    this.land.map.colorSpace = SRGBColorSpace
    this.land.map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
    const light = new DirectionalLight(0xfffef9, 1.8)
    light.position.set(300, 600, -500)
    this.scene.add(new AmbientLight(0xffffff, 1.92), light, this.terrain, this.forest)
    this.apply(map)
    // A screen-width casing keeps the route readable over woodland and print.
    this.outline = this.line(0xfffdf6, 1)
    this.trail = this.line(0xff501d, 2)
  }

  private clearMap() {
    this.ground?.dispose()
    this.paper?.dispose()
    for (const leg of this.legs) {
      this.scene.remove(leg)
      leg.geometry.dispose()
    }
    this.legs = []
    this.route.dispose()
    this.lastPartial = -1
    this.terrain.traverse(mesh => {
      if (mesh instanceof Mesh) mesh.geometry.dispose()
    })
    this.terrain.clear()
    this.forest.traverse(mesh => {
      if (mesh instanceof InstancedMesh) {
        mesh.geometry.dispose()
        mesh.material.dispose()
        mesh.dispose()
      }
    })
    this.forest.clear()
  }

  apply(map: ReplayMap) {
    const { model, options, transform } = map
    const surface = replaySurface(model, selectedHeights(model, options.source), transform,
      this.race.heights, options.exaggeration, relativeHeights(map))
    const mesh = new BufferGeometry()
    mesh.setAttribute('position', new BufferAttribute(surface.positions, 3))
    mesh.setAttribute('uv', new BufferAttribute(surface.uv, 2))
    mesh.setIndex(new BufferAttribute(surface.indices, 1))
    mesh.computeVertexNormals()
    const overlay = new BufferGeometry()
    overlay.setAttribute('position', mesh.getAttribute('position'))
    overlay.setAttribute('normal', mesh.getAttribute('normal'))
    overlay.setAttribute('uv', new BufferAttribute(surface.mapUV, 2))
    overlay.setIndex(new BufferAttribute(surface.mapIndices, 1))
    const sheet = new Mesh(overlay, this.overlay)
    sheet.renderOrder = 1
    const ground = mapCanvas(model, undefined, options.contours, options.course)
    const paper = mapCanvas(model, map.original, options.contours, false)
    this.clearMap()
    this.race.terrain = surface.terrain
    this.ground = this.texture(ground)
    this.paper = this.texture(paper)
    this.terrain.add(new Mesh(mesh, this.land), sheet)

    // Local scan objects are centred on the page. The race uses east and south in metres.
    const [a, b, c, d, e, f] = transform
    const { widthM, heightM } = model
    const cover = features(model, (u, v) => {
      const { x, z } = worldAt(transform, u, v)
      return surface.terrain(x, z)
    })
    const placed = new Group()
    placed.matrixAutoUpdate = false
    placed.matrix.set(
      a / widthM, 0, b / heightM, c + (a + b) / 2,
      0, 1, 0, 0,
      d / widthM, 0, e / heightM, f + (d + e) / 2,
      0, 0, 0, 1,
    )
    if (options.trees) this.addTrees(surface.inside)
    cover.trees.visible = options.trees
    cover.landmarks.visible = options.landmarks
    placed.add(cover.trees, cover.landmarks)
    this.forest.add(placed)

    for (let destination = 1; destination < this.race.data.controls.length; destination++) {
      const geometry = new LineGeometry().setPositions(this.race.legVertices(destination))
      const leg = new Line2(geometry, this.normalLeg)
      leg.computeLineDistances()
      this.legs.push(leg)
      this.scene.add(leg)
    }

    const vertices = this.race.data.track.slice(0, this.race.duration + 1)
      .flatMap(([x, z]) => [x, this.race.terrain(x, z) + 2, z])
    this.route.setPositions(vertices)
    this.showCourse(this.course)
  }

  showCourse(active: boolean) {
    this.course = active
    this.overlay.map = (active ? this.paper : this.ground)!
    this.forest.visible = !active
    for (const leg of this.legs) leg.visible = !active
    this.land.color.set(active ? 0xccccbe : 0xffffff)
  }

  private line(color: number, order: number) {
    const material = new LineMaterial({
      color, depthTest: false, depthWrite: false, fog: false, transparent: true,
    })
    const line = new Line2(this.route, material)
    line.renderOrder = order
    this.scene.add(line)
    return material
  }

  private showPath(time: number, preview: boolean) {
    const end = this.route.getAttribute('instanceEnd')
    // Both strokes share the same end point so even the white rim stops at the runner.
    const setEnd = (index: number, t: number) => {
      const { x, z } = this.race.at(t)
      end.setXYZ(index, x, this.race.terrain(x, z) + 2, z)
      end.needsUpdate = true
    }
    if (this.lastPartial !== -1) setEnd(this.lastPartial, this.lastPartial + 1)
    this.lastPartial = Number.isInteger(time) ? -1 : Math.floor(time)
    if (this.lastPartial !== -1) setEnd(this.lastPartial, time)
    this.route.instanceCount = preview ? this.race.duration : Math.ceil(time)
    this.trail.color.setHex(preview ? 0xff501d : 0x075444)
  }

  resize() {
    const canvas = this.renderer.domElement
    this.width = canvas.clientWidth
    this.height = canvas.clientHeight
    this.renderer.setSize(this.width, this.height, false)
    const compact = this.width <= 790 || this.height <= 590
    const top = document.querySelector('header')!.getBoundingClientRect().bottom
    const bottom = document.querySelector(compact ? '#dock' : '.player')!.getBoundingClientRect().top
    const right = compact ? document.querySelector('aside')!.getBoundingClientRect().left : this.width
    this.director.resize(this.width, this.height, top, bottom, right)
    this.labels.resize(top, bottom, right)
  }

  draw(time: number, dt: number, immediate: boolean, preview: boolean) {
    const pose = this.director.update(time, dt, immediate)
    this.mist.near = pose.range * .99
    this.mist.far = pose.range * 1.72
    this.showPath(time, preview)
    const factor = (this.width < 650 ? .75 : 1) * (pose.range < 1150 ? 1.2 : 1)
    const destination = this.race.nextControl(time)
    this.normalLeg.linewidth = 2 * factor
    this.activeLeg.linewidth = 3.5 * factor
    // Move the dashes toward the next control even when it is beyond the camera frame.
    this.activeLeg.dashOffset = -time * .3
    this.legs.forEach((leg, index) => {
      const active = index + 1 === destination
      leg.material = active ? this.activeLeg : this.normalLeg
      leg.renderOrder = active ? 0 : -1
    })
    this.outline.linewidth = 7.4 * factor
    this.trail.linewidth = 4.5 * factor
    this.renderer.render(this.scene, this.director.camera)
    this.labels.draw(this.director.camera, this.width, this.height, time, pose.yaw, pose.range, this.course)
  }

  bindGestures(canvas: HTMLCanvasElement, change: () => void, getTime: () => number) {
    const pointers = new Map<number, PointerEvent>()
    const distance = () => {
      const [a, b] = pointers.values()
      return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    }
    canvas.onpointerdown = event => {
      canvas.setPointerCapture(event.pointerId)
      pointers.set(event.pointerId, event)
    }
    canvas.onpointermove = event => {
      const last = pointers.get(event.pointerId)
      if (!last) return
      const gap = pointers.size === 2 ? distance() : 0
      pointers.set(event.pointerId, event)
      if (gap) this.director.magnify(gap / Math.max(1, distance()), getTime())
      else this.director.rotate(event.clientX - last.clientX, event.clientY - last.clientY)
      change()
    }
    canvas.onlostpointercapture = event => pointers.delete(event.pointerId)
    canvas.addEventListener('wheel', event => {
      event.preventDefault()
      this.director.magnify(Math.exp(event.deltaY * (event.ctrlKey ? .009 : .0015)), getTime())
      change()
    }, { passive: false })
  }
}
