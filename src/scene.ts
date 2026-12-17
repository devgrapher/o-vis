import {
  BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, Fog, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  Scene, SRGBColorSpace, Vector3, WebGLRenderer,
  AmbientLight, DirectionalLight, ConeGeometry, IcosahedronGeometry, InstancedMesh, Object3D, Group,
} from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { Director } from './camera'
import { coursePoints, legVertices, Race } from './race'
import { Labels } from './labels'
import { worldAt } from './scan/registration'
import type { Path, Surface } from './path'
import { features } from './scan/terrain'
import { mapCanvas } from './scan/texture'
import type { Place, ReplayMap } from './map'
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js'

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
  private legs: { line: Line2, destination?: number }[] = []
  private normalLeg = legMaterial(.68)
  private activeLeg = legMaterial(1)
  private route = new LineSegmentsGeometry()
  private starts: number[] = []
  private ends: number[] = []
  private terrainAt!: (x: number, z: number) => number
  private lastPartial = -1
  private land = new MeshBasicMaterial()
  private forest = new Group()
  private outline!: LineMaterial
  private trail!: LineMaterial
  private width = 1
  private height = 1

  constructor(private race: Race | undefined, canvas: HTMLCanvasElement, seek: (time: number) => void,
              private root: ShadowRoot, places: Place[]) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.director = new Director(race)
    this.scene.background = new Color(this.mist.color)
    this.scene.fog = this.mist
    this.labels = new Labels(race, seek, root, places)
  }

  private texture(canvas: HTMLCanvasElement) {
    const texture = new CanvasTexture(canvas)
    texture.colorSpace = SRGBColorSpace
    texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
    return texture
  }

  private addTrees(trees: Float32Array, inside: (x: number, z: number) => boolean) {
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
      const x = trees[i]
      const z = trees[i + 1]
      if (inside(x, z)) continue
      const size = trees[i + 2]
      const species = trees[i + 3]
      const pine = species < 4
      const mesh = pine ? pines : crowns
      const ground = this.terrainAt(x, z)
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

  load(map: ReplayMap, surface: Surface, path?: Path) {
    const light = new DirectionalLight(0xfffef9, 1.8)
    light.position.set(300, 600, -500)
    this.scene.add(new AmbientLight(0xffffff, 1.92), light, this.terrain, this.forest)
    this.apply(map, surface, path)
    // A screen-width casing keeps the route readable over woodland and print.
    if (this.race) {
      this.outline = this.line(0xfffdf6, 1)
      this.trail = this.line(0xff501d, 2)
    }
  }

  private clearMap() {
    this.land.map?.dispose()
    this.ground?.dispose()
    this.paper?.dispose()
    for (const { line } of this.legs) {
      this.scene.remove(line)
      line.geometry.dispose()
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

  apply(map: ReplayMap, surface: Surface, path?: Path) {
    const { model, options, transform } = map
    const { inside, terrain } = surface
    const { race, director } = this
    const controls = coursePoints(map, race)
    const frame: Vector3[] = []
    if (race) {
      for (const [x, z] of race.data.track) {
        if (inside(x, z)) frame.push(new Vector3(x, terrain(x, z), z))
      }
    }
    for (const { position: [x, z] } of controls) {
      if (inside(x, z)) frame.push(new Vector3(x, terrain(x, z), z))
    }
    if (!frame.length) {
      for (const u of [0, .5, 1]) for (const v of [0, .5, 1]) {
        const { x, z } = worldAt(transform, u, v)
        frame.push(new Vector3(x, terrain(x, z), z))
      }
    }
    director.frame = frame
    director.inside = inside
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
    this.terrainAt = terrain
    if (race) race.terrain = terrain
    this.land.map = map.background ? this.texture(map.background) : null
    this.land.needsUpdate = true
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
    if (options.trees && map.trees) this.addTrees(map.trees, inside)
    cover.trees.visible = options.trees
    cover.landmarks.visible = options.landmarks
    placed.add(cover.trees, cover.landmarks)
    this.forest.add(placed)

    this.labels.setCourse(controls, !!map.coursePoints?.length)
    for (let i = 1; i < controls.length; i++) {
      const start = controls[i - 1], end = controls[i]
      if (end.visit !== start.visit + 1) continue
      const geometry = new LineGeometry().setPositions(legVertices(start.position, end.position, terrain))
      const line = new Line2(geometry, this.normalLeg)
      line.computeLineDistances()
      this.legs.push({ line, destination: end.time === undefined ? undefined : end.visit })
      this.scene.add(line)
    }

    if (race && path) {
      this.starts = path.starts
      this.ends = path.ends
      this.route.setPositions(path.vertices)
    }
    this.showCourse(this.course)
  }

  showCourse(active: boolean) {
    this.course = active
    this.overlay.map = (active ? this.paper : this.ground)!
    this.forest.visible = !active
    for (const { line } of this.legs) line.visible = !active
    this.land.color.set(active ? 0xccccbe : 0xffffff)
  }

  private line(color: number, order: number) {
    const material = new LineMaterial({
      color, depthTest: false, depthWrite: false, fog: false, transparent: true,
    })
    const line = new LineSegments2(this.route, material)
    line.renderOrder = order
    this.scene.add(line)
    return material
  }

  private showPath(time: number, preview: boolean) {
    const race = this.race!
    const end = this.route.getAttribute('instanceEnd')
    const setEnd = (index: number, t: number) => {
      const { x, z } = race.at(t)
      end.setXYZ(index, x, this.terrainAt(x, z) + 2, z)
      end.needsUpdate = true
    }
    // Segment end times exclude missing samples, pauses and off-map sections.
    if (this.lastPartial !== -1) setEnd(this.lastPartial, this.ends[this.lastPartial])
    let lo = 0, hi = this.ends.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.ends[mid] <= time) lo = mid + 1
      else hi = mid
    }
    this.lastPartial = !preview && lo < this.ends.length && time > this.starts[lo] ? lo : -1
    if (this.lastPartial !== -1) setEnd(lo, time)
    this.route.instanceCount = preview ? this.ends.length : lo + Number(this.lastPartial !== -1)
    this.trail.color.setHex(preview ? 0xff501d : 0x075444)
  }

  resize() {
    const canvas = this.renderer.domElement
    this.width = canvas.clientWidth
    this.height = canvas.clientHeight
    this.renderer.setSize(this.width, this.height, false)
    const compact = this.width <= 790 || this.height <= 590
    const origin = canvas.getBoundingClientRect()
    const rect = (selector: string) => this.root.querySelector(selector)!.getBoundingClientRect()
    const top = rect('header').bottom - origin.top
    const bottom = rect('#dock').top - origin.top
    const right = compact ? rect('aside').left - origin.left : this.width
    this.director.resize(this.width, this.height, top, bottom, right)
    this.labels.resize(top, bottom, right, this.terrainAt)
  }

  draw(time: number, dt: number, immediate: boolean, preview: boolean) {
    const pose = this.director.update(time, dt, immediate)
    this.mist.near = pose.range * .99
    this.mist.far = pose.range * 1.72
    if (this.race) this.showPath(time, preview)
    const factor = (this.width < 650 ? .75 : 1) * (pose.range < 1150 ? 1.2 : 1)
    const destination = this.race?.nextControl(time)
    this.normalLeg.linewidth = 2 * factor
    this.activeLeg.linewidth = 3.5 * factor
    // Move the dashes toward the next control even when it is beyond the camera frame.
    this.activeLeg.dashOffset = -time * .3
    for (const leg of this.legs) {
      const active = leg.destination !== undefined && leg.destination === destination
      leg.line.material = active ? this.activeLeg : this.normalLeg
      leg.line.renderOrder = active ? 0 : -1
    }
    if (this.race) {
      this.outline.linewidth = 7.4 * factor
      this.trail.linewidth = 4.5 * factor
    }
    this.renderer.render(this.scene, this.director.camera)
    this.labels.draw(this.director.camera, this.width, this.height, time, pose.yaw, pose.range, this.course, this.director.inside)
  }

  destroy() {
    this.clearMap()
    for (const material of [this.overlay, this.land, this.trail, this.outline, this.activeLeg, this.normalLeg]) {
      material?.dispose()
    }
    this.renderer.dispose()
  }

  bindGestures(canvas: HTMLCanvasElement, change: () => void, getTime: () => number, signal: AbortSignal) {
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
    }, { passive: false, signal })
  }
}
