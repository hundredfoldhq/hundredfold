// What the stand-in engine does with a message. Each scene matches the newest message of the prompt.
import fs from 'node:fs'
import path from 'node:path'
import { CHATS } from './company.mjs'

const clockTime = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const json = (value) => `'${JSON.stringify(value).replaceAll("'", "'\\''")}'`

/** How much of each account's two limits is used, by the name of its profile directory: five hours, then the week. */
export const USAGE = { '.claude-sandbox': [34, 52], '.claude-studio': [100, 71], '.claude-spare': [12, 18] }

/** Accounts that answer with their usage limit, by the name of their profile directory: when each resets, in seconds. */
export function limitedAccounts() {
  try {
    return JSON.parse(fs.readFileSync(path.join(String(process.env.DEMO_ROOT), 'limited.json'), 'utf8'))
  } catch {
    return {}
  }
}

const readSteps = async ({ bash }) =>
  JSON.parse(await bash({ command: 'hundredfold app meal-prep state steps', description: 'Read the steps' })).value

/** The dinner, as Chef plans it: the oven takes one dish at a time. */
const DINNER = [
  { title: 'Roast chicken', emoji: '🍗', minutes: 40, oven: true, startAt: '17:30' },
  { title: 'Potatoes', emoji: '🥔', minutes: 25, oven: true, startAt: '18:10' },
  { title: 'Gravy', emoji: '🥣', minutes: 10, startAt: '18:45' },
]

const SCENES = [
  { says: /evening, chef/i, run: async () => 'Evening. The oven’s free and there’s plenty of room on the hob. What are we cooking tonight, and for when?' },
  {
    says: /in the freezer\?/i,
    async run({ bash }) {
      const kept = JSON.parse(await bash({ command: 'hundredfold app meal-prep state freezer', description: 'Look in the freezer' })).value
      const lines = Object.entries(kept).map(([meal, { portions }]) => `- ${meal}, ${portions} portions`)
      return `${lines.join('\n')}\n\nThe stock would make a good gravy.`
    },
  },
  {
    says: /roast chicken tonight/i,
    async run({ bash }) {
      for (const step of DINNER) await bash({ command: `hundredfold app meal-prep addStep --json ${json(step)}`, description: `Add ${step.title.toLowerCase()} to Meal prep` })
      return 'It’s in Meal prep. The oven takes one dish at a time, so the chicken goes in at 17:30, the potatoes follow at 18:10 and the gravy starts at 18:45. On the table at 18:55.'
    },
  },
  {
    says: /the chicken.s in/i,
    async run(tools) {
      const steps = await readSteps(tools)
      const [chicken, potatoes] = ['Roast chicken', 'Potatoes'].map((title) => steps.find((step) => step.title === title))
      const started = JSON.parse(await tools.bash({ command: `hundredfold app meal-prep startStep --id ${chicken.id}`, description: 'Start the chicken’s timer' }))
      const startAt = clockTime(started.endsAt)
      await tools.bash({ command: `hundredfold app meal-prep moveStep --json ${json({ id: potatoes.id, startAt })}`, description: 'Move the potatoes to when the oven is free' })
      return `Started. I’ve moved the potatoes to ${startAt}.`
    },
  },
]

/** Work a Todo is having done: it is still going when the picture is taken. */
const AT_WORK = {
  says: /Carry on with this Todo/,
  run: ({ pause }) => pause(3_600_000).then(() => 'Done.'),
}

/** Work that is finished and handed over for review (seed-day.mjs moves the Todo as the agent). */
const HANDED_OVER = { says: /Finish this Todo/, run: async () => 'Done, and moved to review with a note.' }

const chatScene = ({ ask, run = [], reply }) => ({
  says: ask,
  async run({ bash }) {
    for (const [command, description] of run) await bash({ command, description })
    return reply
  },
})
const ALL = [...SCENES, AT_WORK, HANDED_OVER, ...CHATS.map(chatScene)]
const whereIn = (prompt, says) => (typeof says === 'string' ? prompt.lastIndexOf(says) : prompt.search(says))

/** Runs the scene the message belongs to and returns the reply. */
export async function scriptedTurn(prompt, tools) {
  const scenes = ALL.map((scene) => ({ scene, at: whereIn(prompt, scene.says) })).filter(({ at }) => at >= 0)
  // A prompt can carry earlier messages too: the newest is the last one in it.
  const newest = scenes.sort((a, b) => b.at - a.at)[0]
  if (!newest) return 'Noted.'
  return newest.scene.run(tools)
}
