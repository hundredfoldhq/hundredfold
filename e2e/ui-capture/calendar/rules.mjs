// What every calendar screen is held to. The contrast rule and the clipped-text rule are those of
// docs/design/hero-theme/mockups/build (contrast.mjs, check.mjs): WCAG AA, 4.5 or 3 for large text, with backgrounds
// composited from ancestors. The rest is what a static mock-up cannot show: a value cut to an ellipsis on a screen
// where the mock-up draws it whole, one control over another, and thumb-sized targets on a phone.
import fs from 'node:fs'

/** The smallest a control may be on a phone, as the mock-ups draw them. */
export const TOUCH_PX = 44

/** The one exception to the 44px rule: a calendar block on a phone is held to 24px, the least WCAG 2.5.8 asks of a target.
 *  Reason: 44px for a quarter of an hour would need 176px an hour, four screens of a day for one working day. The grid is drawn
 *  at 96px an hour, so a quarter of an hour is 24px, and no block is drawn shorter. Everything else keeps 44px. */
export const BLOCK_TOUCH_PX = 24

/** What the exception holds for: the cards of the time grid. */
export const BLOCK_SELECTOR = '.cal-slot > .cal-ev'

/** What fails a screen. `ellipsis` and `unchecked` are listed for a person to judge. */
export const FAILING = ['contrast', 'clipped', 'overflow', 'covered', 'targets']

const IN_PAGE = fs.readFileSync(new URL('./in-page.js', import.meta.url), 'utf8')

/** Everything on the page that breaks a rule, by rule. `options` are those of `inspect` in in-page.js. */
export const inspect = (page, options) => page.evaluate(`(() => {\n${IN_PAGE}\nreturn inspect(${JSON.stringify(options)})\n})()`)
