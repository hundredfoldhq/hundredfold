// Stand-in for the `codex` command line, for the Engines page: it says its version and how much of the account is used, over
// the app server the gateway asks. It answers no turn, so no agent on Codex is given work in a shot.
import readline from 'node:readline'
import { DAY } from './company.mjs'

const [command] = process.argv.slice(2)
const window = (usedPercent, windowDurationMins, resetsAt) => ({ usedPercent, windowDurationMins, resetsAt: Date.parse(resetsAt) / 1000 })
const LIMITS = { limitId: 'codex', planType: 'plus', primary: window(21, 300, `${DAY}T13:30:00Z`), secondary: window(38, 10_080, '2027-03-13T09:00:00Z') }

if (command === '--version') console.log('codex-cli 0.98.0')
else if (command === 'app-server') {
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (id === undefined) return
    const result = method === 'account/rateLimits/read' ? { rateLimits: LIMITS, rateLimitsByLimitId: { codex: LIMITS } } : {}
    console.log(JSON.stringify({ id, result }))
  })
} else {
  console.error('the stand-in codex takes no turns')
  process.exit(1)
}
