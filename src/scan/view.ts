import {
  CanvasTexture, DirectionalLight, Group, HemisphereLight, InstancedMesh, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, MOUSE, TOUCH, OrthographicCamera, PlaneGeometry, Scene, SRGBColorSpace,
  Raycaster, Vector2, Vector3, WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { features, surface } from './terrain'
import { heightAt, type Model, type Point } from './model'
import { mapCanvas } from './texture'

export type Layer = 'land' | 'paper' | 'flat'
export interface Display {
  layer: Layer
  exaggeration: number
  heights: Float32Array
  trees: boolean
  landmarks: boolean
  contours: boolean
  course: boolean
}

function dispose(group: Group) {
  group.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return
    mesh.geometry.dispose()
    mesh.material.dispose()
    if (mesh instanceof InstancedMesh) mesh.dispose()
  })
  group.clear()
}

export class ScanView {
  private renderer: WebGLRenderer
  private layout = new ResizeObserver(() => this.resize())
  private scene = new Scene()
  private camera = new OrthographicCamera(-1, 1, 1, -1, .1, 100000)
  private controls: OrbitControls
  private body = new Group()
  private flat = new Group()
  private land!: Mesh<PlaneGeometry, MeshStandardMaterial>
  private trees!: Group
  private landmarks!: Group
  private ground!: CanvasTexture
  private original!: CanvasTexture
  private highlight?: CanvasTexture
  private display!: Display
  private model!: Model
  private y!: Float32Array
  private span = 1
  private frame = 0
  private width = 1
  private height = 1
  private home = true
  private saved?: { position: Vector3, target: Vector3, zoom: number, minZoom: number, home: boolean }

  constructor(private canvas: HTMLCanvasElement, private onView: (scale: number, yaw: number) => void) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true })
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.maxPolarAngle = Math.PI * .455
    this.controls.zoomToCursor = true
    this.controls.minZoom = .4
    this.controls.maxZoom = 36
    this.controls.addEventListener('change', () => this.draw())
    this.controls.addEventListener('start', () => this.home = false)
    const sun = new DirectionalLight(0xfff5dd, 2.5)
    sun.position.set(-.55, .85, .65)
    this.scene.add(new HemisphereLight(0xfffefa, 0x928d7f, 1.65), sun, this.body, this.flat)
    this.layout.observe(canvas)
    this.resize()
  }

  destroy() {
    this.layout.disconnect()
    cancelAnimationFrame(this.frame)
    this.controls.dispose()
    this.ground?.dispose()
    this.original?.dispose()
    this.highlight?.dispose()
    dispose(this.flat)
    dispose(this.body)
    this.renderer.dispose()
  }

  private texture(canvas: HTMLCanvasElement) {
    const map = new CanvasTexture(canvas)
    map.colorSpace = SRGBColorSpace
    map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
    return map
  }

  load(model: Model, original: HTMLCanvasElement, display: Display, reset: boolean) {
    reset ||= model.widthM !== this.model?.widthM || model.heightM !== this.model?.heightM
    this.model = model
    this.ground?.dispose()
    this.original?.dispose()
    this.highlight?.dispose()
    this.highlight = undefined
    this.original = this.texture(original)
    this.ground = this.texture(mapCanvas(model, undefined, false, false))
    dispose(this.flat)
    const plane = new PlaneGeometry(model.widthM, model.heightM)
    plane.rotateX(-Math.PI / 2)
    this.flat.add(new Mesh(plane, new MeshBasicMaterial({ map: this.original, alphaTest: .45 })))
    this.span = Math.max(model.widthM, model.heightM)
    this.camera.far = Math.max(10000, this.span * 10)
    this.frustum()
    this.update(display, true)
    if (reset) {
      this.saved = undefined
      this.fit()
    }
  }

  private overlay(display: Display) {
    const paper = display.layer === 'land' ? undefined : this.original.image
    return this.highlight = this.texture(mapCanvas(this.model, paper, display.contours, display.course))
  }

  update(display: Display, reload = false) {
    const prev = this.display
    this.display = { ...display }
    const flat = display.layer === 'flat'
    const land = display.layer === 'land'
    const { widthM, heightM } = this.model
    if (reload || prev.heights !== display.heights || prev.exaggeration !== display.exaggeration) {
      dispose(this.body)
      const { grid, edge, y, middle } = surface(this.model, display.heights, display.exaggeration)
      this.y = y
      this.land = new Mesh(grid, new MeshStandardMaterial({ alphaTest: .35 }))
      this.land.name = 'Terrain'
      const cover = features(this.model, y)
      this.trees = cover.trees
      this.landmarks = cover.landmarks
      this.body.add(this.land, edge, this.trees, this.landmarks)
      this.body.userData = { widthM, heightM, originHeightM: middle, verticalExaggeration: display.exaggeration }
    }
    this.body.visible = !flat
    this.flat.visible = flat
    this.trees.visible = land && display.trees
    this.landmarks.visible = land && display.landmarks
    if (reload || prev.layer !== display.layer || prev.course !== display.course || prev.contours !== display.contours) {
      this.highlight?.dispose()
      this.highlight = undefined
    }
    const map = display.contours || (land && display.course)
      ? this.highlight ?? this.overlay(display)
      : land ? this.ground : this.original
    const mesh = flat ? this.flat.children[0] as Mesh<PlaneGeometry, MeshBasicMaterial> : this.land
    mesh.material.map = map
    mesh.material.needsUpdate = true
    this.controls.enableRotate = !flat
    this.controls.mouseButtons.LEFT = flat ? MOUSE.PAN : MOUSE.ROTATE
    this.controls.touches.ONE = flat ? TOUCH.PAN : TOUCH.ROTATE
    if (flat !== (prev?.layer === 'flat')) {
      if (flat) {
        this.saved = { position: this.camera.position.clone(), target: this.controls.target.clone(),
          zoom: this.camera.zoom, minZoom: this.controls.minZoom, home: this.home }
        this.fit()
      } else if (this.saved?.home) {
        this.fit()
      } else if (this.saved) {
        this.camera.position.copy(this.saved.position)
        this.controls.target.copy(this.saved.target)
        this.camera.zoom = this.saved.zoom
        this.controls.minZoom = this.saved.minZoom
        this.controls.maxZoom = this.saved.minZoom / .45 * 40
        this.camera.updateProjectionMatrix()
        this.home = this.saved.home
        this.controls.update()
      } else this.fit()
    }
    this.draw()
  }

  private frustum() {
    const perPixel = this.span / Math.max(1, Math.min(this.width, this.height))
    this.camera.right = this.width * perPixel / 2
    this.camera.left = -this.camera.right
    this.camera.top = this.height * perPixel / 2
    this.camera.bottom = -this.camera.top
    this.camera.updateProjectionMatrix()
  }

  resize() {
    if (!this.canvas.clientWidth || !this.canvas.clientHeight) return
    this.width = Math.max(1, this.canvas.clientWidth)
    this.height = Math.max(1, this.canvas.clientHeight)
    this.renderer.setSize(this.width, this.height, false)
    this.frustum()
    if (this.model && this.home) this.fit()
    this.draw()
  }

  fit() {
    const flat = this.display.layer === 'flat'
    const { widthM, heightM } = this.model
    const horizontal = this.width > this.height * .95
    const turn = horizontal !== (widthM > heightM)
    const yaw = flat ? 0 : turn ? 1.17 : -.31
    const pitch = flat ? Math.PI / 2 : horizontal ? .72 : .92
    const w = widthM * Math.cos(yaw) + heightM * Math.abs(Math.sin(yaw))
    const h = (heightM * Math.cos(yaw) + widthM * Math.abs(Math.sin(yaw))) * Math.sin(pitch)
    const pad = horizontal ? 110 : 54
    const zoom = Math.min(Math.max(150, this.width - pad) / w, Math.max(130, this.height - 160) / h)
    this.camera.zoom = this.camera.right * 2 / this.width * zoom
    this.controls.minZoom = this.camera.zoom * .45
    this.controls.maxZoom = this.camera.zoom * 40
    this.camera.updateProjectionMatrix()
    this.controls.target.set(0, 0, 0)
    this.camera.position.setFromSphericalCoords(Math.max(this.span * 3, 2000), Math.PI / 2 - pitch, yaw)
    this.home = true
    this.controls.update()
    this.draw()
  }

  north() {
    const distance = this.camera.position.distanceTo(this.controls.target)
    this.camera.position.setFromSphericalCoords(distance, this.controls.getPolarAngle(), 0).add(this.controls.target)
    this.home = false
    this.controls.update()
    this.draw()
  }

  zoom(factor: number) {
    this.home = false
    this.camera.zoom = Math.min(this.controls.maxZoom, Math.max(this.controls.minZoom, this.camera.zoom * factor))
    this.camera.updateProjectionMatrix()
    this.draw()
  }

  // Frame a rectangle on the paper in metres, leaving room for the tools.
  focusPaper(u: number, v: number, widthM: number, heightM: number, coverage?: number) {
    const target = this.controls.target
    this.camera.position.sub(target)
    target.set((u - .5) * this.model.widthM, 0, (v - .5) * this.model.heightM)
    this.camera.position.add(target)
    const scale = Math.min(this.width * (coverage ?? .62) / widthM, this.height * (coverage ?? .54) / heightM)
    this.zoom(scale * this.camera.right * 2 / (this.width * this.camera.zoom))
    this.controls.update()
  }

  // During editing the orthographic camera is locked normal to the paper.
  point(x: number, y: number) {
    const world = new Vector3(x / this.width * 2 - 1, 1 - y / this.height * 2, 0).unproject(this.camera)
    return { u: world.x / this.model.widthM + .5, v: world.z / this.model.heightM + .5 }
  }

  inspect(x: number, y: number) {
    const ray = new Raycaster()
    ray.setFromCamera(new Vector2(x / this.width * 2 - 1, 1 - y / this.height * 2), this.camera)
    const hit = ray.intersectObject(this.flat.visible ? this.flat.children[0] : this.land)[0]
    if (!hit?.uv) return
    const { cols, rows, ground } = this.model
    const u = hit.uv.x, v = 1 - hit.uv.y
    const pixel = Math.round(v * (ground.height - 1)) * ground.width + Math.round(u * (ground.width - 1))
    if (!ground.data[pixel * 4 + 3]) return
    return heightAt(this.display.heights, cols, rows, u, v)
  }

  project({ u, v }: Point) {
    const { widthM, heightM, cols, rows } = this.model
    const y = this.flat.visible ? 0 : heightAt(this.y, cols, rows, u, v)
    const p = new Vector3((u - .5) * widthM, y, (v - .5) * heightM).project(this.camera)
    return { x: (1 + p.x) * this.width / 2, y: (1 - p.y) * this.height / 2 }
  }

  private draw() {
    if (this.frame || !this.model) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.renderer.render(this.scene, this.camera)
      this.onView(this.width * this.camera.zoom / (this.camera.right * 2), this.controls.getAzimuthalAngle())
    })
  }

  async export() {
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js')
    const buffer = await new GLTFExporter().parseAsync(this.body, { binary: true, onlyVisible: true })
    return new Blob([buffer as ArrayBuffer], { type: 'model/gltf-binary' })
  }
}
