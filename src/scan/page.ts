import layout from './settings.html?raw'
import styles from './app.css?inline'
import matching from './matching.css?inline'

export function editorPage(host: HTMLElement) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  root.innerHTML = '<style>' + styles + matching + '</style><div id="layout">' + layout + '</div>'
  return root
}
