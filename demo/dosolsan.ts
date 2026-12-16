import { decode, initial, defaults, reconstruct, type Workspace } from '../src/editor'
import { sampleGrid, sampleTransform } from './geometry'
import type { ViewerOptions, RaceData } from '../src/viewer'

async function read(path: string) {
  const response = await fetch('./data/' + path)
  if (!response.ok) throw new Error('예제 자료를 열 수 없습니다. ' + path)
  return response
}

async function image(path: string) {
  const file = new File([await (await read(path)).blob()], path)
  return decode(file)
}

export async function loadDemo(progress: (message: string) => void) {
  const [data, height, raw, results, page, surroundings] = await Promise.all([
    read('race.json').then(r => r.json() as Promise<RaceData & { mapToWorld: number[] }>),
    read('height.bin').then(r => r.arrayBuffer()),
    read('trees.bin').then(r => r.arrayBuffer()),
    read('standings.json').then(r => r.json()).catch(() => undefined),
    image('course.webp'), image('terrain.webp'),
  ])
  const scan = { ...page.scan, name: '대전 도솔산', dpi: 518 }
  const project = {
    ...initial(scan, page.factor, 7500),
    transform: sampleTransform(data.mapToWorld),
    origin: { lat: 36.3173, lon: 127.3635 },
    grid: sampleGrid(new Uint16Array(height)),
    attribution: '© 대한오리엔티어링연맹 · © OpenStreetMap contributors · Copernicus DEM',
  }
  const work: Workspace = { ...await reconstruct(project, progress), matches: [], options: defaults }
  const extras = {
    background: surroundings.scan.canvas, originHeightM: 60,
    trees: Float32Array.from(new Int16Array(raw), (value, i) => i % 4 === 3 ? value : value / 10),
  }
  const replay: Omit<ViewerOptions, 'map'> = {
    data, standings: results?.controls, event: '2026 산림청장배', category: 'M21E',
    athlete: '김지훈', date: '2026.10.24',
    places: [
      { name: '도솔산 207 m', kind: 'peak', x: -488, z: -281 },
      { name: '갑천', kind: 'river', x: -778, z: 445 },
    ],
    note: '대회 지도 제작 이상복 외, 코스 설정 변길섭. 공식 구간 기록에 Garmin 활동 시각을 맞췄습니다. ' +
      'Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA. All rights reserved. The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30.',
  }
  return { work, extras, replay, previewLeg: 11 }
}
