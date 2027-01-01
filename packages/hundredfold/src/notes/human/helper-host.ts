/**
 * The gateway's side of the notes helper: starts it when something is asked of it, sends messages and matches the
 * answers to them, and tells whoever asked if it ends. Each helper started has a number, and nothing of an earlier one
 * counts once it is given up.
 */
import { fork } from "node:child_process"
import { fileURLToPath } from "node:url"
import { CPU_ALLOWANCE_MS, HEAP_LIMIT_MB, OUT_OF_TIME, type Answer, type FromHelper, type Kind, type ToHelper } from "./helper-protocol.js"

/**
 * How long the oldest message may go unanswered: the net under the watchdog in the helper, and over twice the processor
 * time that allows, as a helper on a busy machine gets less than the whole of one.
 */
export const WALL_MS = 45_000
/** Past this the helper is told to drop notes, and a death for memory is nobody's doing. */
export const HEAP_HIGH = (HEAP_LIMIT_MB / 2) * 1024 * 1024

/**
 * How a helper ended. `cpu`: it ended itself, one message having taken all its processor time. `slow`: the gateway
 * killed it for not answering. `killed`: something else did.
 */
export type Ended = "cpu" | "killed" | "memory" | "crash" | "slow"

/** The signals something else stops a process with: a terminal's interrupt, a service manager's stop. */
const STOPS = new Set<NodeJS.Signals | null>(["SIGTERM", "SIGINT", "SIGHUP"])

/** One helper, as the host speaks to it. */
export interface HelperLink {
  send(message: ToHelper & { id: number }): void
  listen(message: (from: FromHelper) => void, ended: (how: Ended) => void): void
  kill(): void
}

export type StartHelper = () => HelperLink

/** What a child process of Node is for, on Windows too. */
const environment = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(["SystemRoot", "SystemDrive", "TEMP", "TMP", "TZ"].flatMap((name) =>
    env[name] === undefined ? [] : [[name, env[name]]]))

/**
 * Starts the built helper as a process of its own, with a limit on its heap, none of the gateway's environment, and no
 * database.
 */
export function forkHelper(
  entry: string | URL = new URL("./helper-entry.js", import.meta.url), heapMb = HEAP_LIMIT_MB,
  cpuMs = CPU_ALLOWANCE_MS,
): StartHelper {
  const script = entry instanceof URL ? fileURLToPath(entry) : entry
  return () => {
    const child = fork(script, [String(cpuMs)], {
      env: environment(),
      // Reading Markdown makes much that is soon dropped: more room for the new saves collecting it again and again.
      execArgv: [`--max-old-space-size=${heapMb}`, "--max-semi-space-size=32"],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    })
    let noise = ""
    child.stderr!.on("data", (data: Buffer) => void (noise = (noise + data.toString()).slice(-4_000)))
    let ended = false
    return {
      send: (message) => void child.send(message, () => {}),
      listen(message, end) {
        child.on("message", message)
        const over = (how: Ended): void => {
          if (ended) return
          ended = true
          end(how)
        }
        // A process that cannot be spoken to is done with.
        child.on("error", () => {
          child.kill("SIGKILL")
          over("crash")
        })
        child.on("close", (_code, signal) => {
          if (/heap out of memory|Allocation failed/.test(noise)) return over("memory")
          if (STOPS.has(signal)) return over("killed")
          if (signal !== "SIGKILL") return over("crash")
          over(noise.includes(OUT_OF_TIME) ? "cpu" : "killed")
        })
      },
      kill: () => void child.kill("SIGKILL"),
    }
  }
}

/** The helper ended before it answered. */
export class HelperDied extends Error {
  constructor(
    /** It was what the helper was doing. Otherwise it was waiting its turn, and is nobody's doing. */
    readonly culprit: boolean,
    readonly how: Ended,
    /** The heap was high before this message, which then ran out for no fault of its own. */
    readonly heapWasHigh: boolean,
  ) {
    super("The notes helper ended before it answered")
  }
}

interface Waiting {
  answer(answer: Answer): void
  fail(error: HelperDied): void
}

export class HelperHost {
  /** The number of the helper that runs, or ran last. */
  private generation = 0
  private link?: HelperLink
  /** In the order sent, which is the order they are taken in. */
  private readonly asked = new Map<number, Waiting>()
  private next = 1
  private heap = 0
  private wall?: NodeJS.Timeout
  private slow = false
  /** It has said that it is up. One that ends before that was at nothing anybody asked. */
  private up = false
  /** Not while a stop that has ended one still has messages waiting: none of those is to start another. */
  mayStart = true

  constructor(private readonly start: StartHelper, private readonly log: (message: string) => void) {}

  /** Whether the helper with this number is the one running. */
  runs(generation: number): boolean {
    return !!this.link && generation === this.generation
  }

  /** The number of the helper that would answer next, one being started if none runs. */
  current(): number {
    if (this.link) return this.generation
    if (!this.mayStart) throw new HelperDied(false, "killed", false)
    const generation = ++this.generation
    const link = this.start()
    this.link = link
    this.heap = 0
    this.slow = false
    this.up = false
    link.listen(
      (from) => void (generation === this.generation && this.link && this.heard(from)),
      (how) => void (generation === this.generation && this.link && this.ended(how)),
    )
    return generation
  }

  /** Sends one message to the helper with this number. Fails if it has ended. */
  ask<K extends Kind>(message: ToHelper & { kind: K }, generation: number): Promise<Answer<K>> {
    if (!this.runs(generation)) return Promise.reject(new HelperDied(false, "crash", false))
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.asked.set(id, { answer: resolve as (answer: Answer) => void, fail: reject })
      if (this.asked.size === 1) this.watch()
      try {
        this.link!.send({ ...message, id })
      } catch (error) {
        // What could not be sent is not being asked, and the helper is not waited on for it.
        this.asked.delete(id)
        if (!this.asked.size) clearTimeout(this.wall)
        reject(error)
      }
    })
  }

  /** Ends the helper, if nothing is being asked of it. */
  stop(): void {
    if (!this.asked.size) this.shutdown()
  }

  /** Ends the helper whatever it is doing. What is still being asked is lost with it, and is nobody's doing. */
  shutdown(): void {
    const link = this.link
    if (!link) return
    this.link = undefined
    clearTimeout(this.wall)
    const waiting = [...this.asked.values()]
    this.asked.clear()
    for (const one of waiting) one.fail(new HelperDied(false, "killed", false))
    link.kill()
  }

  private watch(): void {
    clearTimeout(this.wall)
    if (!this.asked.size) return
    this.wall = setTimeout(() => {
      this.slow = true
      this.link?.kill()
    }, WALL_MS)
    this.wall.unref()
  }

  private heard(from: FromHelper): void {
    if ("log" in from) return this.log(from.log)
    if ("ready" in from) return void (this.up = true)
    const waiting = this.asked.get(from.id)
    if (!waiting) return
    this.asked.delete(from.id)
    this.heap = from.heap
    this.watch()
    waiting.answer(from)
  }

  private ended(how: Ended): void {
    this.link = undefined
    clearTimeout(this.wall)
    const waiting = [...this.asked.values()]
    this.asked.clear()
    const why = this.slow ? "slow" : how
    if (waiting.length) this.log(`The notes helper ended (${why}) with ${waiting.length} message(s) unanswered`)
    const high = this.heap > HEAP_HIGH
    waiting.forEach((one, at) => one.fail(new HelperDied(at === 0 && this.up, why, high)))
  }
}
