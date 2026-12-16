// One million segments occupy 16 MiB before drawing the overlay.
const maxSegments = 1 << 20
const tooMany = () => new Error('표시할 등고선이 너무 많습니다. 등고선 간격을 넓혀 주세요.')

// Independent [u1, v1, u2, v2] segments, measured from the top left of the scan.
export function isolines(heights: Float32Array, cols: number, rows: number,
                         interval: number, datum: number): Float32Array {
  if (![cols, rows].every(n => Number.isInteger(n) && n >= 2) || heights.length !== cols * rows ||
      heights.length > 4_194_304 || !heights.every(Number.isFinite)) {
    throw new Error('등고선을 그릴 지형의 격자 크기와 고도값을 확인하세요.')
  }
  if (!Number.isFinite(interval) || interval <= 0 || !Number.isFinite(datum)) {
    throw new Error('등고선 간격과 기준 고도를 확인하세요.')
  }

  // Work in contour intervals. Decimal levels can round to the same Float32
  // as a vertex, which must then be treated as an exact hit on both sides.
  const levels = new Float64Array(heights.length)
  for (let i = 0; i < heights.length; i++) {
    const level = (heights[i] - datum) / interval
    const n = Math.round(level)
    if (!Number.isSafeInteger(n)) throw tooMany()
    levels[i] = Math.fround(datum + n * interval) === heights[i] ? n : level
  }

  let lines = new Float32Array(4096), used = 0
  const edges = new Uint8Array(heights.length)
  function point(a: number, b: number, t: number) {
    const x = a % cols, y = Math.floor(a / cols)
    lines[used++] = (x + t * (b % cols - x)) / (cols - 1)
    lines[used++] = (y + t * (Math.floor(b / cols) - y)) / (rows - 1)
  }

  function triangle(a: number, b: number, c: number) {
    if (levels[a] > levels[b]) [a, b] = [b, a]
    if (levels[b] > levels[c]) [b, c] = [c, b]
    if (levels[a] > levels[b]) [a, b] = [b, a]
    const low = levels[a], mid = levels[b], high = levels[c]
    if (low === high) return
    if (high - low > maxSegments) throw tooMany()
    for (let n = Math.ceil(low); n <= high; n++) {
      if (n === low || n === high) {
        // An isolated extremum is just a point. A level edge belongs to
        // the first non-flat triangle touching it, even along a plateau.
        if (n !== mid) continue
        const end = n === low ? a : c
        const i = Math.min(b, end), j = Math.max(b, end)
        const bit = j - i === cols ? 1 : i % cols < j % cols ? 2 : 4
        if (edges[i] & bit) continue
        edges[i] |= bit
      }
      if (used === lines.length) {
        if (used >= maxSegments * 4) throw tooMany()
        const larger = new Float32Array(used * 2)
        larger.set(lines)
        lines = larger
      }
      point(a, c, (n - low) / (high - low))
      if (n === mid) point(b, b, 0)
      else if (n < mid) point(a, b, (n - low) / (mid - low))
      else point(b, c, (n - mid) / (high - mid))
      if (lines[used - 4] === lines[used - 2] && lines[used - 3] === lines[used - 1]) used -= 4
    }
  }

  // Same top-right to bottom-left diagonal as triangleAt and PlaneGeometry.
  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < cols - 1; x++) {
      const i = y * cols + x
      triangle(i, i + 1, i + cols)
      triangle(i + cols + 1, i + 1, i + cols)
    }
  }
  return lines.slice(0, used)
}
