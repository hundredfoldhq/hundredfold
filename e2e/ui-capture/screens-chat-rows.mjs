// Every kind of row a transcript draws beside plain messages, in windows tall enough to hold them all: the gateway's
// notices, the receipts of Todos and workflows, and a turn's tools, thinking and files. The chats are seed-chat-rows.mjs.

/** Presses every closed disclosure the locator finds, one at a time: pressing one can add another. */
async function openAll(page, selector, limit = 12) {
  for (let i = 0; i < limit; i += 1) {
    const closed = page.locator(`:is(${selector})[aria-expanded="false"]`).locator('visible=true').first()
    if (!(await closed.count())) return
    await closed.click()
  }
}

const settle = (page) => page.waitForTimeout(500)
const tall = (desktop, narrow) => ({ heights: { desktop, narrow } })

export const CHAT_ROW_SCREENS = [
  {
    name: 'chat-rows-notices',
    title: 'Chat notices: a mention, a comment, settled children, reminders, a fallback',
    url: (f) => `/?session=${f.chatNoticesSession}`,
    ready: 'Auto-compacted this session',
    prepare: settle,
    ...tall(1450, 1700),
  },
  {
    name: 'chat-rows-receipts',
    title: 'Chat receipts: Todos in each state, a workflow run, a work breakdown',
    url: (f) => `/?session=${f.chatReceiptsSession}`,
    ready: 'Prepare the release',
    prepare: settle,
    ...tall(1500, 1700),
  },
  {
    name: 'chat-rows-receipts-open',
    title: 'Chat receipts, details open',
    url: (f) => `/?session=${f.chatReceiptsSession}`,
    ready: 'Prepare the release',
    prepare: async (page) => {
      for (const name of [/^Preview Investigate slow/, /^Preview Release candidate/]) await page.getByRole('button', { name }).first().click()
      await page.getByRole('button', { name: /^Show \d+ more/ }).first().click()
      await settle(page)
    },
    ...tall(1800, 2100),
  },
  {
    name: 'chat-rows-work',
    title: 'Chat work: a settled turn and one that is not, everything closed',
    url: (f) => `/?session=${f.chatWorkSession}`,
    ready: 'What I found',
    prepare: settle,
    ...tall(1350, 1550),
  },
  {
    name: 'chat-rows-work-open',
    title: 'Chat work, opened: the fold, thinking, tools and a failed call',
    url: (f) => `/?session=${f.chatWorkSession}`,
    ready: 'What I found',
    prepare: async (page) => {
      await openAll(page, '[data-fold-summary]')
      await openAll(page, '[data-thinking-row] button')
      await openAll(page, '[data-tool-group-toggle], .assistant-msg-row > button.rounded-full')
      await openAll(page, '.assistant-transcript button')
      await page.getByRole('button', { name: /^Show \d+ more/ }).first().click()
      await page.getByRole('button', { name: /^Show the Bash call.*Failed$/ }).first().click()
      await page.getByRole('button', { name: /^Show the Edit call/ }).last().click()
      await settle(page)
    },
    ...tall(2300, 2700),
  },
  {
    name: 'chat-rows-composer',
    title: 'Chat composer with files waiting to be sent',
    url: (f) => `/?session=${f.chatSession}`,
    ready: 'Add a step for the changelog',
    prepare: async (page) => {
      await page.locator('[data-chat-composer] input[type="file"]').first().setInputFiles([
        { name: 'release-notes-first-draft.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes') },
        { name: 'timings.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b') },
      ])
      await page.getByRole('button', { name: 'Remove attachment' }).first().waitFor({ timeout: 10_000 })
      await settle(page)
    },
  },
]
