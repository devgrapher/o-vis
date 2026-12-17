import { type PerspectiveCamera, Vector3 } from 'three'
import { createElement, Flag, Mountain } from 'lucide'
import { clock, Race, type CoursePoint } from './race'
import type { Place } from './map'

type Label = { element: HTMLElement, anchor: Vector3, id: number, punch?: number }

export class Labels {
  private labels: Label[] = []
  private controlGap = 30
  private container: HTMLElement
  private runner: HTMLElement
  private text: HTMLElement
  private needle: HTMLElement
  private north: HTMLElement
  private scale: HTMLElement
  private metres: HTMLElement
  private top = 0
  private bottom = 0
  private right = 0

  constructor(private race: Race | undefined, private seek: (time: number) => void, root: ShadowRoot, private places: Place[]) {
    this.container = root.getElementById('labels')!
    this.runner = root.getElementById('runner')!
    this.text = root.getElementById('runner-label')!
    this.needle = root.querySelector('#compass i')!
    this.north = root.querySelector('#compass span')!
    this.scale = root.querySelector('.scale div')!
    this.metres = root.querySelector('.scale span')!
  }

  setCourse(points: CoursePoint[], mapped: boolean) {
    for (const { element } of this.labels) element.remove()
    this.labels = []
    const add = (element: HTMLElement, x: number, z: number, id = -1, punch?: number) => {
      const anchor = new Vector3(x, 0, z)
      this.labels.push({ element, anchor, id, punch })
      this.container.append(element)
    }
    points.forEach(({ position: [x, z], visit, time }, i) => {
      if (!i) return
      const button = document.createElement('button')
      const finish = i === points.length - 1
      button.className = 'control'
      if (finish) {
        button.classList.add('finish')
        button.append(createElement(Flag))
      } else button.textContent = String(visit)
      button.title = (finish ? '도착' : visit + '번') + (time === undefined ? '' : ' · ' + clock(time))
      button.setAttribute('aria-label', button.title)
      if (time === undefined) button.disabled = true
      else button.onclick = () => this.seek(time)
      add(button, x, z, visit, time)
    })
    // The printed triangle is a navigation aid with no punch or seek time.
    if (mapped && points.length > 1) {
      const start = document.createElement('span')
      start.className = 'course-start'
      start.setAttribute('role', 'img')
      start.setAttribute('aria-label', '출발 삼각형')
      start.append(document.createElement('i'))
      add(start, ...points[0].position, 0)
    }
    for (const { name, kind, x, z } of this.places) {
      const place = document.createElement('span')
      place.className = kind === 'river' ? 'place river' : 'place'
      if (kind === 'peak') place.append(createElement(Mountain))
      place.append(name)
      add(place, x, z)
    }
  }

  resize(top: number, bottom: number, right: number, terrain: (x: number, z: number) => number) {
    for (const { anchor } of this.labels) anchor.y = terrain(anchor.x, anchor.z) + 2
    this.top = top
    this.bottom = bottom
    this.right = right
    const size = parseFloat(getComputedStyle(this.container).getPropertyValue('--control-size'))
    this.controlGap = size + (right < this.container.clientWidth ? 1 : 3)
  }

  draw(camera: PerspectiveCamera, width: number, height: number, time: number, yaw: number, range: number, course: boolean, inside: (x: number, z: number) => boolean) {
    const project = (point: Vector3) => {
      const pos = point.clone().project(camera)
      return { x: (pos.x + 1) * width / 2, y: (1 - pos.y) * height / 2, depth: pos.z }
    }
    const place = (element: HTMLElement, x: number, y: number) => {
      element.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) translate(-50%,-50%)'
    }
    const runner = this.race?.timed && !this.race.inGap(time) ? this.race.at(time) : undefined
    const here = runner && inside(runner.x, runner.z)
      ? project(new Vector3(runner.x, this.race!.terrain(runner.x, runner.z) + 2, runner.z))
      : { x: -1000, y: -1000, depth: 2 }
    this.runner.hidden = Math.abs(here.depth) > 1
    if (!this.runner.hidden) place(this.runner, here.x, here.y)
    const destination = this.race?.nextControl(time)
    const current = Number(this.text.dataset.control)
    const halfWidth = this.text.offsetWidth / 2
    const labelHeight = this.text.offsetHeight
    const labelX = Math.min(this.right - halfWidth - 8, Math.max(halfWidth + 8, here.x))
    const roomAbove = here.y - this.top
    const roomBelow = this.bottom - here.y
    const below = (roomAbove < labelHeight + 26 && roomAbove < roomBelow) ||
      (time < 30 && this.bottom - this.top < 220 && roomBelow > labelHeight + 18)
    const labelY = here.y + (below ? 1 : -1) * (22 + labelHeight / 2)
    this.text.classList.toggle('below', below)
    this.text.style.setProperty('--shift', (labelX - here.x) + 'px')
    const taken: { x: number, y: number }[] = []
    for (const { element, anchor, id, punch } of this.labels) {
      const pos = project(anchor)
      const { depth } = pos
      let { x, y } = pos
      const outside = (id > 0 && !inside(anchor.x, anchor.z)) || depth > 1 || depth < -1 || x < 12 || x > width - 12 || y < 12 || y > height - 10
      const gap = id === -1 ? 68 : this.controlGap
      // Keep nearby numbered markers readable in the overview.
      for (const p of taken) {
        const distance = Math.hypot(x - p.x, y - p.y)
        if (id > 0 && distance > 0 && distance < gap) {
          x += (x - p.x) * (gap - distance) / distance
          y += (y - p.y) * (gap - distance) / distance
        }
      }
      const behindBadge = !this.text.hidden && Math.abs(labelX - x) < halfWidth + gap / 2 &&
        Math.abs(labelY - y) < (labelHeight + gap) / 2
      const overlap = behindBadge || Math.hypot(here.x - x, here.y - y) < gap ||
        taken.some(p => Math.hypot(p.x - x, p.y - y) < gap - .1)
      const underHeader = y < this.top + 10
      element.hidden = outside || overlap || (id <= 0 && (course || underHeader))
      if (element.hidden) continue
      if (id === 0) {
        const first = project(this.labels[0].anchor)
        element.firstElementChild!.setAttribute('style', 'rotate:' + Math.atan2(first.x - x, y - first.y) + 'rad')
      }
      if (id > 0 && punch !== undefined) {
        element.classList.toggle('done', punch <= time)
        element.classList.toggle('current', id === current)
        element.classList.toggle('destination', !course && id === destination)
      }
      place(element, x, y)
      taken.push({ x, y })
    }
    this.needle.style.transform = 'rotate(' + yaw + 'rad)'
    const radius = this.needle.clientHeight / 2 + 3
    this.north.style.transform = 'translate(' + Math.sin(yaw) * radius + 'px,' + -Math.cos(yaw) * radius + 'px)'
    const pixels = height / (2 * range * Math.tan(camera.fov * Math.PI / 360))
    const limit = Math.min(115, width * .2) / pixels
    const unit = 10 ** Math.floor(Math.log10(limit))
    const length = (limit >= 5 * unit ? 5 : limit >= 2 * unit ? 2 : 1) * unit
    this.metres.textContent = Number(length.toPrecision(3)) + ' m'
    this.scale.style.width = Math.round(length * pixels) + 'px'
  }
}
