// @vitest-environment node
import path from 'node:path'
import { expect, it } from 'vitest'
import { buildPage } from '../../../vite.app-frame-dev'

it('under `pnpm dev` the page of an app’s frame is the one a release has, whatever the process is for', { timeout: 60_000 }, async () => {
  const before = process.env.NODE_ENV
  process.env.NODE_ENV = 'development'
  const files = await buildPage(path.resolve(__dirname, '../../..')).finally(() => {
    process.env.NODE_ENV = before
  })
  expect(files.get('app-frame.html')).toContain('<script src="/app-frame.js"></script>')
  const script = files.get('app-frame.js')!
  expect(script.length).toBeGreaterThan(100_000)
  // What only React's development build answers to.
  expect(script).not.toContain('jsxDEV')
})
