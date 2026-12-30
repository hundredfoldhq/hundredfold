/**
 * Builds the development page for the notes editor (`dev/notes-editor.html`) on its own, for its browser test and
 * its pictures: `vite build -c vite.notes-editor.config.ts && vite preview -c vite.notes-editor.config.ts`.
 * The app's build knows nothing of it.
 */
import react from '@vitejs/plugin-react-swc'
import path from 'node:path'
import { defineConfig } from 'vite'
import { appAliases, notesEditorSources } from './vite.config'

export default defineConfig({
  plugins: [react(), notesEditorSources()],
  resolve: { alias: appAliases },
  publicDir: false,
  build: {
    outDir: 'out-notes-editor',
    emptyOutDir: true,
    rollupOptions: { input: path.resolve(__dirname, 'dev/notes-editor.html') },
  },
})
