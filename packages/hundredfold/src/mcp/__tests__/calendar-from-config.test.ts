import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-mcp-calendar-config-"));
process.env.HUNDREDFOLD_HOME = home;
const { buildTools, calendarEnabledFromConfig } = await import("../server.js");

afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

it.each([
  ["says nothing of it", "", true],
  ["turns it on", "calendar:\n  enabled: true\n", true],
  ["turns it off", "calendar:\n  enabled: false\n", false],
])("agents' tools hold the calendar by config.yaml: one that %s", (_label, block, served) => {
  fs.writeFileSync(path.join(home, "config.yaml"), `gateway:\n  port: 7777\n  host: 127.0.0.1\nengines:\n  default: claude\n  claude:\n    bin: claude\n    model: opus\n${block}`);
  expect(buildTools({ calendarEnabled: calendarEnabledFromConfig() }).some((tool) => tool.name === "calendar")).toBe(served);
});
