import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opencode's discovery waits for the gateway's own install to hold opencode's lock, but the refresh counts as begun at
 * once: a turn that arrives meanwhile waits for the account models and effort levels rather than being refused.
 */

vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { effortLevelsPending, opencodeClonesPending } from "../../shared/opencode-catalogue.js";
import { refreshOpencodeModels } from "../../shared/models.js";
import type { HundredfoldConfig } from "../../shared/types.js";

let root: string;

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-order-")); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32")("an opencode refresh told to wait", () => {
  it("is pending straight away and starts no opencode until it may", async () => {
    const ran = path.join(root, "ran");
    const bin = path.join(root, "opencode");
    fs.writeFileSync(bin, `#!${process.execPath}\nrequire("fs").appendFileSync(${JSON.stringify(ran)}, process.argv[2] + "\\n"); console.log("opencode/big-pickle");\n`, { mode: 0o755 });
    const config = { engines: { default: "opencode", opencode: { bin } } } as unknown as HundredfoldConfig;
    let go = () => {};
    const refresh = refreshOpencodeModels(config, { after: new Promise<void>((resolve) => { go = resolve; }) });
    expect(opencodeClonesPending("base")).toBe(true);
    expect(effortLevelsPending("opencode", "opencode/big-pickle")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(fs.existsSync(ran)).toBe(false);
    go();
    await refresh;
    expect(fs.readFileSync(ran, "utf8")).toContain("models");
  });
});
