// Fills the demo instance, all through the gateway's own files, routes and command line.
//
//   node seed.mjs config  <home> <repo> <claude-bin> <speech-url>   before the gateway starts
//   node seed.mjs day     <home> <repo> <base-url>                  in the morning: the board, the chats, the calendar
//   node seed.mjs kitchen <home> <repo> <base-url>                  at dinner time, once it is healthy
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { clientFor, operatorHeaders } from '../ui-capture/calendar/client.mjs'
import { AGENTS, COMPANY, DEPARTMENTS, DINNER_ASK, FREEZER, FREEZER_ASK, HELLO } from './company.mjs'
import { answered, chat, moveBack, remember, seedDay } from './seed-day.mjs'

const SIGNED_IN = '{"claudeAiOauth":{"accessToken":"stand-in"}}'
const [mode, home, repo, third, fourth] = process.argv.slice(2)

function writeOrg() {
  const org = path.join(home, 'org')
  fs.rmSync(path.join(org, 'general'), { recursive: true, force: true })
  for (const d of DEPARTMENTS) {
    fs.mkdirSync(path.join(org, d.slug), { recursive: true })
    fs.writeFileSync(path.join(org, d.slug, 'department.yaml'), `name: ${d.slug}\ndisplayName: ${d.name}\ndescription: ${d.description}\n`)
  }
  for (const a of AGENTS) {
    fs.writeFileSync(path.join(org, a.department, `${a.name}.yaml`), [
      `name: ${a.name}`, `displayName: ${a.display}`, `department: ${a.department}`, `rank: ${a.rank}`,
      `engine: ${a.engine ?? 'claude'}`, `model: ${a.model}`, ...(a.emoji ? [`emoji: ${a.emoji}`] : []), ...(a.reportsTo ? [`reportsTo: ${a.reportsTo}`] : []), ...(a.account ? [`claudeConfigDir: ${path.join(path.dirname(home), `.claude-${a.account}`)}`] : []), 'persona: |', `  ${a.persona}`, '',
    ].join('\n'))
  }
}

/** The shop's own folder, a real repository with real tests: what the agents and the terminal work in. */
function writeShop() {
  const shop = path.join(path.dirname(home), 'shop')
  fs.cpSync(path.join(import.meta.dirname, 'shop'), shop, { recursive: true })
  const env = { ...process.env, HOME: path.dirname(home), GIT_AUTHOR_NAME: 'Forge', GIT_AUTHOR_EMAIL: 'forge@example.com', GIT_COMMITTER_NAME: 'Forge', GIT_COMMITTER_EMAIL: 'forge@example.com' }
  const git = (...args) => execFileSync('git', args, { cwd: shop, env, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  for (const message of ['Size recipe photos to the screen', 'Let a password reset link be opened twice']) git('commit', '-q', '--allow-empty', '-m', message)
  git('add', '.')
  git('commit', '-q', '-m', 'Skip a week: the rules and their tests')
  fs.writeFileSync(path.join(path.dirname(home), '.hushlogin'), '')
  // A prompt with the folder and nothing about the machine.
  fs.writeFileSync(path.join(path.dirname(home), '.bash_profile'), "PS1='\\[\\e[36m\\]\\w\\[\\e[0m\\] $ '\ncd ~/shop\n")
}

/** A second Claude account beside the default one, and what it falls back to: the default, and then another engine. */
function accounts() {
  const configDir = path.join(path.dirname(home), '.claude-studio')
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(path.join(configDir, '.credentials.json'), SIGNED_IN)
  return { studio: { configDir, fallback: [{ engine: 'claude', model: 'opus' }, { engine: 'codex', model: 'gpt-5.5' }] } }
}

async function config(claudeBin, speechUrl) {
  const { patchConfigFile } = await import(pathToFileURL(path.join(repo, 'packages/hundredfold/dist/src/shared/config-document.js')).href)
  const stt = { provider: 'openai', apiKey: '${DEMO_SPEECH_KEY}' } // sent to the stand-in: see preload.mjs
  const tts = { provider: 'openai-compatible', baseUrl: speechUrl }
  patchConfigFile(path.join(home, 'config.yaml'), [
    { path: ['portal', 'companyName'], value: COMPANY },
    { path: ['portal', 'portalName'], value: 'Atlas' },
    { path: ['engines', 'claude', 'bin'], value: claudeBin },
    { path: ['engines', 'claude', 'accounts'], value: accounts() },
    { path: ['calendar'], value: { enabled: true, timeZone: 'Europe/London', maxRunsPerUserPerDay: 1 } },
    { path: ['voice'], value: { enabled: true, stt, tts, vad: { silenceMs: 500 } } },
  ])
  fs.writeFileSync(path.join(home, '.claude-sandbox', '.credentials.json'), SIGNED_IN)
  fs.mkdirSync(path.join(path.dirname(home), '.codex'), { recursive: true })
  fs.writeFileSync(path.join(path.dirname(home), '.codex', 'auth.json'), '{"auth_mode":"chatgpt","tokens":{"access_token":"stand-in"}}')
  writeOrg()
  writeShop()
  fs.cpSync(path.join(repo, 'examples/apps/meal-prep'), path.join(home, 'apps/meal-prep'), { recursive: true })
}

async function kitchen(call) {
  await call('POST', '/api/apps/meal-prep/enabled', { enabled: true }).catch((err) => { throw new Error(`Meal prep did not turn on: ${err.message}`) })
  await call('DELETE', '/api/apps/meal-prep/data')
  for (const { meal, ...entry } of FREEZER) await call('POST', '/api/apps/meal-prep/shared/freezer', { op: 'mapSet', mapKey: meal, value: entry })
  const id = await chat(call, 'chef-kitchen', HELLO)
  for (const [i, message] of [FREEZER_ASK, DINNER_ASK].entries()) {
    await call('POST', `/api/sessions/${id}/message`, { message })
    await answered(call, id, i + 2)
  }
  await call('PUT', `/api/sessions/${id}`, { title: 'Dinner with Chef' })
  moveBack({ home, repo }, [[id, 25]]) // dinner was planned before the chicken was due in
  remember(home, { kitchenChat: id })
}

if (mode === 'config') await config(third, fourth)
else if (mode === 'day') await seedDay({ home, repo, baseUrl: third })
else if (mode === 'kitchen') await kitchen(clientFor(third, operatorHeaders(home)))
else throw new Error('usage: seed.mjs config|day|kitchen <home> <repo> ...')
