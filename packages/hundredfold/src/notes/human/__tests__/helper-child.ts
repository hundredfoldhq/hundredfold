/** The notes helper with work that misbehaves, for `helper-process.test.ts`, which bundles and runs it. */
import { serve } from "../helper-serve.js"
import { WORKS } from "../helper-works.js"

serve({
  works: {
    reads: {
      ...WORKS.reads,
      spin: () => {
        for (;;) Math.random()
      },
      hog: () => {
        const kept: number[][] = []
        for (;;) kept.push(new Array(100_000).fill(kept.length))
      },
      environment: () => Object.keys(process.env).sort(),
      long: () => new Uint8Array(8_000_000),
    },
    writes: {
      ...WORKS.writes,
      signalled: (_copy, signal) => {
        process.kill(process.pid, signal as NodeJS.Signals)
        for (;;) Math.random()
      },
      spin: () => {
        for (;;) Math.random()
      },
    },
  },
})
