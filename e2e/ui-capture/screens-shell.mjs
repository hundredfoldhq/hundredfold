// The workspace's chrome beyond the chat screens: the consoles list and a console, global search, the shortcut
// overlay and the phone's More sheet. screens.mjs spreads them into SCREENS.
//
// A console runs a real shell on the sandbox's own host, so its setup names the host and the console generically
// (the capture fails on anything that places the machine) and gives the shell a bare prompt.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PLAN_READY = 'Add a step for the changelog'
const CONSOLE_TITLE = 'Release build'

// capture.mjs runs as `capture.mjs <sandbox-home> <base-url> …`; the sandbox gateway's HOME is the directory above.
const [sandboxHome, baseUrl] = process.argv.slice(2)

function readToken() {
  return JSON.parse(fs.readFileSync(path.join(sandboxHome, 'gateway.json'), 'utf8')).token
}

/** One console in the sandbox, created on first use and reused after, under a generic title and a bare prompt. */
async function ensureConsole(page) {
  const headers = { authorization: `Bearer ${readToken()}` }
  fs.writeFileSync(path.join(path.dirname(sandboxHome), '.bash_profile'), "PS1='$ '\n")
  const sessions = await (await page.request.get(`${baseUrl}/api/sessions`, { headers })).json()
  const list = Array.isArray(sessions) ? sessions : sessions.sessions ?? []
  let terminal = list.find((s) => s.engine === 'terminal' && !s.archivedAt)
  if (!terminal) terminal = await (await page.request.post(`${baseUrl}/api/terminals`, { headers, data: { hostId: 'local' } })).json()
  if (terminal.title !== CONSOLE_TITLE) await page.request.put(`${baseUrl}/api/sessions/${terminal.id}`, { headers, data: { title: CONSOLE_TITLE } })
  return terminal.id
}

/** A console names the machine it runs on (the host list, the console's own details): every API answer shows it as
 *  "This machine" in the capture. */
async function genericHost(page) {
  const host = os.hostname()
  await page.route('**/api/**', async (route) => {
    const response = await route.fetch()
    if (!(response.headers()['content-type'] ?? '').includes('application/json')) return route.fulfill({ response })
    const text = await response.text()
    await route.fulfill({ response, body: host.length >= 4 ? text.split(host).join('This machine') : text })
  })
}

async function consoleSetup(page) {
  await ensureConsole(page)
  await genericHost(page)
}

async function openConsolesSection(page) {
  await page.getByRole('link', { name: 'Consoles' }).or(page.getByRole('button', { name: 'Consoles' })).locator('visible=true').first().click()
  await page.getByRole('complementary', { name: 'Consoles' }).waitFor({ timeout: 10_000 })
  await page.waitForTimeout(500)
}

async function openConsole(page) {
  await page.getByText(CONSOLE_TITLE, { exact: true }).locator('visible=true').first().click()
  await page.waitForTimeout(1_500)
}

async function focusTerminalWithOutput(page) {
  await openConsole(page)
  const terminal = page.locator('[data-cli-terminal]')
  await terminal.waitFor({ timeout: 10_000 })
  await terminal.click()
  await page.keyboard.type("clear; printf 'first row\\nsecond row\\nthird row\\n'\n", { delay: 5 })
  await page.waitForFunction(() => {
    const text = document.querySelector('.xterm-rows')?.textContent ?? ''
    return text.includes('first row') && text.includes('third row')
  }, null, { timeout: 10_000 })
  await page.waitForTimeout(600)
}

export const SHELL_SCREENS = [
  {
    // Desktop: the rail's Consoles, the consoles list beside the work area, a console open in its tab.
    name: 'consoles',
    viewports: ['desktop'],
    title: 'Consoles: the list and a console',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    setup: consoleSetup,
    serviceWorkers: 'block',
    prepare: async (page) => {
      await openConsolesSection(page)
      await openConsole(page)
    },
  },
  {
    // Desktop: a console focused with a few lines of output, so the interactive
    // terminal's focus outline and its top edge are photographed.
    name: 'console-terminal',
    viewports: ['desktop'],
    title: 'Terminal: focused with output',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    setup: consoleSetup,
    serviceWorkers: 'block',
    prepare: async (page) => {
      await openConsolesSection(page)
      await focusTerminalWithOutput(page)
    },
  },
  {
    // Phone: the full-screen console focused with output, under its header.
    name: 'console-terminal-phone',
    viewports: ['narrow'],
    title: 'Terminal: focused with output, phone',
    url: () => '/more',
    ready: 'Consoles',
    setup: consoleSetup,
    serviceWorkers: 'block',
    prepare: async (page) => {
      await page.getByRole('link', { name: 'Consoles' }).click()
      await page.getByRole('complementary', { name: 'Consoles' }).waitFor({ timeout: 10_000 })
      await focusTerminalWithOutput(page)
    },
  },
  {
    // Phone: More, then Consoles: the consoles list in the list view, the bottom bar under it.
    name: 'consoles-phone-list',
    viewports: ['narrow'],
    title: 'Consoles list, phone',
    url: () => '/more',
    ready: 'Consoles',
    setup: consoleSetup,
    serviceWorkers: 'block',
    prepare: async (page) => {
      await page.getByRole('link', { name: 'Consoles' }).click()
      await page.getByRole('complementary', { name: 'Consoles' }).waitFor({ timeout: 10_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // Phone: a console in front, under its "‹ Consoles" back.
    name: 'consoles-phone',
    viewports: ['narrow'],
    title: 'Console, phone',
    url: () => '/more',
    ready: 'Consoles',
    setup: consoleSetup,
    serviceWorkers: 'block',
    prepare: async (page) => {
      await page.getByRole('link', { name: 'Consoles' }).click()
      await page.getByRole('complementary', { name: 'Consoles' }).waitFor({ timeout: 10_000 })
      await openConsole(page)
    },
  },
  {
    // Phone: a console's context line above its command line, pressed: the console's details as a sheet (the
    // desktop shows them as the column beside the terminal, in the plain `consoles` screen).
    name: 'consoles-phone-sheet',
    viewports: ['narrow'],
    title: 'Console context sheet, phone',
    url: () => '/more',
    ready: 'Consoles',
    setup: consoleSetup,
    serviceWorkers: 'block',
    prepare: async (page) => {
      await page.getByRole('link', { name: 'Consoles' }).click()
      await page.getByRole('complementary', { name: 'Consoles' }).waitFor({ timeout: 10_000 })
      await openConsole(page)
      await page.locator('[data-inspector-context-line]').locator('visible=true').first().click()
      await page.getByRole('dialog', { name: 'Context' }).waitFor({ timeout: 5_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // Global search over the chat: the command and results with the preview beside them.
    name: 'global-search',
    title: 'Global search',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await page.keyboard.press('ControlOrMeta+k')
      const field = page.getByRole('combobox').or(page.getByRole('textbox', { name: /^Search/ })).locator('visible=true').first()
      await field.waitFor({ timeout: 10_000 })
      await field.fill('release')
      await page.waitForTimeout(1_000)
    },
  },
  {
    // Global search showing the page-result label for /limits ("Limits" before, "Engines" after).
    name: 'global-search-engines',
    title: 'Global search: Engines',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await page.keyboard.press('ControlOrMeta+k')
      const field = page.getByRole('combobox').or(page.getByRole('textbox', { name: /^Search/ })).locator('visible=true').first()
      await field.waitFor({ timeout: 10_000 })
      await field.fill('limits')
      await page.getByText(/^(Limits|Engines)$/).first().waitFor({ timeout: 10_000 })
      await page.waitForTimeout(800)
    },
  },
  {
    // The keyboard shortcut overlay.
    name: 'shortcut-overlay',
    viewports: ['desktop'],
    title: 'Keyboard shortcuts',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      // The shortcut is ignored while a field has the keyboard: take it off the composer first.
      await page.evaluate(() => /** @type {HTMLElement | null} */ (document.activeElement)?.blur())
      await page.keyboard.press('?')
      await page.getByRole('complementary', { name: 'Keyboard shortcuts' }).waitFor({ timeout: 10_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    // The phone's More sheet, workspaces included.
    name: 'more-phone',
    viewports: ['narrow'],
    title: 'More, phone',
    url: () => '/more',
    ready: 'Appearance',
  },
]
