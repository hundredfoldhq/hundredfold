import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Engine, EngineRunOpts } from "../../shared/types.js";
import { connectorMessage, connectorStub, createTestHome, testConfig } from "./helpers/turn-parity-harness.js";

/**
 * A connector's attachments are temporary downloads, removed once their turn ends. One whose turn was interrupted
 * before the engine read it has to stay until the turn that carries it has run.
 */

createTestHome("hundredfold-connector-carry-");
const registry = await import("../registry.js");
const { TMP_DIR } = await import("../../shared/paths.js");
const { supersedeRunningTurn } = await import("../turn/superseded.js");
let SessionManager: typeof import("../manager.js").SessionManager;

beforeAll(async () => {
  ({ SessionManager } = await import("../manager.js"));
  (await import("../../shared/db.js")).initDb();
});

describe("a connector message interrupted before the engine read it", () => {
  it("keeps its download for the turn that carries it, and removes it after that turn", async () => {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    const download = path.join(TMP_DIR, "app.log");
    fs.writeFileSync(download, "boom\n");
    const seen: { attachments?: string[]; readable: boolean }[] = [];
    const engine: Engine = {
      name: "claude",
      async run(opts: EngineRunOpts) {
        seen.push({ attachments: opts.attachments, readable: fs.existsSync(download) });
        if (seen.length > 1) return { sessionId: "thread-1", result: "ok" };
        supersedeRunningTurn(registry.getSession(opts.sessionId!)!);
        return { sessionId: "", result: "", error: "Interrupted by a new message" };
      },
    };
    const manager = new SessionManager(testConfig(), new Map([["claude", engine]]) as never, "carry-boot");
    const key = "stub:connector-carry";
    const withFile = { ...connectorMessage(key, "Here is the log"), attachments: [{ name: "app.log", localPath: download }] };

    await manager.route(withFile as never, connectorStub(), {});
    await manager.route(connectorMessage(key, "Ho"), connectorStub(), {});

    expect(seen[1]).toEqual({ attachments: [download], readable: true });
    expect(fs.existsSync(download)).toBe(false);
  });
});
