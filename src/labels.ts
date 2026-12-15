import { type PerspectiveCamera, Vector3 } from 'three'
import { createElement, Flag, Mountain } from 'lucide'
import { clock, Race } from './race'

type Label = { element: HTMLElement, anchor: Vector3, id: number }

export class Labels {
  private labels: Label[] = []
  private runner = document.querySelector<HTMLElement>('#runner')!
  private text = document.querySelector<HTMLElement>('#runner-label')!
  private needle = document.querySelector<HTMLElement>('#compass i')!
  private north = document.querySelector<HTMLElement>('#compass span')!
  private scale = document.querySelector<HTMLElement>('.scale div')!
  private metres = document.querySelector<HTMLElement>('.scale span')!

  constructor(private race: Race, seek: (time: number) => void) {
    const container = document.getElementById('labels')!
    const add = (element: HTMLElement, x: number, z: number, id = -1) => {
      const anchor = new Vector3(x, race.terrain(x, z) + 2, z)
      this.labels.push({ element, anchor, id })
      container.append(element)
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
    const current = times.findIndex((t, i) => time >= t && time < Math.min(t + 38, times[i + 1]))
    this.text.textContent = time < 30 ? '출발' : time >= this.race.duration ? '도착' :
      current > 0 ? current + '번 통과' : ''
    this.text.hidden = !this.text.textContent
    const taken = [here]
    if (!this.text.hidden) taken.push({ ...here, y: here.y - 40 })
    const runnerSlots = taken.length
    for (const { element, anchor, id } of this.labels) {
      const pos = project(anchor)
      const { depth } = pos
      let { x, y } = pos
      const outside = depth > 1 || depth < -1 || x < 12 || x > width - 12 || y < 12 || y > height - 10
      const gap = id === -1 ? 68 : width < 640 ? 25 : 30
      // Keep nearby numbered markers readable in the overview, especially 8 and 9.
      for (const p of taken.slice(runnerSlots)) {
        const distance = Math.hypot(x - p.x, y - p.y)
        if (id > 0 && distance > 0 && distance < gap) {
          x += (x - p.x) * (gap - distance) / distance
          y += (y - p.y) * (gap - distance) / distance
        }
      }
      const overlap = taken.some(p => Math.hypot(p.x - x, p.y - y) < gap - .1)
      const underHeader = y < 112 && (x < 365 || x > width - 345)
      element.hidden = outside || overlap || (id === -1 && (course || underHeader))
      if (element.hidden) continue
      if (id > 0) {
        element.classList.toggle('done', times[id] <= time)
        element.classList.toggle('current', id === current)
      }
      place(element, x, y)
      taken.push({ x, y, depth })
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
