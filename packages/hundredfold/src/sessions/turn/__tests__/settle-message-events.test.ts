import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestHome } from "../../__tests__/helpers/turn-parity-harness.js";
import type { TurnSurface } from "../types.js";

/** A turn that ends in an error is written down once, whoever settles it; one that succeeds, or that lost its fence, is not. */

createTestHome("hundredfold-settle-events-");
let registry: typeof import("../../registry.js");
let completion: typeof import("../completion.js");
let db: ReturnType<typeof import("../../../shared/db.js").initDb>;

beforeAll(async () => {
  registry = await import("../../registry.js");
  completion = await import("../completion.js");
  db = (await import("../../../shared/db.js")).initDb();
}, 60_000);

beforeEach(() => { db.exec("DELETE FROM message_events"); });

const surface = { settled: async () => undefined } as unknown as TurnSurface;
const events = () => db.prepare("SELECT session_id AS sessionId, kind FROM message_events ORDER BY id").all();

function running(): { id: string; token: string } {
  const { id } = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` });
  const token = `attempt-${id}`;
  registry.updateSession(id, { status: "running", attemptToken: token });
  return { id, token };
}

describe("settleTurn", () => {
  it("writes a failed turn down as a turn error, and only once", async () => {
    const { id, token } = running();
    await completion.settleTurn({ sessionId: id, attemptToken: token, outcome: "failed", error: "boom", surface, notifyParent: false });
    await completion.settleTurn({ sessionId: id, attemptToken: token, outcome: "failed", error: "boom again", surface, notifyParent: false });
    expect(events()).toEqual([{ sessionId: id, kind: "turnError" }]);
  });

  it("writes nothing for a turn that succeeded or was interrupted", async () => {
    const ok = running();
    await completion.settleTurn({ sessionId: ok.id, attemptToken: ok.token, outcome: "succeeded", result: "done", surface, notifyParent: false });
    const cut = running();
    await completion.settleTurn({ sessionId: cut.id, attemptToken: cut.token, outcome: "interrupted", interruption: "Interrupted", surface, notifyParent: false });
    expect(events()).toEqual([]);
  });
});
