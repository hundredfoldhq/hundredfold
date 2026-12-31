// The chat screens the glass pass photographs beyond the plain `chat` entry: a thread with delegation cards,
// the code block's hover, two panes side by side, the phone's chat list and its session tabs, and the
// header's menu. They sit in their own file so screens.mjs stays small; it spreads
// them into SCREENS.
import { openChatMenu } from './chat-menu.mjs'
const PLAN_READY = 'Add a step for the changelog'
const CARDS_READY = 'Review the release checklist for gaps'

async function openBeside(page) {
  await openChatMenu(page)
  await page.getByText('Open beside').first().click()
  await page.locator('[data-testid="session-picker-row"]').filter({ hasText: 'Delegation flow' }).first().click()
  await page.getByText(CARDS_READY).first().waitFor({ timeout: 10_000 })
  await page.waitForTimeout(800)
}

async function openFromList(page, title) {
  await page.getByText(title, { exact: true }).first().click()
  await page.getByRole('textbox').first().waitFor({ timeout: 10_000 })
  await page.waitForTimeout(500)
}

export const CHAT_SCREENS = [
  {
    // A message sent into another session, and what came back: a short reply and a long one.
    name: 'chat-session-messages',
    title: 'Chat with session-to-session messages',
    url: (f) => `/?session=${f.sessionMessagesSession}`,
    ready: 'Ask the changelog reviewer for a wording pass',
  },
  {
    // The message this session sent, scrolled into view.
    name: 'chat-session-messages-sent',
    title: 'Chat with a session-to-session message sent',
    url: (f) => `/?session=${f.sessionMessagesSession}`,
    ready: 'Ask the changelog reviewer for a wording pass',
    prepare: async (page) => {
      // A build before the named row has only the generic line.
      await page.locator('[data-exchange]').or(page.getByText('Messaged session')).or(page.getByText(/another session/)).first().scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
    },
  },
  {
    // A follow-up into a delegated session, recorded by the gateway as a dispatch block: the same card as the others.
    name: 'chat-session-messages-followup',
    title: 'Chat with a follow-up into a delegated session',
    url: (f) => `/?session=${f.sessionMessagesSession}`,
    ready: 'Ask the changelog reviewer for a wording pass',
    prepare: async (page) => {
      // A build before the inline row has the "Followed up" one-liner that opens a side panel.
      await page.getByText('Followed up').or(page.getByText('Round 2.').first()).first().scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
    },
  },
  {
    // The exchange cards opened, and the long reply opened in place with Show more.
    name: 'chat-session-messages-expanded',
    title: 'Chat with session-to-session messages, long reply expanded',
    url: (f) => `/?session=${f.sessionMessagesSession}`,
    ready: 'Ask the changelog reviewer for a wording pass',
    prepare: async (page) => {
      // A build before the exchange cards has no chevron, and one before the inline rows no Show more either.
      const closed = page.getByRole('button', { name: /^Show the exchange with/ })
      while (await closed.count()) await closed.first().click()
      const more = page.getByRole('button', { name: 'Show more' })
      while (await more.count()) await more.first().click()
      await page.waitForTimeout(500)
    },
  },
  {
    // The sender's name clicked: the session opens in the app's own tabs, not a browser window.
    name: 'chat-session-messages-opened',
    viewports: ['desktop'],
    title: 'Session-to-session message link, opened',
    url: (f) => `/?session=${f.sessionMessagesSession}`,
    ready: 'Ask the changelog reviewer for a wording pass',
    prepare: async (page) => {
      const link = page.getByRole('link', { name: 'Review the changelog wording', exact: true })
      if (!(await link.count())) return // before the inline rows there is no link to follow
      const target = await link.first().getAttribute('data-session-id')
      await link.first().click()
      // The address, not the visible text: the link itself carries the same words.
      await page.waitForURL((url) => url.searchParams.get('session') === target, { timeout: 10_000 })
      await page.waitForTimeout(600)
    },
  },
  {
    // Delegation cards in each state (replied, working) in a thread.
    name: 'chat-delegation',
    title: 'Chat with delegation cards',
    url: (f) => `/?session=${f.delegationSession}`,
    ready: CARDS_READY,
  },
  {
    // The code block with the pointer over it, so the copy control shows.
    name: 'chat-code-block',
    viewports: ['desktop'],
    title: 'Chat code block, hovered',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await page.locator('pre.code-block').first().hover()
      await page.waitForTimeout(400)
    },
  },
  {
    // The open chat's menu from the rail's ⋯, above the Context icon.
    name: 'chat-rail-menu',
    viewports: ['desktop'],
    title: 'Chat actions from the inspector rail',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      const trigger = page.locator('[data-rail-session-menu]').first()
      if (!(await trigger.count())) return // a build before the rail had the menu
      await trigger.click()
      await page.getByRole('menu').waitFor({ timeout: 5_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // Two panes: the first chat with its title bar and the delegation chat beside it.
    name: 'chat-multi-pane',
    viewports: ['desktop'],
    title: 'Chat, two panes',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: openBeside,
  },
  {
    // Two tabs in one pane: the chat and the Todo its last message names. A plain click on the
    // mention opens it beside the chat in the same group, which is what draws the strip.
    name: 'chat-pane-tabs',
    viewports: ['desktop'],
    title: 'Chat, a Todo tab beside it',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await page.getByText('SAN-1', { exact: true }).first().click()
      await page.getByTestId('pane-tab-strip').waitFor({ timeout: 10_000 })
      await page.waitForTimeout(700)
    },
  },
  {
    // The pane header's trailing controls with the actions cluster focused, so its focus-revealed controls show
    // (headless capture has no hover media).
    name: 'chat-pane-header-controls',
    viewports: ['desktop'],
    title: 'Pane header controls, actions cluster focused',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      const bar = page.getByTestId('chat-pane-title-bar').first()
      await bar.waitFor({ timeout: 10_000 })
      // Headless capture has no hover media, so focus a control inside the actions cluster to reveal its focus-within controls.
      await bar.locator('button[aria-label^="Actions for "]').focus()
      await page.waitForTimeout(300)
    },
  },
  {
    // The list a phone shows at the chat route (the panel from lg up).
    name: 'chat-list',
    title: 'Chat list',
    url: () => '/',
    ready: 'Delegation flow',
  },
  {
    // Two chats open on a phone: the session tabs under the nav bar.
    name: 'chat-mobile-tabs',
    viewports: ['narrow'],
    title: 'Chat with session tabs, phone',
    url: () => '/',
    ready: 'Delegation flow',
    prepare: async (page) => {
      // Open the Todo the chat's last message names beside it: a second preview from the phone's list
      // would take the chat's place, leaving no strip to photograph.
      await openFromList(page, 'Chat layout QA')
      await page.getByText('SAN-1', { exact: true }).first().click()
      await page.locator('[data-mobile-session-tabs]').waitFor({ timeout: 10_000 })
      await page.waitForTimeout(600)
    },
  },
  {
    // A chat that sits in a tree of chats, one of them working: the context bar's Sessions tab shows the tree.
    name: 'chat-sessions-tree',
    title: 'Chat with its session tree, one session working',
    url: (f) => `/?session=${f.sessionTreeSession}`,
    ready: 'Which endpoint shape do you prefer',
    prepare: async (page) => {
      // The rail's Sessions icon at the right edge. A build from before it has nothing to press: the screen is then the chat as it was.
      const icon = page.locator('[data-inspector-rail-button="sessions"]').locator('visible=true').first()
      if (await icon.count()) {
        await icon.click()
        await page.locator('[data-sessions-tree]').locator('visible=true').first().waitFor({ timeout: 10_000 })
      } else {
        // A phone has no rail: its way in is the header's menu.
        await openChatMenu(page)
        const item = page.getByRole('menuitem', { name: 'Sessions' }).locator('visible=true').first()
        if (await item.count()) {
          await item.click()
          await page.locator('[data-sessions-tree]').locator('visible=true').first().waitFor({ timeout: 10_000 })
        } else await page.keyboard.press('Escape')
      }
      await page.waitForTimeout(600)
    },
  },
  {
    // The same chat with its bar hidden: the rail stays, with a dot for the session that is working.
    name: 'chat-rail-closed',
    viewports: ['desktop'],
    title: 'Chat with its context bar hidden, the rail still there',
    url: (f) => `/?session=${f.sessionTreeSession}`,
    ready: 'Which endpoint shape do you prefer',
    prepare: async (page) => {
      await page.locator('[data-inspector-rail-button="context"][aria-pressed="true"]').first().click()
      await page.locator('[data-chat-inspector]').first().waitFor({ state: 'detached', timeout: 10_000 })
      // Off the icon, so it is drawn at rest rather than hovered.
      await page.mouse.move(0, 0)
      await page.waitForTimeout(600)
    },
  },
  {
    // A message held behind a turn typed in the terminal: the bar says so, with the Stop that cancels it in reach.
    name: 'chat-rail-terminal-wait',
    viewports: ['desktop'],
    title: 'Chat waiting for a turn typed in the terminal',
    serviceWorkers: 'block',
    url: (f) => `/?session=${f.sessionTreeSession}`,
    ready: 'Which endpoint shape do you prefer',
    setup: async (page) => {
      await page.route(/\/api\/sessions\/[^/?]+(\?.*)?$/, async (route) => {
        if (route.request().method() !== 'GET') return route.fallback()
        const response = await route.fetch()
        await route.fulfill({ response, json: { ...(await response.json()), status: 'running', turnProgress: { waitingForTerminalTurn: true } } })
      })
    },
    prepare: async (page) => {
      const stop = page.getByTestId('terminal-wait-status').getByRole('button', { name: 'Stop' })
      await stop.waitFor({ timeout: 10_000 })
      await page.waitForTimeout(400)
      const past = await stop.evaluate((button) => {
        const bar = button.closest('[data-chat-inspector]')
        return Math.round(button.getBoundingClientRect().right - bar.getBoundingClientRect().right)
      })
      if (past > 0) throw new Error(`Stop runs ${past}px past the context bar`)
    },
  },
  {
    // Two panes, each too narrow for the bar beside the chat: a rail icon opens its view over the chat, against the rail.
    name: 'chat-rail-overlay',
    viewports: ['desktop'],
    title: 'Narrow pane, the session tree opened over the chat',
    url: (f) => `/?session=${f.sessionTreeSession}`,
    ready: 'Which endpoint shape do you prefer',
    prepare: async (page) => {
      await openBeside(page)
      await page.locator('[data-inspector-rail-button="sessions"]').locator('visible=true').first().click()
      await page.locator('[data-chat-inspector="overlay"] [data-sessions-tree]').first().waitFor({ timeout: 10_000 })
      await page.waitForTimeout(600)
    },
  },
  {
    // A new chat's employee picker. Needs the seeded org, or there is only the COO to pick.
    name: 'chat-new',
    title: 'New chat, agent picker',
    url: () => '/',
    ready: 'Delegation flow',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'New chat' }).first().click()
      await page.getByText('Who do you want to talk to?').waitFor({ timeout: 10_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // A phone's new chat with an employee picked: the header names who the chat will run as.
    name: 'chat-new-picked',
    viewports: ['narrow'],
    title: 'New chat, agent picked, phone',
    url: () => '/',
    ready: 'Delegation flow',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'New chat' }).first().click()
      await page.getByText('Who do you want to talk to?').waitFor({ timeout: 10_000 })
      await page.getByRole('option', { name: /Platform Developer/ }).click()
      await page.locator('[data-chat-mobile-employee]').filter({ hasText: 'Platform Developer' }).waitFor({ timeout: 10_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // A phone's new chat whose remembered selection has an effort level: the line above the composer names the
    // model and the effort together, before anything is sent.
    name: 'chat-new-effort',
    viewports: ['narrow'],
    title: 'New chat, model and effort on the context line, phone',
    url: () => '/',
    ready: 'Delegation flow',
    setup: async (page) => {
      await page.addInitScript(() => {
        localStorage.setItem('hundredfold-chat-new-session-selector', JSON.stringify({ engine: 'claude', model: 'sonnet', effortLevel: 'high' }))
      })
    },
    prepare: async (page) => {
      await page.getByRole('button', { name: 'New chat' }).first().click()
      await page.getByText('Who do you want to talk to?').waitFor({ timeout: 10_000 })
      await page.getByRole('button', { name: /Model and fallback/ }).waitFor({ timeout: 10_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // The same on a short viewport (a phone with its keyboard up, or turned on its side): the first rows
    // have to stay reachable by scrolling.
    name: 'chat-new-short',
    title: 'New chat, agent picker, short viewport',
    heights: { desktop: 420, narrow: 420 },
    url: () => '/',
    ready: 'Delegation flow',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'New chat' }).first().click()
      await page.getByText('Who do you want to talk to?').waitFor({ timeout: 10_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // The "Open chat" picker beside a chat, over a long list: it must stay bounded and scroll its own
    // virtualised rows, not grow to the height of the list (the sandbox has only a few chats, so pad it).
    name: 'chat-open-beside',
    viewports: ['desktop'],
    serviceWorkers: 'block',
    title: 'Open chat picker, long list',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    setup: async (page) => {
      await page.route(/\/api\/sessions$/, async (route) => {
        const response = await route.fetch()
        const body = await response.json()
        const base = body.sessions ?? []
        const padded = Array.from({ length: 120 }, (_, i) => ({ ...base[i % base.length], id: `pad-${i}`, sessionKey: `pad-${i}`, title: `Padded chat ${i + 1}` }))
        await route.fulfill({ response, json: { ...body, sessions: [...base, ...padded] } })
      })
    },
    prepare: async (page) => {
      await openChatMenu(page)
      await page.getByText('Open beside').first().click()
      await page.getByTestId('session-picker-search').waitFor({ timeout: 10_000 })
      await page.getByText('Padded chat 1', { exact: true }).first().waitFor({ timeout: 10_000 })
      await page.waitForTimeout(600)
      const scroll = page.getByTestId('session-picker-scroll')
      const { client, scrollHeight } = await scroll.evaluate((el) => ({ client: el.clientHeight, scrollHeight: el.scrollHeight }))
      // Bounded: a list that grows to its content has defeated the virtualiser.
      if (scrollHeight <= client || client > 900) throw new Error(`picker list is not a bounded scroller (client ${client}, scroll ${scrollHeight})`)
    },
  },
  {
    // The open chat's menu: the pane's on a wide window, the header's on a phone.
    name: 'chat-header-menu',
    title: 'Chat menu',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await openChatMenu(page)
      await page.getByText('Open beside').locator('visible=true').first().waitFor({ timeout: 5_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // A turn is running and two messages are parked: the queued bar must sit wholly above the composer,
    // with Send all now under the pointer. The sandbox has no engine, so the
    // session reports running and the queue is two parked rows.
    name: 'chat-queued',
    title: 'Chat with queued messages and a running turn',
    serviceWorkers: 'block',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    setup: async (page) => {
      await page.route(/\/api\/sessions\/[^/?]+(\?.*)?$/, async (route) => {
        if (route.request().method() !== 'GET') return route.fallback()
        const response = await route.fetch()
        await route.fulfill({ response, json: { ...(await response.json()), status: 'running' } })
      })
      await page.route(/\/api\/sessions\/[^/]+\/queue$/, async (route) => {
        if (route.request().method() !== 'GET') return route.fallback()
        const row = (n) => ({ id: `queued-${n}`, sessionId: 'sandbox', prompt: `Follow-up ${n}`, status: 'pending', position: n, createdAt: new Date().toISOString(), messageId: null })
        await route.fulfill({ json: [row(1), row(2)] })
      })
    },
    prepare: async (page) => {
      const bar = page.locator('[data-queued-bar]')
      await bar.waitFor({ timeout: 10_000 })
      await page.waitForTimeout(400)
      const problems = await page.evaluate(() => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right } }
        const barEl = document.querySelector('[data-queued-bar]')
        const composer = document.querySelector('[data-chat-composer]')
        const button = barEl.querySelector('button')
        const label = barEl.querySelector('span')
        const out = []
        const b = box(barEl)
        if (b.bottom > box(composer).top + 0.5) out.push(`the bar ends at ${b.bottom}, below the composer's top ${box(composer).top}`)
        const card = box(composer.querySelector('.composer-card'))
        out.push(.../** @type {['left' | 'right', string, Element][]} */ ([['left', 'the count', label], ['right', 'Send all now', button]])
          .filter(([side, , el]) => Math.abs(box(el)[side] - card[side]) > 0.5)
          .map(([side, name, el]) => `the ${side} edge of ${name} is at ${box(el)[side]}, the composer card's at ${card[side]}`))
        for (const [name, el] of /** @type {[string, Element][]} */ ([['Send all now', button], ['the count', label]])) {
          const r = box(el)
          const cy = (r.top + r.bottom) / 2
          for (const [x, y] of [[r.left + (r.right - r.left) / 4, cy], [(r.left + r.right) / 2, r.top + 4], [(r.left + r.right) / 2, r.bottom - 4], [r.right - (r.right - r.left) / 4, cy]]) {
            const hit = document.elementFromPoint(x, y)
            if (hit !== el && !el.contains(hit)) { out.push(`${name} is covered at ${Math.round(x)},${Math.round(y)} by ${hit?.tagName.toLowerCase()}`); break }
          }
          if (r.right > window.innerWidth + 0.5 || r.left < -0.5) out.push(`${name} runs off the screen`)
        }
        return out
      })
      if (problems.length) throw new Error(`queued bar: ${problems.join('; ')}`)
      await page.getByRole('button', { name: 'Send all now' }).click({ trial: true, timeout: 3_000 })
    },
  },
]
