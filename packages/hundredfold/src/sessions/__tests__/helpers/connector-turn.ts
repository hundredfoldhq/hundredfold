import { vi } from "vitest";
import fs from "node:fs";
import {
  EMPLOYEE,
  connectorStub,
  engineResult,
  eventually,
  scriptedEngine,
  testConfig,
} from "./turn-parity-harness.js";
import type { EngineRunOpts, IncomingMessage } from "../../../shared/types.js";

/** Route `msg` to a turn and return what its engine was given. Call `createTestHome` first. */
export async function engineRunFor(msg: IncomingMessage): Promise<EngineRunOpts> {
  const { initDb } = await import("../../../shared/db.js");
  const registry = await import("../../registry.js");
  const { SessionManager } = await import("../../manager.js");
  const { TMP_DIR } = await import("../../../shared/paths.js");
  initDb();
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const engine = scriptedEngine("claude", [engineResult({ result: "ok" })]);
  const run = vi.spyOn(engine, "run");
  const manager = new SessionManager(testConfig(), new Map([["claude", engine]]) as never, "attachment-boot");
  const routed = await manager.route(msg, connectorStub(), {
    employee: { name: EMPLOYEE, engine: "claude", persona: "fixture" } as never,
  });
  await eventually(() => registry.getSession(routed!.sessionId)?.status === "idle", 40_000);
  return (run.mock.calls[0] as unknown as [EngineRunOpts])[0];
}
