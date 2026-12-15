// Settings > Token analytics, in the states a pull request shows: with data (cache reads over 95% of the tokens, as
// a Claude day is), with that kind switched off in the legend, empty, failed, and dense (400 buckets, long model
// names). The gateway's answer is a fixture (usage-fixture.mjs) so the pictures are the same every time, whatever
// the sandbox has recorded; the screen is also driven against the real endpoint in the sandbox, by hand.
import { usageAnswer } from './usage-fixture.mjs'

/** Answers the screen's one request from a fixture, or refuses it. */
const answering = (scenario) => async (page) => {
  await page.route('**/api/usage/analytics*', async (route) => {
    if (scenario === 'error') {
      await route.fulfill({ status: 500, json: { error: 'The usage database did not answer' } })
      return
    }
    await route.fulfill({ json: usageAnswer(route.request().url(), scenario) })
  })
}

// Heights that hold the whole screen: the page scrolls inside itself, and the picture is the window.
const TALL = { desktop: 2000, narrow: 3600 }

export const USAGE_SCREENS = [
  {
    name: 'token-analytics',
    title: 'Token analytics, with data',
    url: () => '/settings/usage',
    ready: 'Tokens over time',
    serviceWorkers: 'block',
    heights: TALL,
    setup: answering('data'),
  },
  {
    // The legend with Cache read switched off: input, output and cache writes are readable in all three charts.
    name: 'token-analytics-cache-off',
    title: 'Token analytics, cache reads switched off',
    url: () => '/settings/usage?range=30d&hide=cacheRead',
    ready: 'Tokens over time',
    serviceWorkers: 'block',
    heights: TALL,
    setup: answering('data'),
  },
  {
    name: 'token-analytics-empty',
    title: 'Token analytics, nothing in the range',
    url: () => '/settings/usage?range=7d',
    ready: 'No tokens recorded in this range',
    serviceWorkers: 'block',
    heights: TALL,
    setup: answering('empty'),
  },
  {
    name: 'token-analytics-error',
    title: 'Token analytics, the request failed',
    url: () => '/settings/usage',
    ready: 'Try again',
    serviceWorkers: 'block',
    heights: { desktop: 1100, narrow: 1700 },
    setup: answering('error'),
  },
  {
    // 400 daily buckets and model names that run long. The bucket is kept at the limit, not widened.
    name: 'token-analytics-dense',
    title: 'Token analytics, 400 buckets and long model names',
    url: () => '/settings/usage?from=2025-11-11&to=2026-12-15&hide=cacheRead',
    ready: 'Tokens over time',
    serviceWorkers: 'block',
    heights: TALL,
    setup: answering('dense'),
  },
]
