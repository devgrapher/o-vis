// Raster indices increase toward the right and bottom of the paper. Keep the
// class map editable, independent of the display palette or 3D geometry.
export const Cover = {
  Outside: 0, Forest: 1, Light: 2, Dense: 3, Thicket: 4, Open: 5, Rough: 6,
  Water: 7, Path: 8, Restricted: 9, Building: 10, Rock: 11, Understory: 12,
} as const
const C = Cover
const unknown = 13
const paving = 14

function ink(r: number, g: number, b: number) {
  // Ignore overprinted purple/red course marks and orange-brown earth symbols.
  if (r - g > 14 && b > g - 6) return unknown
  // Cyan lake fills can have equal blue and green. Allow a small green
  // shift from JPEG compression in proportion to the strength of the ink.
  if (b - r > 24 && g - b <= .2 * (b - r)) return C.Water
  const high = Math.max(r, g, b)
  const chroma = high - Math.min(r, g, b)
  if ((high < 100 && chroma < 42) || (high < 154 && chroma < 21)) return C.Path
  if (g < 193 && g > .9 * r && g < 1.32 * r && r - b > 48 && g - b > 50) return C.Restricted
  if (g - r >= 17 && g - b >= 8) return r > g * .75 ? C.Light : r > g * .56 ? C.Dense : C.Thicket
  if (r >= 213 && g >= 150 && g - b > 24 && r - g < .8 * (g - b)) {
    return g - b >= 73 ? C.Open : C.Rough
  }
  if (r >= 188 && g >= 142 && b >= 110 && g - b > 16 && r - g > 20) return paving
  if (high > 162 && chroma < 23) return C.Forest
  return unknown
}

function removeMargins(raw: Uint8Array, w: number, h: number) {
  let left = w, top = h, right = 0, bottom = 0
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === C.Forest) continue
    if (raw[i] === C.Outside) return // An existing alpha mask takes precedence.
    const x = i % w, y = Math.floor(i / w)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  if (right - left < w / 2 || bottom - top < h / 2) return
  const pad = Math.max(2, Math.round(Math.min(w, h) * .01))
  const horizontal = Math.min(left, w - right - 1) > 3 * pad
  const vertical = Math.min(top, h - bottom - 1) > 3 * pad
  left = horizontal ? left - pad : 0
  right = horizontal ? right + pad : w - 1
  top = vertical ? top - pad : 0
  bottom = vertical ? bottom + pad : h - 1
  for (let y = 0; y < h; y++) {
    if (y < top || y > bottom) raw.fill(C.Outside, y * w, (y + 1) * w)
    else {
      raw.fill(C.Outside, y * w, y * w + left)
      raw.fill(C.Outside, y * w + right + 1, (y + 1) * w)
    }
  }
}

// Repeated thin, page-spanning vertical strokes are usually north lines.
function removeGrid(raw: Uint8Array, w: number, h: number, value: number) {
  if (w < 16 || h < 24) return
  const count = new Uint32Array(w)
  const narrow = (i: number) => raw[i] === value && raw[i - 2] !== value && raw[i + 2] !== value
  for (let i = 0; i < raw.length; i++) if (narrow(i)) count[i % w]++
  const lines: number[] = []
  for (let x = 1; x < w - 1; x++) {
    if (count[x] < .13 * h || count[x - 1] + count[x] + count[x + 1] < .32 * h) continue
    lines.push(x)
    x += 5
  }
  if (lines.length < 2) return
  for (const line of lines) {
    for (let x = Math.max(0, line - 3); x <= Math.min(line + 3, w - 1); x++) {
      if (count[x] < .06 * h) continue
      for (let i = x; i < raw.length; i += w) if (narrow(i)) raw[i] = unknown
    }
  }
}

function isHatched(raw: Uint8Array, w: number, i: number) {
  // A run of narrow vertical green stripes has white gaps on both scanlines.
  let runs = 0, green = false
  for (let j = i - 8; j <= i + 8; j++) {
    const a = raw[j], b = raw[j + 3 * w]
    const stroke = a >= C.Light && a <= C.Thicket && b >= C.Light && b <= C.Thicket
    if (stroke && !green) runs++
    if (stroke || (a === C.Forest && b === C.Forest)) green = stroke
  }
  return runs >= 3
}

type Component = (indices: Int32Array, count: number, left: number, top: number, w: number, h: number) => void

function components(data: Uint8Array, w: number, value: number, visit: Component) {
  const seen = new Uint8Array(data.length)
  const queue = new Int32Array(data.length)
  for (let i = 0; i < data.length; i++) {
    if (seen[i] || data[i] !== value) continue
    let left = w, top = data.length, right = 0, bottom = 0, count = 0
    function add(j: number) {
      if (!seen[j] && data[j] === value) {
        seen[j] = 1
        queue[count++] = j
      }
    }
    add(i)
    for (let k = 0; k < count; k++) {
      const j = queue[k], x = j % w, y = Math.floor(j / w)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      if (x) add(j - 1)
      if (x + 1 < w) add(j + 1)
      add(j - w)
      add(j + w)
    }
    visit(queue, count, left, top, right - left + 1, bottom - top + 1)
  }
}

// Bridge short gaps in a dashed trail or stream only when there is a stroke
// in the same direction on both sides. Don't bridge water with a trail.
function joinStrokes(cover: Uint8Array, w: number, h: number) {
  const offsets = [1, w - 1, w, w + 1]
  const source = cover.slice()
  for (let i = w * 2; i < (h - 8) * w; i++) {
    const value = source[i]
    if (value !== C.Path && value !== C.Water) continue
    const x = i % w
    if (x < 8 || x + 8 >= w) continue
    for (const dir of offsets) {
      if (source[i - dir] !== value || source[i - 2 * dir] !== value || source[i + dir] === value) continue
      for (let j = 1; j <= 6; j++) {
        const p = i + j * dir
        if (source[p] === value && source[p + dir] === value && source[p + 2 * dir] === value) {
          for (let k = 1; k < j; k++) cover[i + k * dir] = value
        }
        if (cover[p] < C.Forest || cover[p] > C.Rough) break
      }
    }
  }
}

export function classifyCover(pixels: Uint8ClampedArray, width: number, height: number) {
  const raw = new Uint8Array(width * height)
  for (let i = 0; i < raw.length; i++) {
    const j = 4 * i
    raw[i] = pixels[j + 3] < 128 ? C.Outside : ink(pixels[j], pixels[j + 1], pixels[j + 2])
  }
  removeMargins(raw, width, height)
  removeGrid(raw, width, height, C.Water)
  removeGrid(raw, width, height, C.Path)

  const cover = new Uint8Array(raw.length)
  const solid = new Uint8Array(raw.length)
  const votes = new Uint8Array(paving + 1)
  for (let i = 0; i < raw.length; i++) {
    const value = raw[i]
    if (value === C.Outside || value === C.Water) {
      cover[i] = value
      continue
    }
    const x = i % width, y = Math.floor(i / width)
    // Fill gaps in the base colour underneath contour lines and course ink.
    // Line symbols retain their own pixel footprint.
    votes.fill(0)
    const x0 = Math.max(0, x - 2), x1 = Math.min(width - 1, x + 2)
    for (let row = Math.max(0, y - 2); row <= Math.min(height - 1, y + 2); row++) {
      for (let j = row * width + x0; j <= row * width + x1; j++) votes[raw[j]]++
    }
    if (value === C.Path && votes[C.Path] >= 3) {
      cover[i] = C.Path
      if (votes[C.Path] === 25) solid[i] = 1
      continue
    }
    if (votes[paving] >= 16) {
      cover[i] = C.Path
      continue
    }
    if (x >= 8 && x < width - 8 && y < height - 3 && votes[C.Forest] >= 6 &&
      votes[C.Dense] + votes[C.Thicket] + votes[C.Light] >= 5 && isHatched(raw, width, i)) {
      cover[i] = C.Understory
      continue
    }
    let best: number = C.Forest
    for (let c = C.Light; c <= C.Rough; c++) if (votes[c] > votes[best]) best = c
    if (votes[C.Restricted] >= 8 && votes[C.Restricted] > votes[best]) best = C.Restricted
    // Repair speckled lake fills without spreading narrow streams into the bank.
    if (votes[C.Water] > 12 || (value === unknown && votes[C.Water] > votes[best])) best = C.Water
    if (value === unknown && !votes[best]) {
      for (let r = 3; r <= 12 && !votes[best]; r++) {
        for (let d = -1; d <= 1; d++) {
          if (x + d * r < 0 || x + d * r >= width) continue
          if (y + r < height) votes[raw[i + (d + width) * r]]++
          if (y >= r) votes[raw[i + (d - width) * r]]++
          if (d) votes[raw[i + d * r]]++
        }
        for (let c = C.Light; c <= C.Water; c++) if (votes[c] > votes[best]) best = c
        if (votes[C.Restricted] > votes[best]) best = C.Restricted
      }
    }
    cover[i] = best
  }

  // Separate solid footprints and compact black point symbols from trails.
  components(cover, width, C.Path, (indices, n, _x, _y, w, h) => {
    if (n < 6 || n < w * h * .65 || Math.max(w, h) > 1.65 * Math.min(w, h)) return
    const kind = n >= 20 ? C.Building : C.Rock
    for (let i = 0; i < n; i++) cover[indices[i]] = kind
  })
  // A building touching a road is part of the same black component. Recover
  // its broad interior separately, then restore the two-pixel edge.
  components(solid, width, 1, (indices, n, _x, _y, w, h) => {
    if (n < 4 || Math.max(w, h) > 5 * Math.min(w, h)) return
    for (let i = 0; i < n; i++) {
      for (let y = -2; y <= 2; y++) {
        const p = indices[i] + y * width
        cover.fill(C.Building, p - 2, p + 3)
      }
    }
  })
  joinStrokes(cover, width, height)
  return cover
}

const palette = [
  0x000000, 0xb5c98c, 0x96b877, 0x71a366, 0x508a55, 0xead68d, 0xcaca81,
  0x4aa8ca, 0xe5cfa5, 0xa5aa79, 0xb6aa98, 0x888980, 0x97ae5b,
]
const density = [0, .24, .48, .8, 1, 0, .12, 0, 0, 0, 0, 0, .6]
const foliage = [
  [0x256047, 0x347451, 0x49824b, 0x3e7353],
  [0x598d53, 0x6e994f, 0x4b8445, 0x86a351],
  [0x6f9444, 0x86a548, 0x4d7936, 0x41814e],
]

// Tree locations and size must repeat for a given map and sampling density.
function random(seed: number) {
  seed = Math.imul(seed ^ seed >>> 16, 0x7feb352d)
  seed = Math.imul(seed ^ seed >>> 15, 0x846ca68b)
  return ((seed ^ seed >>> 16) >>> 0) / 4294967296
}

function grain(x: number, y: number) {
  const u = Math.floor(x), v = Math.floor(y)
  const p = u + v * 65537
  const a = random(p) * (1 - x + u) + random(p + 1) * (x - u)
  const b = random(p + 65537) * (1 - x + u) + random(p + 65538) * (x - u)
  return a * (1 - y + v) + b * (y - v) - .5
}

function nearPath(classes: Uint8Array, i: number, x: number, width: number) {
  return (x > 0 && classes[i - 1] === C.Path) || (x + 1 < width && classes[i + 1] === C.Path) ||
    classes[i - width] === C.Path || classes[i + width] === C.Path
}

function paintGround(classes: Uint8Array, w: number) {
  const ground = new Uint8ClampedArray(4 * classes.length)
  for (let i = 0; i < classes.length; i++) {
    const value = classes[i]
    if (value === C.Outside) continue
    const x = i % w, y = Math.floor(i / w), color = palette[value]
    let light = random(i) - .5
    if (density[value] || value === C.Open) {
      light = light * 18 + 29 * grain(x / 5, y / 5) + 34 * grain(x / 37, y / 37)
      if (nearPath(classes, i, x, w)) light -= 27
    } else light *= 9
    const p = i * 4
    ground[p] = (color >> 16) + light
    ground[p + 1] = ((color >> 8) & 255) + light
    ground[p + 2] = (color & 255) + light * .7
    ground[p + 3] = 255
  }
  return ground
}

export function generateCover(classes: Uint8Array, width: number, height: number, widthM: number, heightM: number) {
  const ground = paintGround(classes, width)
  const objects: number[] = []
  const stepX = widthM / width, stepY = heightM / height
  const limit = 45000
  // Keep the full crown or bush off water, using its radius in metres and
  // the nearest point of each raster cell rather than just the trunk pixel.
  function overlapsWater(u: number, v: number, radius: number) {
    const cx = u * width, cy = v * height
    const left = Math.max(0, Math.floor(cx - radius / stepX)), right = Math.min(width, cx + radius / stepX)
    const top = Math.max(0, Math.floor(cy - radius / stepY)), bottom = Math.min(height, cy + radius / stepY)
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        if (classes[y * width + x] !== C.Water) continue
        const dx = Math.max(0, x - cx, cx - x - 1) * stepX
        const dy = Math.max(0, y - cy, cy - y - 1) * stepY
        if (dx * dx + dy * dy < radius * radius) return true
      }
    }
    return false
  }
  function place(u: number, v: number, size: number, radius: number, kind: number, tint: number) {
    if (objects.length >= limit * 6) return
    objects.push(u, v, size, radius, kind, tint)
    // Soft contact shadows baked in paper coordinates, including at distant zoom.
    const rx = Math.min(18, 1.4 * radius / stepX)
    const ry = Math.min(18, 1.4 * radius / stepY)
    const cx = u * width - .5 - .4 * rx, cy = v * height - .5 + .45 * ry
    for (let y = Math.max(0, Math.ceil(cy - ry)); y <= Math.min(height - 1, cy + ry); y++) {
      for (let x = Math.max(0, Math.ceil(cx - rx)); x <= Math.min(width - 1, cx + rx); x++) {
        const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2
        if (d >= 1 || (kind < 3 && classes[x + width * y] === C.Water)) continue
        const p = 4 * (x + width * y)
        ground[p] *= .68 + d * .32
        ground[p + 1] *= .78 + d * .22
        ground[p + 2] *= .84 + d * .16
      }
    }
  }
  for (const value of [C.Building, C.Rock]) {
    components(classes, width, value, (indices, n, x, y, w, h) => {
      const building = value === C.Building
      if (n < (building ? 4 : 3) || n < w * h * .25) return
      const middle = (y + Math.floor(h / 2)) * width + x + Math.floor(w / 2)
      const center = classes[middle] === value ? middle : indices[Math.floor(n / 2)]
      const u = (center % width + .5) / width, v = (Math.floor(center / width) + .5) / height
      const radius = Math.min(building ? 20 : 2.5, .5 * Math.min(w * stepX, h * stepY))
      if (building) place(u, v, 4 + random(center) * 6, radius, 3, 0xdad4c9)
      else place(u, v, 1 + random(center) * 2, radius, 4, 0x86847b)
    })
  }

  // Reserve space uniformly across large maps rather than truncating the far edge.
  let weight = 0
  for (const value of classes) weight += density[value]
  if (weight > 0) {
    const target = Math.max(1, (limit - objects.length / 6) * .97)
    const spacing = Math.max(4.4, Math.sqrt(widthM * heightM * weight / classes.length / target),
      Math.max(widthM, heightM) / 600)
    const nx = Math.max(1, Math.floor(widthM / spacing)), ny = Math.max(1, Math.floor(heightM / spacing))
    for (let row = 0; row < ny; row++) {
      for (let col = 0; col < nx; col++) {
        const seed = (row * 65537 + col) * 8 + 1
        const u = (col + .07 + .86 * random(seed)) / nx
        const v = (row + .07 + .86 * random(seed + 1)) / ny
        const x = Math.floor(u * width), y = Math.floor(v * height)
        const i = y * width + x, value = classes[i]
        if (random(seed + 2) >= density[value]) continue
        if (nearPath(classes, i, x, width)) continue
        const bush = value === C.Rough || value === C.Understory ||
          (value === C.Thicket && random(seed + 3) < .55) || (value === C.Dense && random(seed + 3) < .2)
        const kind = bush ? 2 : random(seed + 4) < .4 + grain(col / 12, row / 12) ? 0 : 1
        const size = bush ? 1 + random(seed + 5) * 2.3 : 7 + random(seed + 5) * 9
        const radius = bush ? 1.1 + size * .45 : size * (kind === 0 ? .29 : .35)
        if (overlapsWater(u, v, radius)) continue
        place(u, v, size, radius, kind, foliage[kind][Math.floor(random(seed + 6) * 4)])
      }
    }
  }
  return { ground, objects: new Float32Array(objects) }
}
