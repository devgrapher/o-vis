import { defineConfig } from 'vite'

export default defineConfig({
  build: { rolldownOptions: { input: ['index.html', 'replay.html'] } },
  worker: { format: 'es' },
})
