import { beforeAll, describe, expect, it } from "vitest";
import { createTestHome } from "./helpers/turn-parity-harness.js";

/** The usage ledger starts with the costs the spend ledger still holds, once. */

createTestHome("hundredfold-usage-ledger-");
let registry: typeof import("../registry.js");
let ledger: typeof import("../usage-ledger.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

beforeAll(async () => {
  registry = await import("../registry.js");
  ledger = await import("../usage-ledger.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);

const rows = () => db.prepare("SELECT engine, model, employee, source, at_ms, turns, input_tokens, cost FROM turn_usage ORDER BY id").all();

describe("migrateUsageLedger", () => {
  it("copies recorded costs with no token count, and only when it creates the table", () => {
    const { id } = registry.createSession({ engine: "codex", source: "cron", sourceRef: "cron:a", employee: "worker" });
    const spend = db.prepare("INSERT INTO engine_spend (session_id, engine, model, cost, at_ms) VALUES (?, ?, ?, ?, ?)");
    spend.run(id, "codex", "gpt-5", 0.5, 1_000);
    spend.run("deleted-session", "claude", null, 0.25, 2_000);
    db.exec("DROP TABLE turn_usage");

    ledger.migrateUsageLedger(db);
    ledger.migrateUsageLedger(db);

    expect(rows()).toEqual([
      { engine: "codex", model: "gpt-5", employee: "worker", source: "cron", at_ms: 1_000, turns: 1, input_tokens: null, cost: 0.5 },
      { engine: "claude", model: null, employee: null, source: "web", at_ms: 2_000, turns: 1, input_tokens: null, cost: 0.25 },
    ]);
  });
});

describe("usageSourceSql", () => {
  const sourceOf = (id: string) => (db.prepare(`SELECT ${ledger.usageSourceSql("s")} AS source FROM sessions s WHERE s.id = ?`).get(id) as { source: string }).source;
  const session = (source: string, extra: Record<string, unknown> = {}) =>
    registry.createSession({ engine: "claude", source, sourceRef: `${source}:${Math.random()}`, ...extra }).id;

  it("names where a session came from", () => {
    const chat = session("web");
    const spawned = session("web", { parentSessionId: chat });
    const onTodo = session("web", { parentSessionId: chat });
    db.prepare("UPDATE sessions SET work_item_id = 'ABC-1' WHERE id = ?").run(onTodo);

    expect([chat, spawned, onTodo, session("delegation"), session("cron"), session("telegram")].map(sourceOf))
      .toEqual(["web", "agent", "todo", "agent", "cron", "connector"]);
    expect([session("calendar"), session("hook")].map(sourceOf)).toEqual(["cron", "cron"]);
  });
});
