import { describe, it, expect } from "vitest";
import * as registry from "../registry.js";
import { findCronRunChat } from "../cron-fire.js";

describe("findCronRunChat", () => {
  const key = "cron:job:2027-05-01T09:00:00.000Z";

  it("is busy while the run's turn goes or waits, or a restart is to resume it, and not once it has ended", () => {
    expect(findCronRunChat(key)).toBeUndefined();
    const { id } = registry.createSession({ engine: "claude", source: "cron", sourceRef: key, sessionKey: key });
    const busy = () => findCronRunChat(key)?.busy;
    for (const status of ["running", "waiting"] as const) {
      registry.updateSession(id, { status });
      expect(busy()).toBe(true);
    }
    registry.updateSession(id, { status: "interrupted", attemptOutcome: "interrupted", transportMeta: { [registry.RESTART_RESUME_META_KEY]: "boot" } });
    expect(busy()).toBe(true);
    registry.updateSession(id, { transportMeta: {} });
    expect(busy()).toBe(false);
    registry.updateSession(id, { status: "idle", attemptOutcome: "succeeded" });
    expect(findCronRunChat(key)).toEqual({ id, busy: false });
  });
});
