import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
// The pages live outside site/, so bare imports from them (vue) would not find site's node_modules.
const vueDir = path.dirname(createRequire(import.meta.url).resolve('vue/package.json'))

const REPO = 'https://github.com/hundredfoldhq/hundredfold'
const RAW = 'https://raw.githubusercontent.com/hundredfoldhq/hundredfold/main'

// Served from https://hundredfoldhq.github.io/hundredfold/ today. A custom domain
// serves from the root, so set SITE_BASE=/ for that build (and add the domain in Settings > Pages).
const base = normaliseBase(process.env.SITE_BASE || '/hundredfold/')
// Link previews need a full address for their picture.
const origin = process.env.SITE_ORIGIN || 'https://hundredfoldhq.github.io'

function normaliseBase(value: string): string {
  const trimmed = value.replace(/^\/+|\/+$/g, '')
  return trimmed ? `/${trimmed}/` : '/'
}

/**
 * Pages in docs/ that are working notes, contributor notes (`internals/`),
 * internal design or operator-only runbooks rather than user documentation. They are not
 * built; links to them from published pages point at the file on GitHub.
 */
const EXCLUDED_DOC_DIRS = ['plans', 'qa', 'superpowers', 'design', 'adr', 'research', 'internals']

function listExcluded(): string[] {
  const excluded: string[] = []
  for (const entry of fs.readdirSync(repoRoot, { withFileTypes: true })) {
    if (entry.name === 'docs' || entry.name === 'site') continue
    excluded.push(entry.isDirectory() ? `${entry.name}/**` : entry.name)
  }
  for (const dir of EXCLUDED_DOC_DIRS) excluded.push(`docs/${dir}/**`)
  // Everything under site/ except the landing page.
  excluded.push('site/node_modules/**', 'site/.sst/**', 'site/public/**', 'site/README.md')
  return excluded
}

const publishedPages = new Set<string>(['site/index.md'])
for (const file of fs.readdirSync(path.join(repoRoot, 'docs'))) {
  if (file.endsWith('.md')) publishedPages.add(`docs/${file}`)
}

const srcRoot = repoRoot
const originalOf = new Map<string, string>()

function listRewrites(): Record<string, string> {
  const rewrites: Record<string, string> = { 'site/index.md': 'index.md' }
  for (const page of publishedPages) {
    if (page.startsWith('docs/')) rewrites[page] = page.slice('docs/'.length)
  }
  for (const [from, to] of Object.entries(rewrites)) originalOf.set(to, from)
  return rewrites
}

/**
 * The docs are written for GitHub, so they link to repo files (`../NOTICE`,
 * `packages/...`) and to docs that this site does not publish. Rather than
 * editing them, send every such link to the file on GitHub; links between
 * published pages stay local and are checked by the build. Raw HTML images
 * (`<img src="assets/...">`) are pointed at the same repo.
 */
function repoLinks(md: MarkdownIt) {
  md.core.ruler.push('repo-links', (state) => {
    const served = (state.env as { path?: string }).path
    if (!served) return
    // env.path is the rewritten location; relative links resolve from the real file.
    const original = originalOf.get(path.relative(srcRoot, served).split(path.sep).join('/'))
    if (!original) return
    const sourceDir = path.dirname(path.join(repoRoot, original))
    if (original !== 'site/index.md') wrapVPre(state)
    for (const block of state.tokens) {
      for (const token of block.children ?? [block]) {
        if (token.type === 'link_open') {
          const href = token.attrGet('href')
          const target = href && resolveRepoTarget(sourceDir, href)
          if (target) token.attrSet('href', target)
        } else if (token.type === 'html_block' || token.type === 'html_inline') {
          token.content = token.content.replace(/(\ssrc=")(?!https?:|\/|data:)([^"]+)"/g, (_m, attr: string, src: string) => {
            const abs = path.resolve(sourceDir, src)
            return `${attr}${RAW}/${path.relative(repoRoot, abs).split(path.sep).join('/')}"`
          })
        }
      }
    }
  })
}

/**
 * The docs show template syntax such as `{{ todo.title }}` in prose. Vue would
 * evaluate it, so published docs render with `v-pre`; only the landing page uses components.
 */
function wrapVPre(state: { tokens: Token[]; Token: new (type: string, tag: string, nesting: number) => Token }) {
  const open = new state.Token('html_block', '', 0)
  open.content = '<div v-pre>\n'
  const close = new state.Token('html_block', '', 0)
  close.content = '</div>\n'
  state.tokens.unshift(open)
  state.tokens.push(close)
}

const HTML_TAGS = new Set(
  'a abbr b big blockquote br caption center code col colgroup dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre q s samp small source span strike strong sub summary sup table tbody td tfoot th thead tr u ul video'.split(' '),
)

/**
 * GitHub shows `<host>` or `(<email>)` in prose as text; Vue would try to mount
 * it as a component. Turn any inline tag that is not real HTML back into text.
 */
function literalPlaceholders(md: MarkdownIt) {
  md.core.ruler.push('literal-placeholders', (state) => {
    for (const block of state.tokens) {
      if (block.type === 'html_block') {
        const name = /^\s*<\/?([A-Za-z][\w:-]*)/.exec(block.content)?.[1]?.toLowerCase()
        if (name && !HTML_TAGS.has(name)) block.content = `<p>${md.utils.escapeHtml(block.content.trim())}</p>\n`
      }
      for (const token of block.children ?? []) {
        if (token.type !== 'html_inline') continue
        const name = /^<\/?([A-Za-z][\w:-]*)/.exec(token.content)?.[1]?.toLowerCase()
        if (name && !HTML_TAGS.has(name)) token.type = 'text'
      }
    }
  })
}

function resolveRepoTarget(sourceDir: string, href: string): string | undefined {
  if (/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) return undefined
  const [file, hash] = href.split('#')
  const abs = path.resolve(sourceDir, decodeURI(file))
  const rel = path.relative(repoRoot, abs).split(path.sep).join('/')
  if (rel.startsWith('..')) return undefined
  // Served paths differ from repo paths (docs/cron.md is /cron), so link by route.
  if (publishedPages.has(rel)) return `/${rewrites[rel].replace(/(^|\/)index\.md$|\.md$/, '')}${hash ? `#${hash}` : ''}`
  const isDir = fs.existsSync(abs) && fs.statSync(abs).isDirectory()
  return `${REPO}/${isDir ? 'tree' : 'blob'}/main/${rel}${hash ? `#${hash}` : ''}`
}

const rewrites = listRewrites()

export default defineConfig({
  title: 'Hundredfold',
  description: 'Run your AI agents as a company.',
  lang: 'en',
  base,
  srcDir: '..',
  srcExclude: listExcluded(),
  rewrites: rewrites,
  cleanUrls: true,
  // Local addresses in the quickstart are for the reader's own machine, not pages of this site.
  ignoreDeadLinks: [/^https?:\/\/localhost(:\d+)?/],
  lastUpdated: false,
  transformHead: ({ page }) => (page === 'index.md' ? [['meta', { property: 'og:image', content: `${origin}${base}share.jpg` }]] : []),
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }],
    ['meta', { name: 'theme-color', content: '#0A1233' }],
  ],
  markdown: {
    config: (md) => {
      repoLinks(md)
      literalPlaceholders(md)
    },
  },
  vite: {
    resolve: { alias: [{ find: /^vue\/server-renderer$/, replacement: path.join(vueDir, 'server-renderer') }, { find: /^vue$/, replacement: vueDir }] },
    publicDir: path.resolve(here, '../public'),
    server: { fs: { allow: [repoRoot] } },
  },
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'Hundredfold',
    nav: [
      { text: 'Docs', link: '/introduction' },
      { text: 'GitHub', link: REPO },
    ],
    socialLinks: [{ icon: 'github', link: REPO }],
    search: { provider: 'local' },
    outline: { level: [2, 3] },
    sidebar: [
      {
        text: 'Start here',
        collapsed: false,
        items: [
          { text: 'What Hundredfold is', link: '/introduction' },
          { text: 'Install and first run', link: '/install' },
          { text: 'The software team', link: '/software-team' },
          { text: 'Run it in Docker', link: '/docker' },
          { text: 'Upgrade', link: '/upgrading' },
        ],
      },
      {
        text: 'Your agents',
        collapsed: false,
        items: [
          { text: 'Agents', link: '/agents' },
          { text: 'Delegation', link: '/delegation' },
          { text: 'Departments', link: '/departments' },
          { text: 'Skills', link: '/skills' },
          { text: 'Notes', link: '/notes' },
          { text: 'Memory', link: '/memory' },
          { text: 'Detach a chat', link: '/session-detach' },
        ],
      },
      {
        text: 'Todos',
        collapsed: false,
        items: [
          { text: 'Todos', link: '/todos' },
          { text: 'The Todo page', link: '/todo-page' },
          { text: 'Projects', link: '/projects' },
          { text: 'What needs you', link: '/needs-you' },
          { text: 'Board filters', link: '/todo-board-filters' },
          { text: 'Auto-Dispatch', link: '/auto-dispatch' },
          { text: 'Board hooks', link: '/board-hooks' },
          { text: 'Stalled work', link: '/stalled-work' },
        ],
      },
      {
        text: 'Calendar',
        collapsed: true,
        items: [
          { text: 'Turn it on and look around', link: '/calendar' },
          { text: 'Plan your week', link: '/calendar-planning' },
          { text: 'Deadlines', link: '/calendar-deadlines' },
          { text: 'Repeating Todos', link: '/calendar-repeating' },
          { text: 'Block time and days off', link: '/calendar-time-off' },
          { text: 'The scheduler', link: '/calendar-scheduler' },
          { text: 'Agents and your calendar', link: '/calendar-agents' },
          { text: 'Google Calendar', link: '/calendar-google' },
          { text: 'Notifications', link: '/calendar-notifications' },
          { text: 'Settings', link: '/calendar-settings' },
          { text: 'Privacy', link: '/calendar-privacy' },
        ],
      },
      {
        text: 'Chat and workspace',
        collapsed: true,
        items: [
          { text: 'Chats', link: '/chats' },
          { text: 'The workspace', link: '/workspace' },
          { text: 'Search and the command palette', link: '/search' },
          { text: 'Keyboard shortcuts', link: '/keyboard-shortcuts' },
          { text: 'View files', link: '/files' },
          { text: 'The CLI view', link: '/cli-terminal' },
          { text: 'Terminals', link: '/terminals' },
          { text: 'Tool calls and thinking', link: '/chat-tool-detail' },
          { text: 'What the chat dots mean', link: '/session-statuses' },
          { text: 'Appearance and branding', link: '/appearance' },
        ],
      },
      {
        text: 'Voice',
        collapsed: true,
        items: [
          { text: 'Voice mode', link: '/voice' },
          { text: 'Set up voice mode', link: '/voice-setup' },
          { text: 'Read messages aloud', link: '/read-aloud' },
        ],
      },
      {
        text: 'Custom apps',
        collapsed: false,
        items: [
          { text: 'Custom apps', link: '/apps' },
          { text: 'App reference', link: '/apps-reference' },
        ],
      },
      {
        text: 'Engines and accounts',
        collapsed: true,
        items: [
          { text: 'Engines', link: '/engines' },
          { text: 'Accounts', link: '/accounts' },
          { text: 'Engine sign-ins', link: '/engine-logins' },
          { text: 'Claude sign-in on a server', link: '/claude-auth' },
          { text: 'Usage limits', link: '/usage-limits' },
          { text: 'Fallback chains', link: '/fallback-chains' },
          { text: 'Fallback for one chat', link: '/session-fallback-mode' },
          { text: 'Account boost', link: '/account-boost' },
          { text: 'Compacting long chats', link: '/auto-compaction' },
          { text: 'Engine subagents', link: '/native-subagents' },
          { text: 'opencode', link: '/engines-opencode' },
          { text: 'Upgrade to OpenCode 2', link: '/opencode-2-upgrade' },
          { text: 'Muse Code', link: '/engines-musecode' },
          { text: 'Hermes', link: '/engines-hermes' },
        ],
      },
      {
        text: 'Usage and cost',
        collapsed: true,
        items: [
          { text: 'Statistics', link: '/statistics' },
          { text: 'Spending caps', link: '/spending-caps' },
        ],
      },
      {
        text: 'Automation',
        collapsed: true,
        items: [
          { text: 'Cron jobs', link: '/cron' },
          { text: 'Heartbeats', link: '/heartbeats' },
          { text: 'Alerts', link: '/alerts' },
        ],
      },
      {
        text: 'Connections',
        collapsed: true,
        items: [
          { text: 'Connectors', link: '/connectors' },
          { text: 'Slack', link: '/connector-slack' },
          { text: 'Discord', link: '/connector-discord' },
          { text: 'Telegram', link: '/connector-telegram' },
          { text: 'WhatsApp', link: '/connector-whatsapp' },
          { text: 'Company tools', link: '/mcp' },
          { text: 'Extra tools for agents', link: '/mcp-servers' },
          { text: 'Use Hundredfold from Claude', link: '/remote-mcp' },
        ],
      },
      {
        text: 'People and access',
        collapsed: true,
        items: [
          { text: 'People', link: '/people' },
          { text: 'Private boards', link: '/private-boards' },
          { text: 'Sign-in', link: '/sign-in' },
          { text: 'Security', link: '/security' },
        ],
      },
      {
        text: 'Running it',
        collapsed: true,
        items: [
          { text: 'Run an agent on another machine', link: '/remote-execution' },
          { text: 'Work grants', link: '/work-grants' },
          { text: 'Desktop and phone apps', link: '/desktop-and-mobile' },
          { text: 'Behind a proxy or tunnel', link: '/behind-a-proxy' },
          { text: 'Several instances', link: '/instances' },
          { text: 'Backups', link: '/backups' },
          { text: 'Logs and troubleshooting', link: '/logs' },
        ],
      },
      {
        text: 'Reference',
        collapsed: true,
        items: [
          { text: 'Configuration', link: '/configuration' },
          { text: 'Command line', link: '/cli' },
        ],
      },
      {
        text: 'Compared with other tools',
        collapsed: true,
        items: [
          { text: 'How Hundredfold compares', link: '/compare' },
          { text: 'Paperclip', link: '/compare-paperclip' },
          { text: 'Multica', link: '/compare-multica' },
          { text: 'Orca', link: '/compare-orca' },
          { text: 'T3 Code', link: '/compare-t3-code' },
          { text: 'Orchestrator.inc', link: '/compare-orchestrator-inc' },
          { text: 'OpenClaw', link: '/compare-openclaw' },
          { text: 'Hermes Agent', link: '/compare-hermes-agent' },
          { text: 'Claude Code agent teams', link: '/compare-claude-code-agent-teams' },
        ],
      },
    ],
    footer: {
      message: 'A fork of an MIT-licensed project; see <a href="https://github.com/hundredfoldhq/hundredfold/blob/main/NOTICE">NOTICE</a> for the credit.',
    },
  },
})
