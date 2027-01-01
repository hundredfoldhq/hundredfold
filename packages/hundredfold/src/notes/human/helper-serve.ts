/**
 * The notes helper as a process: it takes the gateway's messages one at a time and answers each. A thread of its own
 * watches the processor time of the message at hand, and ends the process when one takes more than its allowance, which
 * nothing running on the main thread could.
 */
import { Worker } from "node:worker_threads"
import { Engine, type EngineOptions } from "./helper-engine.js"
import { CPU_ALLOWANCE_MS, OUT_OF_TIME, type FromHelper, type ToHelper } from "./helper-protocol.js"

/** In the thread: kills the process once the main thread's message, begun at `begun[0]`, is past the allowance. */
const WATCH = `
const { writeSync } = require("node:fs")
const { workerData } = require("node:worker_threads")
const { begun, allowance, said } = workerData
setInterval(() => {
  const from = Atomics.load(begun, 0)
  if (from < 0) return
  const { user, system } = process.cpuUsage()
  if ((user + system) / 1000 - from <= allowance) return
  // Straight to the pipe: the main thread is the one that is busy. Ended all the same where that fails.
  try { writeSync(2, said) } catch {}
  process.kill(process.pid, "SIGKILL")
}, 100)
`

function watchdog(allowance: number): { begin(): void; end(): void } {
  const begun = new Int32Array(new SharedArrayBuffer(4))
  begun[0] = -1
  new Worker(WATCH, { eval: true, workerData: { begun, allowance, said: OUT_OF_TIME } }).unref()
  return {
    begin() {
      const { user, system } = process.cpuUsage()
      Atomics.store(begun, 0, Math.floor((user + system) / 1000))
    },
    end: () => void Atomics.store(begun, 0, -1),
  }
}

/**
 * Serves the gateway that started this process, until it lets go of it. A message is begun only once the answer to the
 * one before has gone: a long answer is sent in pieces, which work on the next would hold back, and the gateway would
 * take the one it lacks for what the helper is at.
 */
export function serve(options: EngineOptions = {}): void {
  const watch = watchdog(Number(process.argv[2]) || CPU_ALLOWANCE_MS)
  const engine = new Engine((log) => void process.send!({ log }), options)
  const taken: (ToHelper & { id: number })[] = []
  let busy = true
  const send = (from: FromHelper): void => void process.send!(from, undefined, undefined, () => next())
  const next = (): void => {
    const message = taken.shift()
    busy = !!message
    if (!message) return
    watch.begin()
    const answer = engine.answer(message.id, message)
    watch.end()
    try {
      send(answer)
    } catch (error) {
      // Work whose result cannot cross to the gateway: answered all the same, so that nothing waits for it.
      send({ id: answer.id, ms: answer.ms, heap: answer.heap, failed: String(error) })
    }
  }
  process.on("message", (message: ToHelper & { id: number }) => {
    taken.push(message)
    if (!busy) next()
  })
  process.on("disconnect", () => process.exit(0))
  // What ends the helper from here on is something it was asked to do.
  send({ ready: true })
}
