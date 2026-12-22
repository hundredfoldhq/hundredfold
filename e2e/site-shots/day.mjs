// The shots of an ordinary morning.   node day.mjs <home> <base-url> <out-dir> <light|dark> <all | shot ...>
import { factsOf, launch, layout, openPage, panes, photograph } from './browser.mjs'

const [home, baseUrl, out, theme, ...wanted] = process.argv.slice(2)
const { chats, terminal, todos } = factsOf(home)

const closed = (...ids) => ({ 'hundredfold-chat-inspector': JSON.stringify(Object.fromEntries(ids.map((id) => [id, false]))) })
const open = (id) => ({ 'hundredfold-chat-inspector': JSON.stringify({ [id]: true }) })
const noList = { 'hundredfold-chat-list-open': 'false' }

/** A chat, a terminal, and the Todo they are about below it. */
function workspace() {
  const group = (id, tab) => ({ type: 'group', id, tabs: [tab], activeTab: tab })
  const right = { type: 'split', id: 's2', direction: 'column', sizes: [0.5, 0.5], children: [group('g2', terminal), group('g3', `todo:${todos.skip}`)] }
  return layout({ type: 'split', id: 's1', direction: 'row', sizes: [0.5, 0.5], children: [group('g1', chats.skip), right] }, [chats.skip])
}

/** @type {{ name: string, url: string, storage?: Record<string, string>, sizes?: ('desktop' | 'phone')[], ready: string, part?: [string, string], prepare?: (page: import('@playwright/test').Page) => Promise<void> }[]} */
const SHOTS = [
  { name: 'todos-board', url: '/todos', ready: 'Get the quarter', storage: noList, prepare: async (page) => {
    await page.getByRole('button', { name: /Closed/ }).first().click()
    await page.mouse.move(720, 60)
  } },
  { name: 'todos-board', url: '/todos', ready: 'Get the quarter', sizes: ['phone'], prepare: (page) => page.getByTestId('board-column-executing').evaluate((column) => column.scrollIntoView({ inline: 'center' })) },
  { name: 'needs-you', url: '/todos?view=needs', ready: 'Which subject line', storage: noList },
  { name: 'decision', url: `/?session=${chats.skip}`, ready: 'How late can a member', storage: { ...panes([[chats.skip]]), ...closed(chats.skip) } },
  { name: 'decision', url: `/?session=${chats.skip}`, ready: 'How late can a member', sizes: ['phone'] },
  { name: 'calendar-week', url: '/calendar', ready: 'Write the founder', sizes: ['desktop', 'phone'], storage: noList },
  { name: 'calendar-at-risk', url: '/calendar', ready: 'Write the founder', storage: noList, part: ['[data-slot="popover-content"]', '[data-testid="quick-fixes"]'], prepare: async (page) => {
    await page.getByText('Finish the food grant').last().click()
    await page.getByTestId('quick-fixes').waitFor()
  } },
  { name: 'engines', url: '/limits', ready: 'Codex', sizes: ['desktop', 'phone'], storage: noList },
  { name: 'fallback', url: `/?session=${chats.photos}`, ready: 'It is good to ship', storage: { ...panes([[chats.photos]]), ...open(chats.photos) } },
  { name: 'organization', url: '/org', ready: 'Forge', storage: noList, prepare: async (page) => {
    // Closer than the map opens, with its own button, until the names can be read; then moved to the company's departments.
    const map = page.locator('.react-flow__viewport')
    // The map glides to where it is sent, for longer on a busy machine: measured or clicked on the way, it ends up elsewhere.
    const settle = async (/** @type {string | null} */ from = null) => {
      let last = null
      const until = Date.now() + 10_000
      for (let same = 0; same < 5; await page.waitForTimeout(100)) {
        if (Date.now() > until) throw new Error('the org map did not come to rest')
        const now = await map.getAttribute('style')
        same = now === last && now !== from ? same + 1 : 0
        last = now
      }
      return last
    }
    let at = await settle()
    for (let i = 0; i < 2; i += 1) {
      await page.getByRole('button', { name: 'Zoom In' }).click()
      at = await settle(at)
    }
    // A little more with the wheel: four departments, and enough of the fifth to see that the line leads on to it.
    await page.mouse.move(720, 450)
    await page.mouse.wheel(0, -125)
    at = await settle(at)
    const box = async (text) => /** @type {{ x: number, y: number, height: number }} */ (await page.locator('.react-flow__node').filter({ hasText: text }).first().boundingBox())
    const [first, top] = [await box('Growth'), await box('Atlas')]
    const from = { x: 700, y: 820 }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 104 - first.x, from.y + 470 - (top.y + first.y + first.height) / 2, { steps: 8 })
    await page.mouse.up()
    await page.mouse.move(720, 860)
    await settle(at)
  } },
  { name: 'terminal', url: `/?session=${chats.skip}`, ready: 'The rules are in', storage: { ...workspace(), ...closed(chats.skip, terminal), ...noList },
    prepare: async (page) => {
      await page.locator('.xterm-rows').getByText('shop $').first().waitFor({ timeout: 15_000 }) // the shell is ready to be typed to
      await page.locator('.xterm').click()
      for (const command of ['git log --oneline', 'node --test']) {
        await page.keyboard.type(`${command}\n`)
        await page.waitForTimeout(1_500)
      }
    } },
  { name: 'chat', url: `/?session=${chats.photos}`, ready: 'It is good to ship', sizes: ['phone'] },
]

const browser = await launch()
const failures = []

async function take(shot, size) {
  const name = `${shot.name}${size === 'phone' ? '-phone' : ''}-${theme}`
  const opened = await openPage(browser, { home, baseUrl, theme, size, storage: shot.storage })
  try {
    await opened.page.goto(baseUrl + shot.url)
    await opened.page.getByText(shot.ready).locator('visible=true').first().waitFor({ timeout: 15_000 })
    await shot.prepare?.(opened.page)
    await opened.page.waitForTimeout(900)
    await photograph(opened, { home, out, name, part: shot.part })
  } catch (error) {
    failures.push(`${name}: ${String(error.message).split('\n')[0]}`)
    await opened.page.screenshot({ path: `${out}/${name}.failed.png` }).catch(() => {})
  } finally {
    await opened.context.close()
  }
}

try {
  const jobs = SHOTS.filter(({ name }) => wanted.includes('all') || wanted.includes(name)).flatMap((shot) => (shot.sizes ?? ['desktop']).map((size) => () => take(shot, size)))
  // A few at a time: each is a page of its own on an idle gateway.
  await Promise.all([0, 1, 2].map(async () => { for (let job = jobs.shift(); job; job = jobs.shift()) await job() }))
} finally {
  await browser.close()
}
if (failures.length) {
  console.error(`not taken:\n  ${failures.join('\n  ')}`)
  process.exit(1)
}
