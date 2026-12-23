import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** A `--json` command's stdout is its answer and nothing else: what the gateway's libraries log goes to stderr. */

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-json-stdout-"));
process.env.HUNDREDFOLD_HOME = home;
fs.writeFileSync(path.join(home, "config.yaml"), "gateway:\n  port: 7798\nengines:\n  default: claude\n  claude: {}\n");

const log = vi.hoisted(() => ({ info: undefined as undefined | ((message: string) => void) }));
vi.mock("../../shared/runtime-guard.js", () => ({ assertNativeRuntime: vi.fn(), repairNodePtySpawnHelper: vi.fn() }));
vi.mock("../limits.js", () => ({
  runLimits: async () => {
    log.info!("opencode model discovery: 3 model(s)");
    console.log(JSON.stringify({ engines: {} }));
  },
}));

const { buildProgram } = await import("../../../bin/hundredfold.js");

let stdout: string[];
let stderr: string[];

beforeAll(async () => {
  log.info = (await import("../../shared/logger.js")).logger.info;
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { stdout.push(args.map(String).join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { stderr.push(args.map(String).join(" ")); });
});

afterAll(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("--json", () => {
  it("leaves stdout to the JSON and sends log lines to stderr", async () => {
    stdout = [];
    stderr = [];

    await buildProgram().parseAsync(["node", "hundredfold", "limits", "--json"]);

    expect(stdout).toEqual([JSON.stringify({ engines: {} })]);
    expect(stderr.join("\n")).toContain("opencode model discovery: 3 model(s)");
  });
});
