import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import { logger } from "../../shared/logger.js";
import type { McpServerStdioConfig, ResolvedMcpConfig } from "../../shared/types.js";
import { stageMcpEnvFiles } from "../env-file.js";

/** The files a turn's MCP env is handed over in go with the turn, and never take its answer or a key with them. */

const sessionDir = path.join(HUNDREDFOLD_HOME, "tmp", "mcp", "env-file");
const server = (env: Record<string, unknown>) => ({ command: "npx", args: [], env }) as unknown as McpServerStdioConfig;
const stage = (mcpServers: Record<string, McpServerStdioConfig>) => stageMcpEnvFiles({ mcpServers } as ResolvedMcpConfig, "env-file", new Set());

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(sessionDir, { recursive: true, force: true });
});

describe("stageMcpEnvFiles", () => {
  it("logs a file it cannot remove instead of failing the finished turn", () => {
    const { cleanup } = stage({ search: server({ ACME_KEY: "sk-one" }) });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    vi.spyOn(fs, "rmSync").mockImplementationOnce(() => { throw new Error("EBUSY: resource busy"); });

    expect(cleanup).not.toThrow();
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("EBUSY"));
  });

  it("leaves no key behind when a later server's env cannot be written", () => {
    const unprintable = Object.create(null) as unknown;
    expect(() => stage({ search: server({ ACME_KEY: "sk-one" }), broken: server({ ACME_OTHER: unprintable }) })).toThrow();
    expect(fs.readdirSync(sessionDir)).toEqual([]);
  });
});
