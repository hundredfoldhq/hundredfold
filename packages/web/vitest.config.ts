import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react-swc'
import path from 'path'
import { notesEditorSources } from './vite.config'

export default defineConfig({
  // The notes editor's packages are TypeScript source, compiled here as the app build compiles them.
  plugins: [react(), notesEditorSources()],
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test/setup.ts'],
    // These suites render whole pages into jsdom and query them by role, which
    // recomputes an accessibility tree over a large DOM on every poll. Several
    // cost seconds on an idle machine, and under a full monorepo run — vitest
    // forks competing with the gateway suite — they pass the 5s default and the
    // gate goes red on load rather than on code. 20s is headroom for the slow
    // ones, still short enough that a genuine hang fails the run.
    testTimeout: 20_000,
    // Without this Node loads the editor's packages itself, past the plugins that compile and patch them.
    server: { deps: { inline: [/@blocksuite/, /@toeverything/] } },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // Kept in step with vite.config.ts: a suite that resolved the SDK by a
      // different route would prove nothing about what the app ships.
      '@hundredfold/app': path.resolve(__dirname, 'src/apps/sdk/app.ts'),
      '@hundredfold/app-frame-policy': path.resolve(__dirname, '../hundredfold/src/shared/app-frame-policy.ts'),
      '@hundredfold/fallback-map-wire': path.resolve(__dirname, '../hundredfold/src/shared/fallback-map-wire.ts'),
      '@hundredfold/fallback-chain-wire': path.resolve(__dirname, '../hundredfold/src/shared/fallback-chain-wire.ts'),
      '@hundredfold/usage-analytics-wire': path.resolve(__dirname, '../hundredfold/src/shared/usage-analytics-wire.ts'),
      '@hundredfold/model-id': path.resolve(__dirname, '../hundredfold/src/shared/model-id.ts'),
      '@hundredfold/calendar-settings': path.resolve(__dirname, '../hundredfold/src/shared/calendar-settings.ts'),
      '@hundredfold/codename': path.resolve(__dirname, '../hundredfold/src/shared/codename-constant.ts'),
      '@hundredfold/legacy-names': path.resolve(__dirname, '../hundredfold/src/shared/legacy/names.ts'),
    },
  },
})
