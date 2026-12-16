import { PerspectiveCamera, Vector3 } from 'three'
import { clamp, mix, Race } from './race.ts'

type Pose = {
  target: Vector3
  yaw: number
  pitch: number
  range: number
}

export type Mode = 'auto' | 'follow' | 'all'

const rad = Math.PI / 180

export class Director {
  readonly camera = new PerspectiveCamera(32, 1, 2, 14000)
  mode: Mode = 'auto'
  private home!: Pose
  private current!: Pose
  private lastTime?: number
  private rotation = 0
  private tilt = 0
  private zoom = 1
  private portrait = false

  private race?: Race
  frame: Vector3[] = []
  inside = (_x: number, _z: number) => true

  constructor(race?: Race) {
    this.race = race
  }

  resize(width: number, height: number, top: number, bottom: number, rightEdge: number) {
    const race = this.race
    const samples = this.frame.length ? this.frame : race!.data.track
      .map(([x, z]) => new Vector3(x, race!.terrain(x, z), z))
    this.portrait = width < height * .92
    const viewport = Math.max(bottom - top, 1)
    const offsetX = (width - rightEdge) / 2
    this.camera.setViewOffset(width, height, offsetX, (height - bottom - top) / 2, width, height)
    const min = samples[0].clone(), max = min.clone()
    for (const p of samples) { min.min(p); max.max(p) }
    const tall = max.z - min.z > (max.x - min.x) * 1.2
    const yaw = tall && !this.portrait ? 81 * rad : -7 * rad
    const pitch = this.portrait ? 59 * rad : 43 * rad
    const target = min.add(max).multiplyScalar(.5)
    const halfWidth = Math.max(1, Math.min(rightEdge / 2 - 20, width * (this.portrait ? .375 : .407)))
    const halfHeight = Math.max(1, Math.min(viewport / 2 - 18, viewport * (this.portrait ? .42 : .405)))
    const focal = height * .5 / Math.tan(this.camera.fov * rad * .5)
    // In camera coordinates, find the nearest range enclosing every GPS sample
    // in the usable rectangle. Recenter for perspective foreshortening.
    const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
    const back = this.offset(yaw, pitch)
    const up = back.clone().cross(right)
    let range = 0
    for (let step = 0; step < 4; step++) {
      let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity
      range = 0
      for (const point of samples) {
        const diff = point.clone().sub(target)
        const u = diff.dot(right)
        const v = diff.dot(up)
        const depth = diff.dot(back)
        minU = Math.min(minU, u - depth * halfWidth / focal)
        maxU = Math.max(maxU, u + depth * halfWidth / focal)
        minV = Math.min(minV, v - depth * halfHeight / focal)
        maxV = Math.max(maxV, v + depth * halfHeight / focal)
        range = Math.max(range, depth + focal * Math.max(Math.abs(u) / halfWidth, Math.abs(v) / halfHeight))
      }
      target.addScaledVector(right, (minU + maxU) * .5)
      target.addScaledVector(up, (minV + maxV) * .5)
    }
    range = Math.max(35, range)
    this.camera.far = Math.max(14000, range * 3)
    this.camera.updateProjectionMatrix()
    this.home = { target, yaw, pitch, range }
  }

  private offset(yaw: number, pitch: number) {
    return new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch))
  }

  private compose(time: number, span = this.race?.continuousRange(time)): Pose {
    const runner = this.race?.at(time)
    if (!this.race?.timed || !runner || !span || time > span.end || !this.inside(runner.x, runner.z) || this.mode === 'all') {
      return { ...this.home, target: this.home.target.clone() }
    }
    const intro = clamp((time - 10) / 190, 0, 1)
    const amount = this.mode === 'follow' ? 1 : intro * intro * (3 - 2 * intro)
    const nearest = this.race.data.splits.reduce((d, t) => t ? Math.min(d, Math.abs(t - time)) : d, Infinity)
    const focus = Math.exp(-((nearest / 74) ** 2))
    // Average the centre over a short window. Heading changes over a much longer arc
    // so searching for a control or doubling back never whips the camera around.
    const target = new Vector3()
    let count = 0
    for (let i = -4; i <= 6; i++) {
      const { x, z } = this.race.at(clamp(time + i * 6, span.start, span.end))
      if (!this.inside(x, z)) continue
      count++
      target.add(new Vector3(x, this.race.terrain(x, z), z))
    }
    target.divideScalar(count)
    const before = this.race.at(Math.max(span.start, time - 110))
    const after = this.race.at(Math.min(span.end, time + 110))
    const turn = clamp((after.z - before.z) * .0013, -.36, .36)
    const close = this.mode === 'follow'
    const range = close ? 460 : mix(1070, 595, focus)
    return {
      target: this.home.target.clone().lerp(target, amount),
      yaw: this.home.yaw + amount * turn,
      pitch: mix(this.home.pitch, (close ? 39 : 40 + focus * 8) * rad, amount),
      range: mix(this.home.range, range * (this.portrait ? 1.34 : 1), amount),
    }
  }

  update(time: number, dt: number, immediate: boolean) {
    const span = this.race?.continuousRange(time)
    const pose = this.compose(time, span)
    if (span && time <= span.end && this.lastTime !== undefined &&
        (this.lastTime < span.start || this.lastTime > span.end)) immediate = true
    this.lastTime = time
    if (this.zoom < 1 && this.race?.timed && !this.race.inGap(time)) {
      const { x, z } = this.race.at(time)
      if (this.inside(x, z)) pose.target.lerp(new Vector3(x, this.race.terrain(x, z), z), 1 - this.zoom ** 2)
    }
    pose.yaw += this.rotation
    pose.pitch = clamp(pose.pitch + this.tilt, 28 * rad, 86 * rad)
    pose.range = clamp(pose.range * this.zoom, Math.min(170, this.home.range / 10), this.home.range * 1.15)
    if (!this.current || immediate) this.current = { ...pose, target: pose.target.clone() }
    const current = this.current
    const ease = 1 - Math.exp(-dt * 8)
    current.target.lerp(pose.target, ease)
    current.range = mix(current.range, pose.range, ease)
    current.yaw += Math.atan2(Math.sin(pose.yaw - current.yaw), Math.cos(pose.yaw - current.yaw)) * ease
    current.pitch = mix(current.pitch, pose.pitch, ease)
    this.camera.position.copy(current.target).addScaledVector(this.offset(current.yaw, current.pitch), current.range)
    this.camera.lookAt(current.target)
    this.camera.updateMatrixWorld()
    return current
  }

  reset(mode: Mode) {
    this.rotation = this.tilt = 0
    this.zoom = 1
    this.mode = mode
  }

  north(time: number) {
    this.rotation = -this.compose(time).yaw
    this.tilt = 20 * rad
  }

  rotate(dx: number, dy: number) {
    this.rotation -= dx * .006
    this.tilt = clamp(this.tilt + dy * .005, -.67, .85)
  }

  magnify(factor: number, time: number) {
    const base = this.compose(time).range
    this.zoom = clamp(this.zoom * factor, Math.min(170, this.home.range / 10) / base, this.home.range * 1.15 / base)
  }
}
