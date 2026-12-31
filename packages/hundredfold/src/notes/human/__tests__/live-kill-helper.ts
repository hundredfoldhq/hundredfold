/**
 * The notes helper for the gateway that `live-kill.test.ts` has die among the writes for late words: before the one
 * numbered `NOTES_DIE_AT`, which the bundle is given, it kills that gateway and itself, so that what comes before has
 * been applied in the helper and nothing after.
 */
import { forwardLate } from "../forward.js"
import { serve } from "../helper-serve.js"
import type { Aftermath } from "../live-types.js"

declare const NOTES_DIE_AT: number

const die: Aftermath["writes"][number] = {
  by: { person: "user:0" },
  write: () => {
    process.kill(process.ppid, "SIGKILL")
    process.kill(process.pid, "SIGKILL")
    return { copies: [], replaced: [] }
  },
}

serve({
  afterUpdate: (arrived) => {
    const done = forwardLate(arrived)
    done?.writes.splice(NOTES_DIE_AT, 0, die)
    return done
  },
})
