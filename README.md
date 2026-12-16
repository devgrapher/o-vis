# o-vis

오리엔티어링 지도 한 장을 3D로 복원하고 여러 참가자의 GPX를 같은 지형에서 재생하는 ESM 패키지입니다. **지도 편집기, 지형 생성기, 재생기**를 각각 사용할 수 있습니다. 선수, 순위, 외부 표고 자료는 선택 사항입니다.

## 로컬에서 사용하기

Node.js 22.18 이상과 pnpm을 사용합니다. 3D 화면에는 WebGL 2를 지원하는 브라우저가 필요합니다.

```sh
pnpm install
pnpm dev
```

1. 첫 화면에서 JPG, PNG, WebP 또는 PDF 첫 페이지를 엽니다. 범례와 여백을 제외할 영역을 드래그하고 축척, DPI, 등고선 간격을 확인한 뒤 **3D 복원**을 누릅니다.
2. **지도 입히기**와 **원본**에서 기호와 등고선을 대조합니다. 필요하면 **직접 보정**으로 지도에 적힌 표고를 입력하고 식생, 길, 물, 건물 등을 수정합니다.
3. **GPS 기준점 설정**에서 서로 멀리 떨어진 지점 2~6곳을 찍고 WGS84 위도·경도를 입력합니다. **보정 적용**을 누르면 회전과 축척을 맞추고 자동으로 표고 자료(DEM)를 받아 지형을 만듭니다. 3곳부터 정렬 오차가 표시됩니다. 지도 영역을 다시 자르면 기존 기준점과 보정이 초기화됩니다.
4. **지도 열기**를 누르면 3D 지형을 살펴볼 수 있습니다. GPS 좌표가 있는 지도에서 **GPX 불러오기**로 경로를 선택합니다. 파일을 바꿔도 지도 분석을 반복하지 않습니다.
5. **지도 파일 저장**으로 재생용 `.ovis` 파일을 다운로드합니다. 다음에 **저장한 지도 열기**로 이 지형을 바로 사용합니다. GPX는 브라우저 메모리에서만 처리하며 새로고침하면 다시 선택해야 합니다.

**도솔산 예제 보기**(`/?demo`, 기존 `/replay.html`)에서 기존 경기의 기록, 지점과 순위를 확인할 수 있습니다. 지도 설정에서 같은 코스의 다른 스캔을 컨트롤에 맞추거나 높이를 변경한 뒤 재생을 이어갈 수 있습니다. **내 GPX로 보기**는 예제 선수의 기록을 해제합니다. 예제에 필요한 파일과 변환은 `demo/`, `public/data/`, `scripts/`에만 있습니다.

## 등고선 검증

지도 설정에서 높이 계산 방식을 선택하고 **등고선 검증**을 누릅니다. 원본 위에서 확대하거나 이동하면서 세 가지 보기를 전환할 수 있습니다. 검증에는 높이 강조 전의 미터 단위 고도를 사용합니다.

- **고도 편차**는 추적한 선마다 최고 고도에서 최저 고도를 뺀 값입니다. 0.5m 이하는 초록, 0.5m 초과 1m 이하는 노랑, 1m 초과는 빨강입니다. 선 양쪽에서 경사 방향을 판단하기 어려우면 편차에 관계없이 파랑으로 표시합니다.
- 색상 항목을 눌러 해당 선만 골라 보거나 **편차가 가장 큰 선**부터 차례로 살펴보세요. 선을 누르면 평균, 최고, 최저 고도와 이웃한 선의 평균 고도 차이가 표시됩니다. 양수면 이웃한 선이 더 높습니다. 끊어진 선은 여러 개로 세고 갈색 기호도 선으로 인식할 수 있습니다.
- **복원선 대조**는 선택한 지형의 삼각형을 지도 등고 간격마다 수평으로 잘라 파란 선으로 표시합니다. 전체 보기에서는 추적한 선들의 평균 고도와 길이로 기준을 추정합니다. 한 선을 선택하면 그 선의 평균 고도에 맞춰 다시 그리며, 선택한 원본 선은 주황색 점선으로 표시합니다.
- **원본**은 검증 표시를 숨깁니다. 검증은 편집기에서만 제공되며 저장한 지형과 리플레이에 영향을 주지 않습니다.

## 자동 표고 가져오기

브라우저가 지도의 네 모서리를 기준으로 [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)에서 필요한 [Terrarium 타일](https://github.com/tilezen/joerd/blob/master/docs/formats.md#terrarium)을 가져옵니다. AWS에 해당 지역의 타일 번호와 접속 IP가 노출됩니다. 원도, 기준점 좌표, GPX는 보내지 않습니다. 사이트에 콘텐츠 보안 정책이 있다면 `connect-src`에 `https://elevation-tiles-prod.s3.amazonaws.com`을 허용하세요. [지역별 표고 자료 출처](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)는 저장한 지도의 출처에도 연결합니다.

- **지도 정보 → 높이 기준**에서 **등고선 기준 · 표고 참고**를 확인하세요. 기준점을 바꾸면 표고를 다시 가져옵니다. 같은 기준점으로 식생이나 높이를 수정하면 받은 자료를 재사용합니다.
- 조회에 실패하면 기준점이 유지됩니다. **보정 적용**을 다시 누르거나 **표고 파일 선택**으로 북향 WGS84 GeoTIFF를 지정하세요. 직접 선택한 파일을 우선 사용합니다. **자동 표고 가져오기**를 끄면 외부 요청 없이 등고선으로 높이를 추정합니다.
- 편집기는 타일을 지도 범위로 잘라 WGS84 GeoTIFF로 변환해 `project.settings.dem`에 담습니다. `buildTerrain`과 재생기는 표고를 내려받지 않습니다. 기존 지형 격자나 좌표 변환이 연결된 프로젝트에는 자동 조회를 적용하지 않습니다.

## 패키지 빌드와 설치

```sh
pnpm test
pnpm test:package
pnpm build
pnpm pack --pack-destination dist
```

`dist/lib/`에 모듈과 TypeScript 선언이, `dist/demo/`에 데모 웹 앱이 생성됩니다. 패키지에는 데모와 지도 데이터가 포함되지 않습니다. 다른 프로젝트에서는 공개 저장소의 `main` 브랜치를 참조합니다.

```sh
pnpm add 'git+https://github.com/devgrapher/o-vis.git#main'
```

| 진입점 | 주요 기능 |
| --- | --- |
| `o-vis` | React 18.2 또는 19의 `ReplayViewer`, `MapEditor` |
| `o-vis/viewer` | `mountViewer`, `parseGpx`, `raceFromGpx`, `raceFromPoints` |
| `o-vis/editor` | `mountEditor`, `decode`, `initial`, `buildJob`, `reconstruct`, `forReplay` |
| `o-vis/builder` | 브라우저 워커와 Node에서 같은 픽셀 계산을 실행하는 `buildTerrain` |
| `o-vis/map` | `createMap`, `fitScan`, `projectGps`, `worldAt`, `pageAt`, `heightAt` |
| `o-vis/archive` | 브라우저의 `openMap`, `saveMap`과 Node에서도 사용하는 `packMap`, `unpackMap` |

## React에서 연결하기

아래 컴포넌트는 이미 생성한 지도와 선택적인 GPX를 받습니다. `gpx`를 생략하면 지형을 먼저 표시하고, 위치가 등록된 지도에 파일 선택 버튼을 제공합니다. `map`은 브라우저에서 `await openMap(blob)`으로 한 번 연 뒤 재사용하세요. `openMap`은 `o-vis/archive`에서 가져옵니다.

```tsx
import { ReplayViewer, type ReplayMap } from 'o-vis'

export function Replay({ map, file }: { map: ReplayMap, file?: File }) {
  return <ReplayViewer map={map} gpx={file} style={{ height: 640 }} />
}
```

지도 편집기는 빈 화면에서 시작할 수 있습니다. 기존 편집 상태가 있으면 `map`에 `Workspace`를 전달합니다. `onSave`는 지형과 원본이 있는 작업 상태를 전달합니다. 예를 들어 다음과 같이 재생용 파일을 만들 수 있습니다.

```tsx
import { MapEditor } from 'o-vis'

export function Edit({ store }: { store: (file: Blob) => Promise<void> }) {
  return (
    <MapEditor style={{ height: 720 }}
      onSave={async work => {
        const { forReplay, saveMap } = await import('o-vis/editor')
        await store(await saveMap(forReplay(work)))
      }}
    />
  )
}
```

- 두 컴포넌트는 마운트 후 브라우저 모듈을 불러옵니다. 기본 높이는 부모의 100%입니다. 부모 높이가 정해져 있지 않으면 `style`로 높이를 지정하세요. 인스턴스별 Shadow DOM을 사용합니다.
- `onError(error)`로 오류를 받을 수 있습니다. 재생기의 `onSettings`, 편집기의 `onClose`에 화면 이동을 연결합니다. URL, 브라우저 히스토리, 문서 제목은 호스트가 관리합니다.
- React 없이 사용할 때는 `mountViewer(host, options)`, `mountEditor(host, options)`에 전용 요소를 전달합니다. 화면을 제거할 때 반환된 객체의 `destroy()`를 호출하세요. 재생기는 `play()`, `pause()`, `seek(seconds)`, 동일한 좌표 원점의 지형을 바꾸는 `apply(map)`을 제공합니다.
- `MapEditor`의 `onBuild(project)`는 복원 전에 호출됩니다. `buildJob(project)`로 분석용 입력을 얻을 수 있습니다. 브라우저 미리보기는 워커에서 실행합니다. 서버 작업 예약, 원본과 편집 내역 보관, 공개 버전 관리와 접근 권한은 호스트에서 처리합니다.

## 재생 데이터

- `gpx`에는 로컬 `File` 또는 GPX XML 문자열을 전달합니다. 기록 시각으로 보간하고 트랙 구간 경계와 120초를 초과한 공백에서는 경로를 끊습니다. `maxGapSeconds`로 간격을 바꿀 수 있습니다. 시각이 전혀 없으면 경로만 표시합니다. 위경도 오류, 일부 시각 누락, 중복·역순 시각은 오류로 처리합니다. 파일 크기는 최대 32 MiB, 지점 수는 최대 10만 개입니다.
- `startTime`은 시간대가 포함된 ISO 8601 시각입니다. 생략하면 첫 기록부터 시작합니다. `splits`는 출발 0과 도착을 포함한 누적 초 배열입니다. `controls`는 해당 순서의 `[동쪽 m, 남쪽 m]` 배열입니다. 실제 컨트롤 좌표가 있으면 코스와 번호를 표시합니다.
- `standings`에는 출발부터 각 지점 순서로 `null` 또는 `{ overall, split, tied?, rivals? }`를 전달합니다. `rivals`는 다른 선수의 `[직전 누적 초 또는 null, 구간 초]` 배열입니다. `event`, `athlete`, `category`, `date`는 표시용 문자열입니다.
- 이미 지역 좌표로 변환한 경로라면 `data={{ track, times }}`를 사용합니다. `track`은 `[동쪽 m, 남쪽 m, 고도 m]`의 배열이며 `times`는 0부터 시작하는 경과 초입니다. 생략하면 1초 간격입니다. 좌표 원점은 지도와 같아야 합니다.
- 지도를 클릭해 포커스를 둔 뒤 스페이스 바로 재생·정지하고 좌우 방향키로 10초씩 이동합니다. 드래그로 회전하고 휠이나 두 손가락으로 확대합니다. 지도 번호와 재생 바에서도 시점을 이동할 수 있습니다.

## 서버에서 지형을 한 번 생성하기

이미지 디코딩과 저장은 호스트에서 처리합니다. `job.image`는 자른 원본을 한 변 최대 2048픽셀로 축소한 `{ width, height, data: Uint8ClampedArray }` RGBA 이미지입니다. `texture`는 같은 영역의 고해상도 PNG, JPEG 또는 WebP입니다. `job.aspect`에는 축소 전 영역의 가로/세로 비율을 넣습니다.

```ts
import { buildTerrain, type Job } from 'o-vis/builder'
import { createMap } from 'o-vis/map'
import { packMap } from 'o-vis/archive'

export async function publish(name: string, job: Job, texture: Blob) {
  const model = await buildTerrain(job)
  const map = createMap(model, {
    name, edits: job.edits, aspect: job.aspect, transform: job.transform,
  })
  return packMap(map, texture)
}
```

- `Job`에 `widthM`, `heightM`, `interval`(등고선 간격 m), `sensitivity`(0~1), `invert`, `edits`를 제공합니다. 인쇄 크기는 픽셀 수 × 0.0254 × 축척 분모 / DPI로 계산합니다.
- GPS 기준점은 `{ kind: 'tie', point: { u, v, lat, lon } }`입니다. `u, v`는 잘라낸 지도 왼쪽 위가 (0, 0), 오른쪽 아래가 (1, 1)입니다. 위경도 기준점이 있으면 회전과 크기를 추정합니다. 기존 지역 좌표를 쓰는 경우 `transform`과 이에 맞는 `origin: { lat, lon }`을 `createMap`에 직접 제공합니다. 원점이 없는 지도는 지역 좌표 경로 또는 지도 단독 보기에 사용할 수 있습니다.
- 동쪽 +X, 위 +Y, 남쪽 +Z이고 거리와 고도는 미터입니다. 변환 `[a,b,c,d,e,f]`는 `x = a*u + b*v + c`, `z = d*u + e*v + f`입니다. 주자와 경로는 지형과 같은 삼각형에서 높이를 구합니다. 시계 고도는 그래프에 따로 표시합니다.
- DEM은 GPS 기준점과 함께 `job.dem`에 북향 WGS84(EPSG:4326) 단일 밴드 GeoTIFF(미터)로 전달하거나, `job.grid`에 지역 좌표 원점 중심의 `ElevationGrid`로 전달합니다.
- 스캔에서 갈색 선의 중심을 추적하고, 끊긴 구간이 짧고 양쪽 방향이 맞으면 이어 봅니다. 추적한 선마다 목표 고도를 하나씩 정하고 지형 삼각형에서 그 높이에 맞도록 주변을 보간합니다. **추출한 등고선** 레이어에는 원본에서 검출한 부분만 표시합니다.
- 기본 모드 `guided`는 등고선을 기준으로 지형을 만듭니다. DEM은 각 선의 양쪽 중 어느 쪽이 높은지 판단하고 연결된 등고선 묶음의 절대고도를 정하는 데만 사용합니다. 한 사면에서 이웃한 선의 고도 차는 입력한 등고선 간격입니다. 능선이나 계곡을 사이에 둔 두 선은 같은 고도일 수 있습니다. 선 사이는 등고선 위치와 높이로 보간합니다.
- `scan`(스캔만 사용)에서는 선의 간격과 방향, 선이 감싸는 영역과 파란색 수계로 상대 높이를 추정합니다. DEM이 없거나 경사 방향이 불분명할 때 이 추정값을 사용합니다. 능선과 계곡을 반대로 추정하거나 보조등고선과 다른 갈색 기호를 일반 등고선으로 읽을 수 있습니다.
- 등고선을 찾지 못하면 지도를 평면으로 표시합니다. DEM이 있으면 지도 영역의 평균 표고를 기준으로 삼습니다. `dem`(비교용 표고 원본)에서 원래 표고를 따로 확인할 수 있습니다.
- 가까운 등고선들이 같은 지형 격자에 걸리거나 선이 갈라져 따로 인식되면 같은 등고선 위에도 높이 차이가 남을 수 있습니다. 직접 입력한 기준 고도는 자동 계산보다 우선합니다.
- `.ovis` v1에는 좌표 변환, 선택한 높이 격자, 지표면과 원도 이미지, 마스크, 식생과 구조물, 표시 설정을 담습니다. 기존 지도에 새 높이 계산 방식을 적용하려면 원도와 표고 자료로 다시 생성해 저장하세요. GPX, 순위, 원본 편집 이력과 지도 외곽 배경은 저장하지 않습니다. `GLB 저장`은 다른 3D 소프트웨어용이며, 원래 비율로 내보내려면 높이 강조를 1배로 설정하세요.
