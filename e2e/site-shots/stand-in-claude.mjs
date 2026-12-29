// Stand-in for the Claude Code command line in the demo instance: no model and no account. The gateway drives it through
// its terminal and hooks as it drives the real one. What it says comes from the script in company.mjs, keyed on the last
// message; what it does (a `hundredfold app` command) it really runs, as the session's agent would, so an app on the
// screen changes through the gateway and never through the page.
//
// The payload shapes are the repository's fake provider's (scripts/fake-providers/claude-hooks.mjs).
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hookPayload, rateLimitMessage, statusLinePayload, stopFailurePayload, transcriptEntry } from '../../scripts/fake-providers/claude-hooks.mjs'
import { DAY } from './company.mjs'
import { limitedAccounts, scriptedTurn, USAGE } from './engine-script.mjs'

const args = process.argv.slice(2)
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
const answerAndLeave = (text) => { console.log(text); process.exit(0) }
if (args.includes('--version')) answerAndLeave('2.1.300 (Claude Code)')
if (args[0] === 'auth') answerAndLeave(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }))
if (args.includes('--help')) answerAndLeave('Claude Code (stand-in)')

const cwd = fs.realpathSync(process.cwd())
const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
const account = path.basename(configDir)
const model = after('--model') ?? 'opus'
const resume = after('--resume')
const separator = args.indexOf('--')
const firstPrompt = separator >= 0 ? args.slice(separator + 1).join(' ') : ''
const settings = after('--settings') ? JSON.parse(fs.readFileSync(/** @type {string} */ (after('--settings')), 'utf8')) : {}
const projectDir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
if (resume && !fs.existsSync(path.join(projectDir, `${resume}.jsonl`))) {
  console.error(`No conversation found with session ID: ${resume}`)
  process.exit(1)
}
fs.mkdirSync(projectDir, { recursive: true })
const sessionId = resume ?? crypto.randomUUID()
const transcriptPath = path.join(projectDir, `${sessionId}.jsonl`)
const base = { sessionId, transcriptPath, cwd }

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const append = (entry) => fs.appendFileSync(transcriptPath, `${JSON.stringify(entry)}\n`)
const entryOf = (role, text, error = false) => transcriptEntry(role, text, { sessionId, cwd, model, uuid: crypto.randomUUID(), error })

function pipeTo(command, payload) {
  spawnSync(command, { shell: true, input: JSON.stringify(payload), stdio: ['pipe', 'ignore', 'ignore'], timeout: 15_000 })
}
function fire(event, extra) {
  for (const matcher of settings.hooks?.[event] ?? []) for (const hook of matcher.hooks ?? []) pipeTo(hook.command, hookPayload(event, base, extra))
}

/** Runs one shell command as the agent's Bash tool would: reported before and after, its output kept. */
async function bash({ command, description }) {
  const id = `toolu_${crypto.randomBytes(12).toString('hex')}`
  const input = { command, description }
  const call = entryOf('assistant', '')
  call.message.content = /** @type {any} */ ([{ type: 'tool_use', id, name: 'Bash', input }])
  append(call)
  fire('PreToolUse', { tool_name: 'Bash', tool_input: input, tool_use_id: id })
  const output = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
  const result = entryOf('user', '')
  result.message.content = /** @type {any} */ ([{ type: 'tool_result', tool_use_id: id, content: output }])
  append(result)
  fire('PostToolUse', { tool_name: 'Bash', tool_input: input, tool_use_id: id, tool_response: { stdout: output, stderr: '', interrupted: false } })
  await pause(150)
  return output
}

/** When the demo's morning accounts get their five hours back; the kitchen's evening has moved past it. */
const AFTERNOON = Date.parse(`${DAY}T14:00:00Z`) / 1000
const inHours = (hours) => Math.floor(Date.now() / 1000) + hours * 3600

/** Reports how much of the account is used, as the CLI does after a reply. */
function statusLine(resetsAt = AFTERNOON) {
  if (!settings.statusLine?.command) return
  const [session, week] = USAGE[account] ?? [0, 0]
  if (Date.now() / 1000 > resetsAt) return
  const payload = statusLinePayload({ sessionId, model, usedPercentage: session, resetsAt })
  payload.rate_limits.seven_day = { used_percentage: week, resets_at: inHours(96) }
  pipeTo(settings.statusLine.command, payload)
}

function refuse(resetsAt) {
  const message = rateLimitMessage(resetsAt)
  append(entryOf('assistant', message, true))
  statusLine(resetsAt)
  const failure = stopFailurePayload(base, 'rate_limit', message, message)
  for (const matcher of settings.hooks?.StopFailure ?? []) for (const hook of matcher.hooks ?? []) pipeTo(hook.command, failure)
}

async function turn(text) {
  append(entryOf('user', text))
  fire('UserPromptSubmit', { prompt: text })
  const limited = limitedAccounts()[account]
  if (limited) return refuse(limited)
  const reply = await scriptedTurn(text, { bash, pause })
  const answer = entryOf('assistant', reply)
  // A turn's worth of tokens, so that costs and the context meter have something to work out.
  Object.assign(answer.message, { usage: { input_tokens: 1_900, output_tokens: 1_400 + reply.length, cache_read_input_tokens: 61_000, cache_creation_input_tokens: 9_500 } })
  append(answer)
  statusLine()
  fire('Stop', { last_assistant_message: reply })
}

process.stdout.write('\x1b[2J\x1b[H> ')
fire('SessionStart', { source: resume ? 'resume' : 'startup' })
setTimeout(() => { if (firstPrompt) void turn(firstPrompt) }, 300)

// Typed or pasted input: a bracketed paste is the prompt, and a return outside one submits it.
let typed = ''
let pasting = false
const KEYS = /\x1b\[200~|\x1b\[201~|\x1b\[[0-9;?]*[a-zA-Z~]|[\s\S]/g
const submit = () => {
  const text = typed.trim()
  typed = ''
  if (text) void turn(text)
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', (/** @type {string} */ chunk) => {
  for (const key of chunk.match(KEYS) ?? []) {
    if (key === '\x1b[200~') pasting = true
    else if (key === '\x1b[201~') pasting = false
    else if (key.startsWith('\x1b')) continue
    else if (!pasting && (key === '\r' || key === '\n')) submit()
    else typed += key
  }
})
process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1000)
