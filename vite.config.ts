import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  build: mode === 'library' ? {
    outDir: 'dist/lib',
    copyPublicDir: false,
    lib: {
      entry: {
        index: 'src/index.ts',
        viewer: 'src/viewer.ts',
        editor: 'src/editor.ts',
        builder: 'src/builder.ts',
        map: 'src/map.ts',
        archive: 'src/archive.ts',
      },
      formats: ['es'],
      fileName: (_format, entry) => entry + '.js',
    },
    rolldownOptions: {
      external: ['react', /^three(?:\/|$)/, 'lucide', 'geotiff', 'pdfjs-dist'],
    },
  } : {
    outDir: 'dist/demo',
    rolldownOptions: { input: ['index.html', 'replay.html'] },
  },
  worker: { format: 'es', rolldownOptions: { output: { codeSplitting: false } } },
}))
