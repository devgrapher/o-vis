export interface Scan {
  name: string
  canvas: HTMLCanvasElement
  dpi: number
  crop: { x: number, y: number, width: number, height: number }
  sample: boolean
}

function rasterScale(width: number, height: number, limit: number) {
  return Math.min(limit / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)))
}

export function canvasFor(width: number, height: number, limit: number) {
  const scale = Math.min(1, rasterScale(width, height, limit))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  return canvas
}

export function cropped(scan: Scan, limit: number) {
  const { x, y, width, height } = scan.crop
  const canvas = canvasFor(width, height, limit)
  canvas.getContext('2d')!.drawImage(scan.canvas, x, y, width, height, 0, 0, canvas.width, canvas.height)
  return canvas
}

// Prefer actual raster scan density (PNG pHYs or JPEG JFIF) when present.
function density(header: DataView) {
  let dpi = 0
  if (header.byteLength > 18 && header.getUint32(6) === 0x4a464946) {
    const unit = header.getUint8(13)
    dpi = header.getUint16(14) * (unit === 1 ? 1 : unit === 2 ? 2.54 : 0)
  } else if (header.byteLength > 8 && header.getUint32(0) === 0x89504e47) {
    for (let i = 8; i + 17 <= header.byteLength; i += header.getUint32(i) + 12) {
      if (header.getUint32(i + 4) === 0x70485973 && header.getUint8(i + 16)) {
        dpi = header.getUint32(i + 8) * .0254
        break
      }
    }
  }
  return dpi >= 50 && dpi <= 4800 ? Math.round(dpi) : 300
}

async function pdf(file: File) {
  const [lib, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
  lib.GlobalWorkerOptions.workerSrc = worker.default
  const task = lib.getDocument({ data: await file.arrayBuffer() })
  try {
    const page = await (await task.promise).getPage(1)
    const base = page.getViewport({ scale: 1 })
    const dpi = Math.min(600, Math.floor(72 * rasterScale(base.width, base.height, 6000)))
    if (dpi < 1) throw new Error('PDF 용지 크기를 확인하세요.')
    const viewport = page.getViewport({ scale: dpi / 72 })
    const canvas = canvasFor(viewport.width, viewport.height, 6000)
    await page.render({ canvas, viewport }).promise
    return { canvas, dpi }
  } finally {
    await task.destroy()
  }
}

async function raster(file: File) {
  const header = new DataView(await file.slice(0, 65536).arrayBuffer())
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = canvasFor(bitmap.width, bitmap.height, 6000)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return { canvas, dpi: density(header), factor: bitmap.width / canvas.width }
  } finally {
    bitmap.close()
  }
}

export async function decode(file: File, sample = false) {
  if (file.size > 100 * 1024 * 1024) throw new Error('100 MB 이내의 파일을 선택하세요.')
  if (!/\.(png|jpe?g|webp|pdf)$/i.test(file.name)) throw new Error('JPG, PNG, WebP 또는 PDF 파일을 선택하세요.')
  const result = await (/\.pdf$/i.test(file.name) ? pdf(file) : raster(file)).catch(() => {
    throw new Error('파일을 읽을 수 없습니다. 손상되거나 암호화된 파일인지 확인하세요.')
  })
  const { canvas, dpi } = result
  if (Math.min(canvas.width, canvas.height) < 64) throw new Error('가로와 세로가 각각 64픽셀 이상인 지도를 선택하세요.')
  const scan: Scan = {
    canvas, dpi, name: sample ? '도솔산' : file.name.replace(/\.[^.]+$/, ''),
    crop: { x: 0, y: 0, width: canvas.width, height: canvas.height }, sample,
  }
  return { scan, factor: 'factor' in result ? Number(result.factor) : 1 }
}
