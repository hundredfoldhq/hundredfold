/**
 * Builds the notes editor as a script that the style check puts into a screen of the running app
 * (`dev/notes-editor-overlay.ts`): `vite build -c vite.notes-editor-overlay.config.ts`. The app's build knows
 * nothing of it.
 */
import react from '@vitejs/plugin-react-swc'
import path from 'node:path'
import { defineConfig } from 'vite'
import { appAliases, notesEditorSources } from './vite.config'

export default defineConfig({
  plugins: [react(), notesEditorSources()],
  resolve: { alias: appAliases },
  publicDir: false,
  // A path the app itself serves nothing from, so the check can answer for it.
  base: '/__notes-editor/',
  build: {
    outDir: 'out-notes-editor-overlay',
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'dev/notes-editor-overlay.ts'),
      output: { entryFileNames: 'overlay.js' },
    },
  },
})
