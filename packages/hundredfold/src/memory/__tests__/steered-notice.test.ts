/** A message steered into a running turn takes no notice with it: the next turn's prompt does (contracts/instructions.md). */
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { api, callbacks, dbModule, eventually, makeContext, queueModule, registry, workItems } from "../../gateway/__tests__/helpers/callback-harness.js";
import { makeResponse, withRouteBackedFetch } from "../../gateway/__tests__/helpers/callback-requests.js";
import { refreshOrg } from "../../gateway/org-registry.js";
import { installTodoCommentRouting } from "../../gateway/todo-comment-routing.js";
import type { Engine, EngineRunOpts, SteerOutcome } from "../../shared/types.js";
import { MEMORY_CONFIG } from "./api-world.js";

fs.mkdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "org"), { recursive: true });
const alphaIn = (department: string) => fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "alpha.yaml"),
  `name: alpha\ndisplayName: alpha\ndepartment: ${department}\nrank: employee\nengine: stub\npersona: test agent\n`);
alphaIn("platform");

/** A steerable engine whose turns end when the test lets them. */
function heldEngine() {
  const prompts: string[] = [];
  const steers: string[] = [];
  const releases: Array<() => void> = [];
  const outcomes: Array<(outcome: SteerOutcome) => void> = [];
  const engine = {
    name: "stub",
    run: async (opts: EngineRunOpts) => {
      prompts.push(opts.prompt);
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return { sessionId: "stub-conversation", result: "done" };
    },
    kill: () => {}, killAll: () => {},
    isAlive: () => releases.length > 0,
    canSteer: () => releases.length > 0,
    steer: (_session: string, prompt: string) => {
      steers.push(prompt);
      return new Promise<SteerOutcome>((resolve) => { outcomes.push(resolve); });
    },
  } as unknown as Engine;
  return { engine, prompts, steers, release: () => releases.shift()!(), settle: (outcome: SteerOutcome) => outcomes.shift()!(outcome) };
}

describe("a message steered into a running turn", () => {
  it("leaves the notice owed to the next turn", async () => {
    dbModule.initDb();
    callbacks.__resetCallbackRetrySweepForTest();
    const fake = heldEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(fake.engine, queue, []);
    Object.assign((context as unknown as { config: Record<string, unknown> }).config, { sessions: {}, memory: MEMORY_CONFIG });
    const call = async (url: string, body: unknown) => {
      const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
        method: "POST", url, headers: { host: "gateway.test", "content-type": "application/json", authorization: "Bearer test-token" },
      });
      const captured = makeResponse();
      await api.handleApiRequest(req as never, captured.res, context);
      return captured;
    };
    const todo = workItems.createWorkItem({ title: "review the design", assignee: "alpha", status: "executing" });
    const session = registry.createSession({ engine: "stub", source: "web", sourceRef: "web:steer", sessionKey: "web:steer", connector: "web", employee: "alpha", prompt: "work" });
    // No `via`, so the Todo is not what its memory follows, and its employee's department can change under it.
    workItems.linkSession(todo.id, session.id, "operator", "execute");
    installTodoCommentRouting(context);
    const message = (text: string) => call(`/api/sessions/${session.id}/message`, { message: text });
    const idle = () => eventually(() => expect(queue.isRunning(session.sessionKey)).toBe(false));

    await withRouteBackedFetch(context, {}, async () => {
      await message("start the work");
      await eventually(() => expect(fake.prompts).toHaveLength(1));
      fake.release();
      await idle();
      await message("a long turn");
      await eventually(() => expect(fake.prompts).toHaveLength(2));
      alphaIn("support");
      refreshOrg(context.getConfig());

      expect((await call(`/api/work-items/${todo.id}/comments`, { body: "@alpha look at this now" })).status).toBe(201);
      await eventually(() => expect(fake.steers).toHaveLength(1));
      expect(fake.steers[0]).toContain("look at this now");
      expect(fake.steers[0]).not.toContain("[Memory changed]");
      fake.settle("steered");
      fake.release();
      await idle();

      await message("carry on");
      await eventually(() => expect(fake.prompts).toHaveLength(3));
      expect(fake.prompts[2]).toContain("[Memory changed] You now write to Support");
      fake.release();
      await idle();
    });
  }, 30_000);
});
