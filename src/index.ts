import { createElement, useEffect, useRef, type CSSProperties, type ReactElement } from 'react'
import type { ViewerOptions } from './viewer'
import type { EditorOptions } from './editor'

export type { ViewerOptions, RaceData, Result } from './viewer'
export type { EditorOptions, Workspace, Project, PunchTiming } from './editor'
export type { MapDiscipline, ReplayMap, TerrainMap } from './map'

interface ContainerProps {
  className?: string
  style?: CSSProperties
}

export type ReplayViewerProps = ViewerOptions & ContainerProps
export type MapEditorProps = EditorOptions & ContainerProps

type Mount = (host: HTMLElement) => { destroy(): void }

// Import browser-only code after mount. A stale import must never take over
// the host after navigation, a prop change or React's development remount.
function useComponent(props: ContainerProps & { onError?: (error: Error) => void },
                      load: () => Promise<Mount>, deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = ref.current!
    let disposed = false
    let instance: ReturnType<Mount> | undefined
    load().then(mount => {
      if (!disposed) instance = mount(host)
    }).catch(error => {
      if (disposed) return
      const reason = error instanceof Error ? error : new Error('화면을 열 수 없습니다.')
      const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
      root.textContent = reason.message
      props.onError?.(reason)
    })
    return () => {
      disposed = true
      instance?.destroy()
    }
  }, deps)
  return createElement('div', { ref, className: props.className, style: { height: '100%', ...props.style } })
}

export function ReplayViewer(props: ReplayViewerProps): ReactElement {
  const latest = useRef(props)
  useEffect(() => { latest.current = props })
  return useComponent(props, async () => {
    const { mountViewer } = await import('./viewer')
    return host => mountViewer(host, {
      ...props,
      onSettings: props.onSettings && (() => latest.current.onSettings?.()),
      onError: error => latest.current.onError?.(error),
    })
  }, [props.map, props.discipline, props.data, props.gpx, props.event, props.category, props.athlete, props.date, props.note, props.places,
    props.splits, props.visits, props.controls, props.standings, props.startTime, props.altitude, props.maxGapSeconds, !!props.onSettings])
}

export function MapEditor(props: MapEditorProps): ReactElement {
  const latest = useRef(props)
  useEffect(() => { latest.current = props })
  return useComponent(props, async () => {
    const { mountEditor } = await import('./editor')
    return host => mountEditor(host, {
      ...props,
      onSave: props.onSave && ((map, preview) => latest.current.onSave?.(map, preview)),
      onBuild: project => latest.current.onBuild?.(project),
      onClose: props.onClose && (() => latest.current.onClose?.()),
      onError: error => latest.current.onError?.(error),
    })
  }, [props.map, props.discipline, props.controls, props.timing, props.previewLeg, props.saveLabel, !!props.onSave, !!props.onClose])
}
