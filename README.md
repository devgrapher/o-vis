# o-vis

o-vis turns a scanned orienteering map into a 3D terrain model and replays a GPS track on it. **Build the terrain once, then reuse it for each runner.** Each viewer can display the map alone or with one track at a time.

The editor, terrain builder, archive utilities, and viewer are independent ES modules. You can run the full workflow in a browser, embed individual components in an application, or generate maps in a Node.js worker. The default reconstruction follows the printed contours. An optional digital elevation model (DEM) supplies absolute elevation and uphill direction.

[Run the demo](#run-the-demo) · [Install](#install) · [Browser integration](#browser-integration) · [Server-side generation](#server-side-generation) · [Coordinates and elevation](#coordinates-and-elevation) · [Replay data](#replay-data) · [Terrain reconstruction](#terrain-reconstruction) · [Contour inspection](#contour-inspection) · [Map archives](#map-archives) · [Development](#development)

## Run the demo

Use Node.js 22.18 or later and pnpm for development. The editor and viewer require a browser with WebGL 2.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local URL printed by Vite. The demo controls are in Korean.

- Open `/?demo` for the Dosolsan sample race. Switch between the terrain and the printed map, jump to a control, or choose **Use my GPX** to clear the sample recording and keep the map. `/replay.html` redirects to this example.
- Open `/` to start with a scan or open a saved `.ovis` map. The demo keeps your work and GPX in memory until you reload the page. Download the map to keep the reconstructed terrain.
- Open `/?discipline=sprint` or `/?discipline=forest` to try the [event defaults](#event-defaults) with your own map.

### Create a map from a scan

1. Choose a JPEG, PNG, WebP, or PDF file up to 100 MiB. The editor reads the first page of a PDF. Optionally drag a rectangle around the map to exclude the legend and margins. Confirm the printed scale, scan DPI, and contour interval, then select **Reconstruct in 3D**. Without a discipline, the defaults are 1:10,000 and a 5 m interval. Contour sensitivity is automatic for all maps. Map information shows the selected percentage. To adjust it, open settings and turn off **Auto**.
2. To register the map for GPS replay, select the scan and a GPX from the same course together, add the GPX in map setup, or open **지도 위치 맞추기** after reconstruction. Check the blue route on the scan and select **보정 적용**. With three or more ties the editor shows the root mean square error at the ties in metres. Expand **표고** to disable [automatic elevation](#elevation-sources) or supply a GeoTIFF.
3. Compare the terrain, the original map draped over the terrain, and the flat scan. Click to inspect elevation. Use [contour inspection](#contour-inspection) to find suspect lines. Use **지형 보정** to set known elevations or invert relief. **Changing the crop clears the registration, elevation data, and edits.**
4. Open the map in the viewer. Load a GPX to replay a run, or explore the terrain directly. Select **Save map file** to download a `.ovis` archive. Reopening it goes straight to the viewer. Keep the source scan and calibration inputs for future edits.

For a sprint map, choose **평면 지형으로 시작** when importing the scan or set **높이 강조** to **0×** in the editor. The ground becomes flat while buildings and vegetation keep their height. Increase the slider to restore the relief.

Drag to rotate and use the wheel or a pinch gesture to zoom. During timed replay, click the map to focus it, press Space to play or pause, and use the arrow keys to move 10 seconds. The camera can follow the runner, frame the entire course, or switch views automatically.

### Align a scan with a GPX

The editor [groups purple control circles by size](src/scan/course-circles.ts). Within each group, clear circles establish a radius for finding broken rings. Ink on opposite sides supports a partial ring, while dense ink through the centre can indicate a printed number. The detector refines each centre using pixels along its rim. For snapping without a GPX, `courseCircles` returns the strongest visual group.

The editor [checks each group of 6–40 circles against the GPX](src/scan/gpx-fit.ts). This keeps repeated digits and hatching from crowding out real controls of a different size. Each match needs a distinct recorded sample, and tightly clustered candidates count only once. On compact courses a few metres of GPS noise can lower the match score. A lower-scoring alignment requires at least 12 matches covering at least 90% of that group. The editor proposes six widely spaced reference points and rejects competing alignments within a group or between groups.

The start line is the short bar at the beginning of the line leading to the triangle. There is no punch at the triangle, and a runner may pass beside it. The fit requires neither a sample at the triangle nor a recording that starts exactly on the start line.

Use a recording of the full course. An unmarked scan, fewer than six detected circles, a partial track, or a symmetric layout may leave the alignment uncertain. In that case, pick a point on the small track plot or scrub through the recording, then click the corresponding spot on the scan. Repeat at another distant landmark. You can also enter 2–6 WGS84 positions directly. Existing reference points are preserved when loading a GPX for comparison.

Check several parts of the route before applying. Use **경로 숨기기** to inspect the original underneath the overlay. A small error at the selected points does not guarantee accuracy elsewhere. Click a marker or choose **기준점 수정** and select its label. Click the correct location on the scan or use the arrow keys to nudge it. The GPS coordinates stay fixed. **수정 취소** restores all positions from the start of that edit. Use **수정 완료** to review the new alignment, then **보정 적용** to rebuild the terrain.

With a GPX loaded, expand **고급 설정** for the file, official times and reference point history. The editor processes the GPX locally and retains only the reference points in the project. Load a track separately for replay.

#### Verify with official punch times

In **고급 설정 → 공식 펀칭 기록 직접 입력**, paste the same runner's cumulative times in course order, ending with the finish. Use seconds, `m:ss` or `h:mm:ss`. For example, `40 2:10 - 3:30 4:00 5:20 6:10` skips visit 3. A leading zero is optional. Choose **GPX만으로 맞추기** to retry with just the track.

The editor compares the official elapsed times with actual timestamped GPX samples. It estimates a single start offset when recording and race durations differ by at most 60 seconds. Otherwise enter the offset in seconds, positive if recording started early. The start and finish are excluded as anchors. A failed verification leaves automatic alignment off. With a known offset you can select a visit on the track and click its position on the map.

Hosts can pass a stable `timing` object of type `PunchTiming` to `MapEditor` or `mountEditor`. The example above corresponds to `{ splits: [0, 40, 130, 210, 240, 320, 370], visits: [0, 1, 2, 4, 5, 6, 7] }`. Both arrays include the start and finish. Omit `visits` for consecutive visits. Set `startOffsetSeconds` to override the estimate.

- On a new scan, the editor compares groups of 5–40 circles with 5–40 recorded intermediate punches. It infers visit numbers from time and position. The detector's output order has no significance. A tighter full-track fit is kept only when every anchor agrees with its timed visit.
- If the host also supplies `timing.coursePoints`, pass the confirmed `{ u, v }` positions in the current crop, including the triangle, all controls (even skipped visits) and the finish. The editor pairs positions by visit number and needs at least four distinct locations. This works without detected circles.

The editor does not save the official times or the GPX in the map.

## Install

Install the package from Git in the consuming project.

```sh
pnpm add 'git+https://github.com/devgrapher/o-vis.git#main'
```

The `prepack` script builds `dist/lib/` from source. Keep build dependencies available during installation. Commit the consuming project's lockfile to pin the resolved revision. To pick up a newer revision of `main`, run `pnpm update o-vis --no-save` in that project and review the lockfile change. For a local package build, see [Development](#development).

| Import | Use it for | Runtime |
| --- | --- | --- |
| [`o-vis`](src/index.ts) | `MapEditor`, `ReplayViewer`, and their prop types | React `^18.2.0` or `^19.0.0` |
| [`o-vis/editor`](src/editor.ts) | `mountEditor`, `decode`, `initial`, `buildJob`, `reconstruct`, `forReplay` | Browser |
| [`o-vis/viewer`](src/viewer.ts) | `mountViewer`, `parseGpx`, `raceFromGpx`, `raceFromPoints` | Browser |
| [`o-vis/builder`](src/builder.ts) | `buildTerrain`, `Cover`, and the `Job` and `Model` types | Browser or Node.js |
| [`o-vis/map`](src/map.ts) | `createMap`, `selectedHeights`, coordinate transforms, and `heightAt` | Browser or Node.js |
| [`o-vis/archive`](src/archive.ts) | `packMap` and `unpackMap` in either runtime, `saveMap` and `openMap` with a canvas | Browser or Node.js |

Only the root React entry point requires React. The package includes ES modules and TypeScript declarations. The demo application and sample race data stay in this repository.

## Browser integration

### Choose where to start

| What you have | What to do |
| --- | --- |
| A scan to calibrate interactively | Render `MapEditor` or call `mountEditor`. The `onSave` callback receives a `Workspace`. |
| An edited `Workspace` | Call `forReplay(work)` for an immediate preview, or `await saveMap(forReplay(work))` for a portable `Blob`. |
| A saved `.ovis` file or HTTP response | Pass the `File` or response `Blob` to `await openMap(blob)` once. Reuse the resulting `ReplayMap`. |
| A `ReplayMap` and a runner's track | Pass `map` and either `gpx` or `data` to `ReplayViewer` or `mountViewer`. Changing tracks reuses the terrain. |

### Event defaults

Pass the same `discipline` to `MapEditor` and `ReplayViewer`, or to `mountEditor` and `mountViewer`. The editor fills in the scale and contour interval for each new scan. Users can edit both values and switch layers during playback. Opening an existing workspace or archive preserves its terrain.

| `discipline` | Scale | Contour interval | Initial replay layer |
| --- | --- | --- | --- |
| `'sprint'` | 1:4,000 | 2.5 m | Printed map |
| `'forest'` | 1:7,500 | 5 m | 3D terrain |
| Omitted | 1:10,000 | 5 m | 3D terrain |

For a custom import form, `initial(scan, factor, 'sprint')` and `initial(scan, factor, 'forest')` apply the same presets. A numeric scale denominator keeps the 5 m interval.

### React

These components can live on separate screens. The host supplies `store` to download or persist the archive. To resume editing in the same session, keep the `Workspace` and pass it back through the editor's `map` prop. The viewer's `map` prop takes a `ReplayMap`.

```tsx
import { MapEditor, ReplayViewer, type ReplayMap } from 'o-vis'

export function Edit({ store }: { store: (archive: Blob) => Promise<void> }) {
  return (
    <MapEditor
      style={{ height: 720 }}
      saveLabel="Save map"
      onSave={async work => {
        const { forReplay, saveMap } = await import('o-vis/editor')
        await store(await saveMap(forReplay(work)))
      }}
    />
  )
}

export function Replay({ map, gpx }: { map: ReplayMap, gpx?: File }) {
  return <ReplayViewer map={map} gpx={gpx} style={{ height: 640 }} />
}
```

- Both wrappers render a container during server-side rendering and load the browser modules after mount. They use a separate Shadow DOM per instance. Set an explicit height or give the parent a defined height.
- Keep `map`, `data`, and array props stable between renders. Changing those references or the GPX recreates the viewer and resets playback.
- Supply `onError(error)` for errors, `onSettings` on the viewer to navigate to the editor, and `onClose` on the editor to navigate back. The host owns routing and storage.
- The editor awaits `onBuild(project)` after any automatic DEM lookup, then starts its local worker to build the preview. Use `onSave(work, preview)` to accept a reviewed map or submit a server job. Supplying this callback enables the save button. The `preview` flag is true when the user requests playback from the configured `previewLeg`.

### Without React

Give each instance a dedicated HTML element with a defined height. This example loads an archive from a URL supplied by the host. Omitting `gpx` and `data` lets the user choose a GPX locally on a georeferenced map.

```ts
import { openMap } from 'o-vis/archive'
import { mountViewer } from 'o-vis/viewer'

export async function showMap(host: HTMLElement, url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Map download failed')
  const map = await openMap(await response.blob())
  return mountViewer(host, { map, onError: error => console.error(error) })
}
```

The returned viewer exposes `playing`, `play()`, `pause()`, `seek(seconds)`, `apply(map, previewLeg?)`, and `destroy()`. With a track loaded, `apply` requires the same geographic origin. If the origin changes, reopen the map and track together. A valid `previewLeg` starts playback at the corresponding split, with `0` for the start.

`mountEditor(host, options)` accepts the same editor callbacks as the React wrapper. Call `destroy()` when removing an instance. Its shadow root stays attached, so use a fresh element if you later mount a React application in that space. [demo/main.ts](demo/main.ts) shows how to pause the viewer while editing, update the terrain, and return to playback.

### Build a preview without the editor UI

Use this path when the host supplies the calibration form. Set the crop on `scan` before calling `initial` so the calculated dimensions reflect it. `reconstruct(project, onProgress?, signal?)` runs the analysis in a Web Worker and supports cancellation with an `AbortSignal`.

```ts
import { decode, defaults, forReplay, initial, reconstruct, type Workspace } from 'o-vis/editor'
import type { Tie } from 'o-vis/builder'

export async function preview(file: File, ratio: number, ties: Tie[], dem?: File) {
  const { scan, factor } = await decode(file)
  const project = initial(scan, factor, ratio)
  project.settings.edits = ties.map(point => ({ kind: 'tie', point }))
  project.settings.dem = dem
  const result = await reconstruct(project)
  const work: Workspace = { ...result, matches: [], options: { ...defaults } }
  return forReplay(work)
}
```

This example uses the full scan and the default 5 m contour interval. Pass an empty `ties` array and omit `dem` for an unregistered map. Programmatic reconstruction uses the elevation data you supply. Only the interactive editor fetches tiles automatically.

## Server-side generation

Use the same [`buildTerrain`](src/builder.ts) function as the browser worker. The host handles image decoding, transport, job scheduling, access control, and storage. The builder needs no browser, race data, or network calls.

1. In the editor's `onSave` callback, call `buildJob(work.project)`. Encode `work.original` as a PNG, JPEG, or WebP texture. Both images must cover the same crop and orientation.
2. Send the job metadata, raw RGBA bytes, texture, and any DEM or regional grid as separate fields or binary sections. Recreate the typed arrays and DEM `File` on the server. JSON alone loses the binary data. For `settings`, pass `name` from `work.project.scan.name`, `options` from `work.options`, and any `origin` and `attribution` from `work.project`.
3. Run `buildArchive` below and store its `Blob` once per map version. A browser can fetch it once, call `openMap`, and reuse the map for subsequent replays.

```ts
import { buildTerrain, type Job } from 'o-vis/builder'
import { createMap, type MapSettings } from 'o-vis/map'
import { packMap } from 'o-vis/archive'

export async function buildArchive(
  job: Job,
  texture: Blob,
  settings: Pick<MapSettings, 'name' | 'origin' | 'attribution' | 'options'>,
) {
  const model = await buildTerrain(job)
  const map = createMap(model, {
    ...settings,
    edits: job.edits,
    aspect: job.aspect ?? job.image.width / job.image.height,
    transform: job.transform,
  })
  return packMap(map, texture)
}
```

When starting from a server-side image decoder, construct a [`Job`](src/scan/model.ts) directly. Use `buildTerrain(job, onProgress)` to receive status messages.

| Field | Contract |
| --- | --- |
| `image` | `{ width, height, data }` with each dimension 2–2048 pixels and `width × height × 4` bytes of unpremultiplied RGBA in a `Uint8ClampedArray`, row by row from the top left. |
| `aspect` | Width divided by height of the crop **before** resizing. The default uses the analysis image dimensions. |
| `widthM`, `heightM` | Map dimensions in metres, each 10–100,000. A supplied transform or fitted GPS points determine the actual dimensions when available. |
| `interval`, `sensitivity`, `invert` | Contour interval in metres (> 0 and ≤ 100), colour sensitivity (`'auto'` or a number from 0 to 1), and whether to reverse the reconstructed relief. |
| `edits` | Array of GPS ties and height anchors. Use `[]` for an unedited scan. |
| `transform`, `dem`, `grid` | Optional registration and elevation inputs described below. |

## Coordinates and elevation

The same coordinate conventions apply to the builder, controls, tracks, and viewer.

| Space | Convention |
| --- | --- |
| Cropped page | `u` increases right, `v` increases down. The top left is `(0, 0)` and the bottom right is `(1, 1)`. |
| Geographic | WGS84 latitude and longitude in decimal degrees. `projectGps(origin, lat, lon)` returns local `{ x, z }`. |
| Local 3D | Metres. East is +X, up is +Y, and south is +Z. A horizontal position is `[x, z]`. |

A transform `[a, b, c, d, e, f]` maps page fractions to metres with `x = a*u + b*v + c` and `z = d*u + e*v + f`. Use `worldAt` for this conversion and `pageAt` for its inverse. To sample the selected terrain in metres, call `heightAt(selectedHeights(model, options.source), model.cols, model.rows, u, v)`.

- **GPS registration.** Each tie pairs a page location with a geographic location. Add 2–6 edits of the form `{ kind: 'tie', point: { u, v, lat, lon } }`. `fitScan(ties, aspect)` takes the points, uses their mean latitude and longitude as the local origin, and fits a translation, rotation, and uniform scale. Pass the same `edits` and `aspect` to `createMap` so positions agree with the build.
- **Existing course.** `registerScan(matches, controls, aspect)` fits at least two distinct `{ u, v, control }` matches to local control positions. The `control` index starts at 0. Passing at least two `controls` to the editor enables this workflow. With an explicit `transform`, supply its matching `origin` to `createMap` for GPX support. The transform alone contains no latitude or longitude.
- **Unregistered scan.** The map is centred at local `(0, 0)`. Each printed dimension in metres is `crop pixels × factor × 0.0254 × scale denominator / DPI`. The `factor` from `decode` compensates for resizing. Local tracks work without GPS registration.

### Elevation sources

| Source | How it is used |
| --- | --- |
| Automatic tiles | On applying edits with at least two GPS ties, the editor requests [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) for the four-corner footprint. It decodes up to 16 Terrarium tiles, resamples them to a latitude/longitude grid, and stores a GeoTIFF in `project.settings.dem`. Unchanged ties allow reuse. An existing `transform` or `grid` skips the lookup. |
| `job.dem` | A north-up, single-band GeoTIFF `File` in WGS84 (EPSG:4326) with elevations in metres. GPS ties are required even with a transform. The scan must fit inside the file and sampled elevations must be valid. A supplied file takes priority over automatic tiles and `grid`. |
| `job.grid` | A north-up `ElevationGrid` centred at local `(0, 0)`. Supply `cols`, `rows`, row-major `Uint16Array` or `Float32Array` data, and `unitM` (metres per stored unit). `widthM` and `heightM` span the outer sample centres. The builder skips this reference if any map corner falls outside it. |

Automatic lookup sends the tile indices to `https://elevation-tiles-prod.s3.amazonaws.com`. The provider sees the requested area and the client's IP address. The requests omit credentials, the referrer, the scan, exact reference points, and GPX data. Allow this origin in `connect-src` if your app restricts network requests. The editor retains [elevation credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) in the map attribution.

If lookup fails, retry with the same points, select a local GeoTIFF, or disable automatic elevation to continue with contours alone. `buildTerrain`, `reconstruct`, and the viewer never download terrain tiles.

## Replay data

Supply one of the following inputs to `ReplayViewer` or `mountViewer`. If both are present, `gpx` takes precedence. If both are absent, the viewer displays the map and offers a GPX picker when `map.origin` exists.

### GPX

- GPX playback requires `map.origin`. Pass a `File` (up to 32 MiB) or GPX XML text as `gpx`. The [parser](src/gpx.ts) reads `trkseg/trkpt`, falling back to `rte/rtept` when no track segments exist. A recording must contain 2–100,000 points.
- For playback, every point needs a strictly increasing ISO 8601 timestamp with a timezone. A track with no timestamps displays as a static route. Partial timestamps, duplicates, and invalid coordinates cause an error.
- `startTime` defaults to the first sample. An explicit start, such as `2026-10-24T09:00:00+09:00`, must fall within the recording. Segment boundaries and pauses longer than `maxGapSeconds` (default 120) break the path. Start and finish cannot be interpolated across a gap.
- Missing elevations use `altitude(x, z)` when provided, then interpolation within the same segment. If a segment has no usable elevation, the viewer hides altitude statistics. Recorded elevation drives the profile and ascent. The runner and path follow the terrain mesh.

### Local coordinates and results

For a track already in the map's coordinate system, pass `data` as [`RaceData`](src/race.ts). This example shows a start, one control, and a finish on a map centred near the local origin.

```ts
import type { RaceData } from 'o-vis/viewer'

export const data: RaceData = {
  track: [[-50, 0, 95], [0, 25, 100], [40, 10, 98]],
  times: [0, 35, 65],
  splits: [0, 35, 65],
  controls: [[-50, 0], [0, 25], [40, 10]],
}
```

- Each track point is `[east, south, elevation]` in metres. `times` contains increasing elapsed seconds starting at zero and defaults to one sample per second. `breaks` lists the zero-based indices where disconnected segments begin. Set `timed: false` for a static route or `hasAltitude: false` to hide elevation metrics.
- For either input, at least half of the [track samples](src/path.ts) must be inside the mapped area, with at least one drawable segment. If a track fails this check, verify the crop, origin, and south-positive Z axis.
- `splits` contains playback times in seconds from 0 through the finish. The last split trims any later recording. Top-level `splits` and `controls` override those in `data`.
- When using GPS cues for playback, supply the official cumulative seconds for the same visits in `data.resultSplits`. The viewer shows the punch and cumulative comparison together at the cue. A cue gives no reliable time between punches, so this mode omits moving estimates.
- `map.coursePoints` draws the confirmed course even when there is no GPX or timing. If the map has no course, supply `controls` as one `[east, south]` position per split, including start and finish. The viewer omits course lines and numbers when neither is supplied.
- To omit a missing time, pass `visits` alongside `splits`. For a missing second punch on a three-control course, use `visits: [0, 1, 3, 4]` and the four recorded times. The viewer retains the original numbers, skips comparisons between 1 and 3, and resumes at 3. Only timed visits on a matching course can be selected for replay.
- `standings` is indexed like `splits`. Each item is `null` or `{ overall, split, tied?, rivals?, pointRivals? }`. The first two fields give the cumulative and leg ranks. Set `split: 0` for a cumulative result without a ranked leg. Each rival is `[previous cumulative seconds or null, leg seconds]`. The viewer uses rivals to estimate rank between controls. When some rivals only have a cumulative result, supply all comparable cumulative times in seconds as `pointRivals` for the exact punch. Supply `event`, `athlete`, `category`, `date`, `note`, and `places` for optional labels and context.

## Terrain reconstruction

The [browser worker](src/scan/analysis.worker.ts) and Node.js run the same pixel analysis. The builder returns a `Model` containing elevation grids, a ground image, contour and course masks, and object placements. Rendering runs separately.

1. **Prepare the scan.** [Decoding](src/scan/input.ts) limits the source canvas to a 6,000-pixel long edge and 16 million pixels. JPEG and PNG density metadata supply the DPI when available, with a 300 DPI fallback. The editor accepts crops at least 64 pixels on each side and up to a 12:1 aspect ratio. [`buildJob`](src/scan/workspace.ts) limits the analysis image to 2,048 pixels per side. The workspace retains the original crop for display.
2. **Find contour ink.** [Colour filtering](src/scan/elevation.ts) removes pavement, blended building edges, small marks and solid patches. In automatic mode the builder first filters at maximum sensitivity. It then picks the lowest 10% step that admits at least 80% of the remaining stroke colours, falling back to 50% if no strokes survive. It repeats the filtering at the selected setting. This depends only on the cropped image. The resulting `model.sensitivity` is a number from 0 to 1 and is omitted from replay archives.
3. **Trace lines.** [Centreline tracing](src/scan/contours.ts) thins the mask, splits paths at junctions, and bridges short gaps when the two endpoints agree in direction and have no intervening line. The extracted-contour layer shows the detected ink. The height solver also uses the inferred connections.
4. **Fit heights.** [The solver](src/scan/contour-height.ts) assigns a target elevation to each trace. Neighbours on the same slope normally differ by one printed interval. Contours facing each other across a ridge or stream can have the same elevation. The solver fits these targets on the terrain triangles and smooths the surface between lines.
5. **Apply corrections and classify features.** [Height anchors](src/scan/model.ts) adjust the fitted surface. One anchor shifts the elevation baseline. Multiple anchors interpolate corrections across the map. [Land cover](src/scan/cover.ts) determines ground colours and placements for vegetation, buildings, and rocks. Purple course ink produces a separate display mask.
6. **Render the result.** The [editor](src/scan/view.ts) and [viewer](src/scene.ts) use Three.js. The [replay surface](src/scan/replay-surface.ts) shares the terrain's triangle interpolation with the path and runner. An optional regional grid extends the scene beyond the scan. Vertical exaggeration defaults to 1.5× and leaves measured heights unchanged.

### Height modes

Choose `options.source` when creating a map. The editor offers the three modes when a reference grid is available. [`selectedHeights`](src/map.ts) returns the corresponding grid, falling back to `model.heights` if the requested grid is absent.

| Mode | How the height grid is computed |
| --- | --- |
| `guided` (default) | Contour positions and the printed interval determine the relief. The solver compares DEM samples on both sides of each line to infer the uphill side. It uses the DEM to set a common elevation offset for each connected group of contours. |
| `scan` | Estimates relative relief from contour crossings, line spacing, enclosed areas, and water features. Without a reference, this is also the default reconstruction. |
| `dem` | Displays the reference grid resampled onto the map for comparison. It bypasses contour fitting, inversion, and manual height anchors. |

Where the uphill side is unclear, the guided solver uses neighbouring lines and the scan estimate. If no directions can be resolved, it shifts the scan surface to match the mean reference elevation over the visible scan. With no detected contours, the initial surface is flat at the mean reference elevation or at zero.

### Corrections and display options

- In the two contour modes, the builder applies `invert` before `{ kind: 'height', point: { u, v }, meters }` corrections. Without a DEM, a known height anchors an otherwise relative surface.
- Set `options.exaggeration` to `0` for a flat 3D map. This applies to the editor, replay, and GLB export. The `.ovis` archive keeps the selected height grid and contour mask alongside the display setting. Elevation inspection and GPX altitude statistics still use the underlying data.
- The builder detects blue and cyan water, including narrow gaps under course ink. It keeps tree crowns, bushes, and their shadows off detected water.
- The default display options enable `trees` and `landmarks` and disable the extracted `contours` and `course` overlays. In the viewer, switching to the printed map hides 3D vegetation, structures, and added course lines to keep the symbols readable.

## Contour inspection

Open **Contour inspection** in the editor after choosing a height mode. It measures the selected surface in metres before vertical exaggeration. Inspection leaves the model unchanged.

- **Elevation spread** measures the maximum minus minimum height along each visible trace. Green means ≤ 0.5 m, yellow means > 0.5 m through 1 m, and red means > 1 m. Blue takes precedence when the uphill direction is uncertain. Filter by colour or step through traces from the largest spread. Select a line to inspect its mean, extrema, and neighbours. A positive difference means the neighbour is higher.
- **Reconstructed contours** shows blue lines where horizontal planes intersect the terrain triangles at the printed interval. The overview estimates the starting level from trace means weighted by length. Selecting a trace aligns the levels to its mean elevation and marks the source trace with an orange dashed line.
- **Original** hides the overlays for comparison with the scan.

A small spread shows that the fitted line is level. It cannot establish whether the line is a real contour or whether the absolute elevation is correct. Faint ink, form lines, and brown symbols can still cause mistakes. A broken contour can count as several traces, and closely spaced traces may share mesh vertices. Check the [trace measurements](src/scan/contour-review.ts) against the [reconstructed lines](src/scan/isolines.ts) and the original map before publishing.

## Map archives

A `.ovis` v1 archive is a replay snapshot. It stores **one selected height grid**, the map dimensions, coordinate transform, optional GPS origin, attribution, display options, ground RGBA, contour and course masks, objects, and the cropped map texture.

The optional `coursePoints` array holds 3–256 normalized page positions `{ u, v }` from 0 to 1. Supply the start triangle, each visit in course order (including repeat visits), and the finish. Use `courseCircles(model.course, model.ground.width, model.ground.height)` from `o-vis/map` to suggest unordered control centres. Confirm the order and endpoints against the printed course before saving. The start triangle is independent of the timed start.

| Operation | Result |
| --- | --- |
| `packMap(terrainMap, texture)` | Synchronous `application/octet-stream` Blob. Supply a texture Blob with MIME type `image/png`, `image/jpeg`, or `image/webp`. |
| `await unpackMap(blob)` | `{ map, texture }` with a `TerrainMap` and the encoded image. The saved grid is available as `map.model.heights`. |
| `await saveMap(replayMap)` | Browser shortcut that encodes the original canvas as PNG and packs the map. |
| `await openMap(blob)` | Browser shortcut that decodes the texture into a canvas and returns a `ReplayMap`. Also accepts the object returned by `unpackMap` to reuse the original encoded texture when saving edits. |

The [archive reader](src/archive.ts) accepts files up to 160 MiB. `openMap` limits the decoded texture to 20 million pixels. The archive omits GPX tracks, results, the editable project, source DEM, alternative height grids, and surrounding scenery. A printed course remains visible in the original texture.

To apply a new reconstruction algorithm, rebuild from the original scan and calibration inputs and save a new archive. For editing across sessions, keep the source file, crop, print settings, registration, edits, elevation inputs, and display options separately. For other 3D tools, the editor can export the visible model as GLB. Set vertical exaggeration to 1× for true proportions.

## Development

| Command | Purpose |
| --- | --- |
| `pnpm test` | Run the source tests, including scan recovery, contour inspection, DEM registration, archives, and replay alignment. |
| `pnpm test:package` | Build the library and test the exported entry points, React server rendering, and Node.js archive round trip. |
| `pnpm build:lib` | Build ES modules and TypeScript declarations in `dist/lib/`. |
| `pnpm build:demo` | Type-check the source and demo, then build the standalone site in `dist/demo/`. |
| `pnpm build` | Build both targets. |
| `pnpm preview` | Serve the built demo locally. |
| `pnpm pack --pack-destination dist` | Run the library build and create a package tarball under `dist/`. |

[The sample loader](demo/dosolsan.ts) reads the bundled scan, regional elevation grid, background, trees, track, and optional standings from [public/data](public/data). [demo/geometry.ts](demo/geometry.ts) adapts the sample coordinates to the public map types. The [preparation script](scripts/prepare.py) is specific to that dataset. Running the demo requires no Python setup or external race service.
