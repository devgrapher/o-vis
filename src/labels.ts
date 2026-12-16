import { type PerspectiveCamera, Vector3 } from 'three'
import { createElement, Flag, Mountain } from 'lucide'
import { clock, Race } from './race'

type Label = { element: HTMLElement, anchor: Vector3, id: number }

export class Labels {
  private labels: Label[] = []
  private container = document.getElementById('labels')!
  private controlGap = 30
  private runner = document.querySelector<HTMLElement>('#runner')!
  private text = document.querySelector<HTMLElement>('#runner-label')!
  private needle = document.querySelector<HTMLElement>('#compass i')!
  private north = document.querySelector<HTMLElement>('#compass span')!
  private scale = document.querySelector<HTMLElement>('.scale div')!
  private metres = document.querySelector<HTMLElement>('.scale span')!
  private top = 0
  private bottom = 0
  private right = 0

  constructor(private race: Race, seek: (time: number) => void) {
    const add = (element: HTMLElement, x: number, z: number, id = -1) => {
      const anchor = new Vector3(x, 0, z)
      this.labels.push({ element, anchor, id })
      this.container.append(element)
    }
    race.data.controls.forEach(([x, z], i) => {
      if (!i) return
      const button = document.createElement('button')
      const time = race.data.splits[i]
      button.className = 'control'
      if (i === 16) {
        button.classList.add('finish')
        button.append(createElement(Flag))
      } else button.textContent = String(i)
      button.title = (i === 16 ? '도착' : i + '번') + ' · ' + clock(time)
      button.setAttribute('aria-label', button.title)
      button.onclick = () => seek(time)
      add(button, x, z, i)
    })
    const peak = document.createElement('span')
    peak.className = 'place'
    peak.append(createElement(Mountain), '도솔산 207 m')
    add(peak, -488, -281)
    const stream = document.createElement('span')
    stream.className = 'place river'
    stream.textContent = '갑천'
    add(stream, -778, 445)
  }

  resize(top: number, bottom: number, right: number) {
    for (const { anchor } of this.labels) anchor.y = this.race.terrain(anchor.x, anchor.z) + 2
    this.top = top
    this.bottom = bottom
    this.right = right
    const size = parseFloat(getComputedStyle(this.container).getPropertyValue('--control-size'))
    this.controlGap = size + (right < window.innerWidth ? 1 : 3)
  }

  draw(camera: PerspectiveCamera, width: number, height: number, time: number, yaw: number, range: number, course: boolean) {
    const project = (point: Vector3) => {
      const pos = point.clone().project(camera)
      return { x: (pos.x + 1) * width / 2, y: (1 - pos.y) * height / 2, depth: pos.z }
    }
    const place = (element: HTMLElement, x: number, y: number) => {
      element.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) translate(-50%,-50%)'
    }
    const runner = this.race.at(time)
    const here = project(new Vector3(runner.x, this.race.terrain(runner.x, runner.z) + 2, runner.z))
    place(this.runner, here.x, here.y)
    const times = this.race.data.splits
    const destination = this.race.nextControl(time)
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
    for (const { element, anchor, id } of this.labels) {
      const pos = project(anchor)
      const { depth } = pos
      let { x, y } = pos
      const outside = depth > 1 || depth < -1 || x < 12 || x > width - 12 || y < 12 || y > height - 10
      const gap = id === -1 ? 68 : this.controlGap
      // Keep nearby numbered markers readable in the overview, especially 8 and 9.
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
      element.hidden = outside || overlap || (id === -1 && (course || underHeader))
      if (element.hidden) continue
      if (id > 0) {
        element.classList.toggle('done', times[id] <= time)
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
    const length = [500, 200, 100, 50, 20, 10, 5].find(m => pixels * m < 115) ?? 5
    this.metres.textContent = length + ' m'
    this.scale.style.width = Math.round(length * pixels) + 'px'
  }
}
