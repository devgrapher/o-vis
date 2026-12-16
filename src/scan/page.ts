import layout from './settings.html?raw'
import styles from './app.css?inline'
import matching from './matching.css?inline'

export const host = document.getElementById('map-settings')!
export const root = host.attachShadow({ mode: 'open' })
root.innerHTML = '<style>' + styles + matching + '</style>' + layout
