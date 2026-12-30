import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { CREATE_META_TABLE } from "../../sessions/migrate.js";
import { workGrantsGatewayId } from "../gateway-id.js";

describe("the gateway id of work grants", () => {
  it("is eight hexadecimal characters, made once per database", () => {
    const first = new Database(":memory:");
    const second = new Database(":memory:");
    for (const db of [first, second]) db.exec(CREATE_META_TABLE);
    const id = workGrantsGatewayId(first);
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(workGrantsGatewayId(first)).toBe(id);
    expect(workGrantsGatewayId(second)).not.toBe(id);
  });
});
