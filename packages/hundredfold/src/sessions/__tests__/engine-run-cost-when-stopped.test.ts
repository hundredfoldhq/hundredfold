import { expect, it } from "vitest";
import type { EngineResult, EngineRunOpts } from "../../shared/types.js";
import { runEngineAttempt } from "../turn/engine-run.js";
import { makeSession } from "./helpers/session-fixture.js";

/** What a stopped turn had spent is asked for by a scheduler run, whose monthly limit counts it, and by no other session. */

it.each([
  ["calendar-run:run_1", true],
  ["web:1", undefined],
])("a session keyed %s asks for the cost of a stopped turn: %s", async (sessionKey, asked) => {
  const seen: EngineRunOpts[] = [];
  await runEngineAttempt({
    input: { session: makeSession({ sessionKey }), attachments: [], employee: undefined, attemptToken: "t1", config: {} } as any,
    plan: {
      engine: { run: async (opts: EngineRunOpts) => { seen.push(opts); return { result: "ok", sessionId: "s1" } as EngineResult; } },
      engineConfig: {}, promptToRun: "hi", runtimeSource: "web",
      prepareContext: () => ({ systemPrompt: "sys", fingerprint: "f", refresh: undefined }),
    } as any,
    surface: { notice: async () => {} } as any,
    heartbeat: { beat() {} } as any,
    partialStream: { finish() {}, persist() {} } as any,
    turnStartedAt: Date.now(),
    model: undefined,
  });
  expect(seen.map((opts) => opts.costWhenStopped)).toEqual([asked]);
});
