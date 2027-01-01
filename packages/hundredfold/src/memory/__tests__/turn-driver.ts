/** Real turns of a session in the memory world, with an engine that records what it was run with. */
import fs from "node:fs";
import path from "node:path";
import type { Engine, EngineResult, EngineRunOpts, HundredfoldConfig } from "../../shared/types.js";
import type { TurnSurface } from "../../sessions/turn/types.js";
import type { MemoryWorld } from "./api-world.js";

const surface: TurnSurface = { started: async () => {}, delta: () => {}, notice: async () => {}, reply: async () => {}, waiting: async () => {}, settled: async () => {} };

export type Answer = Partial<EngineResult> | ((opts: EngineRunOpts, engine: string) => Partial<EngineResult> | Promise<Partial<EngineResult>>);

const ENGINES = ["claude", "codex", "antigravity", "grok", "pi", "hermes", "opencode", "musecode"] as const;

export interface TurnDriver {
  /** A session on an engine, of the support department and on no Todo, so its memory follows its employee. */
  working(engine: string, extra?: Record<string, unknown>): { session: string };
  /** Run one turn and answer the options its engine was first run with. `answer`: how each run answers. */
  turn(sessionId: string, prompt: string, answer?: Answer): Promise<EngineRunOpts>;
  /** Every engine run of the latest turn, in order, a retry's and a fallback hop's included. */
  runs: Array<{ engine: string; opts: EngineRunOpts }>;
  /** Engine blocks added to the config of the turns that follow. */
  engines: Record<string, unknown>;
  /** Move the employee to another department, as a change from outside the session. */
  move(department: string): void;
}

export async function turnDriver(w: MemoryWorld): Promise<TurnDriver> {
  const registry = await import("../../sessions/registry.js");
  const { refreshOrg } = await import("../../gateway/org-registry.js");
  const employeeFile = path.join(process.env.HUNDREDFOLD_HOME!, "org", "support", "support-agent.yaml");
  const { runTurn } = await import("../../sessions/turn/runner.js");
  const runs: TurnDriver["runs"] = [];
  const engines: TurnDriver["engines"] = {};
  return {
    runs,
    engines,
    working(engine, extra = {}) {
      const made = w.session("support-agent", { engine, ...extra });
      return { session: made.id };
    },
    async turn(sessionId, prompt, answer = {}) {
      runs.length = 0;
      const fake = (name: Engine["name"]): Engine => ({
        name,
        supportsQuick: name === "claude",
        async run(opts) {
          runs.push({ engine: name, opts });
          return { sessionId: `${name}-conversation`, result: "done", cost: 0, ...(typeof answer === "function" ? await answer(opts, name) : answer) };
        },
      });
      const base = w.h.context.getConfig();
      // pi falls back to codex, for the turns whose session allows it.
      const config = { ...base, engines: { default: "claude", pi: { fallback: ["codex"] }, codex: {}, ...engines } } as unknown as HundredfoldConfig;
      const attempt = registry.beginSessionAttempt(sessionId)!;
      registry.insertMessage(sessionId, "user", prompt);
      await runTurn({
        session: registry.getSession(sessionId)!, attemptToken: attempt.attemptToken!, prompt, attachments: [], config,
        engines: new Map(ENGINES.map((name) => [name, fake(name)])), gatewayBootId: "test-boot",
        connectorNames: [], channel: "web", user: "operator", employee: undefined,
      }, surface);
      if (!runs.length) throw new Error(`the turn never reached its engine: ${registry.getSession(sessionId)?.lastError}`);
      return runs[0]!.opts;
    },
    move(department) {
      const file = fs.readFileSync(employeeFile, "utf8");
      fs.writeFileSync(employeeFile, file.replace(/^department: .*$/m, `department: ${department}`));
      refreshOrg(w.h.context.getConfig());
    },
  };
}
