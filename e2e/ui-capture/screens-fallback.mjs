// The inspector's Model section in each state of a session's fallback chain. The chain is written into the session's
// and the inspector's answers on their way to the page, so the screens do not depend on which engines the capturing
// host has installed, and a build from before the list draws the same chain its own way.
/** @param {Record<string, unknown>} [extra] @returns {Record<string, any>} */
const link = (engine, model, extra) => ({ engine, model, key: `${engine}||${model}`, account: engine, label: `${engine} · ${model}`, origin: 'config', ...extra })

// The seeded chat's own model.
const OWN = link('claude', 'opus')
const CHAIN = [
  link('opencode', 'plan-a/mimo-v2.6-pro'),
  link('opencode', 'plan-b/mimo-v2.6-pro'),
  link('opencode', 'openrouter/deepseek/deepseek-v4.1-flash-preview'),
  link('codex', 'gpt-5.5'),
]
const EMPLOYEE = { source: 'employee', id: 'reviewer' }

const BASE = { source: 'employee', origin: EMPLOYEE, own: OWN, links: CHAIN, position: 0, mode: 'fallback' }

/** @param {Partial<typeof BASE>} [state] */
function viewOf(state) {
  const { source, origin, own, links, position, mode } = { ...BASE, ...state }
  const next = links[position]
  return {
    mode, modeSource: 'default', targetSource: source === 'session' ? 'session' : 'config', allowedEngines: ['claude', 'codex', 'opencode'], childSessions: 0,
    target: next ? { engine: next.engine, model: next.model, label: next.model } : null,
    chain: { source, origin, links: [own, ...links], position, servedBy: null, next: next ? next.key : null, hops: [] },
  }
}

function withFallback(view) {
  return async (page) => {
    await page.route(/\/api\/sessions\/[^/?]+(\/inspector)?(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      const body = await response.json().catch(() => null)
      if (!body) return route.fulfill({ response })
      const { links, position } = view.chain
      const json = route.request().url().includes('/inspector')
        ? { ...body, engine: { ...body.engine, fallback: links.length > 1 ? { active: position > 0, chain: links.slice(1).map((l) => l.label) } : null } }
        : { ...body, employee: 'reviewer', engine: links[position].engine, model: links[position].model, fallback: view }
      return route.fulfill({ response, json })
    })
  }
}

async function showInspector(page) {
  const line = page.locator('[data-inspector-context-line]').locator('visible=true').first()
  if (await line.count()) await line.click()
  await page.locator('[data-inspector-section="model"]').locator('visible=true').first().waitFor({ timeout: 10_000 })
  await page.waitForTimeout(600)
}

const screen = (name, title, view) => ({
  name: `chat-fallback-${name}`,
  title,
  url: (f) => `/?session=${f.chatSession}`,
  ready: 'Add a step for the changelog',
  setup: withFallback(view),
  serviceWorkers: 'block',
  prepare: showInspector,
})

export const FALLBACK_SCREENS = [
  screen('chain', 'Inspector, a chain of four fallbacks', viewOf()),
  screen('serving', 'Inspector, on the second fallback', viewOf({ position: 2, own: link('claude', 'opus', { health: { state: 'exhausted' } }) })),
  screen('override', 'Inspector, a fallback model for this chat only', viewOf({ source: 'session', links: [CHAIN[3]] })),
  screen('none', 'Inspector, no fallback chain', viewOf({ source: 'engine', origin: { source: 'engine', id: 'claude' }, links: [] })),
  screen('auto-resume', 'Inspector, auto-resume over a chain', viewOf({ mode: 'auto-resume' })),
]
