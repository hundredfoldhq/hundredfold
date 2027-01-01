import path from 'node:path'
import { defineConfig } from 'vite'
import { appAliases } from './vite.config'

/** The stand-in dashboard of e2e/app-frame, which says where it goes. Nothing ships it. */
export default defineConfig({
  resolve: { alias: appAliases },
  define: { 'process.env.NODE_ENV': '"production"' },
  publicDir: false,
  build: {
    emptyOutDir: false,
    lib: { entry: path.resolve(__dirname, 'src/apps/frame/testing/dashboard.ts'), formats: ['iife'], name: 'Dashboard', fileName: () => 'dashboard.js' },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
