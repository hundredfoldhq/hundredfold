import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
// The host's Claude Code is not under test: say it cannot skip the instructions above the stage directory.
vi.mock("../../shared/claude-md-excludes.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/claude-md-excludes.js")>()),
  scopedClaudeProblem: () => "this Claude Code cannot skip the instructions above the stage directory",
}));

import { sessionOf, startScopedHarness } from "./department-scope-harness.js";
import { scopedOpencodeSpecFor, confinedScopedMcp } from "../../engines/opencode-scoped-session.js";
import { cleanEnv } from "../../engines/opencode-launch.js";
import { resolvedStageDir } from "../department-stage/stage.js";
import { departmentStageDir } from "../department-scope/paths.js";
import { localScopedClaudeRefusal, refuseScopedTurn } from "../../sessions/turn/scoped-turn.js";
import type { ResolvedMcpConfig } from "../../shared/types.js";

/**
 * What a department-scoped opencode session is given: its department and stage directory from the session's own
 * binding (the derivation its cwd and turn gate use), its skills from the department's definition, an MCP set held to
 * the department's, and a process environment from the scoped allow-list.
 */

let scoped: Awaited<ReturnType<typeof sessionOf>>;
let open: Awaited<ReturnType<typeof sessionOf>>;

beforeAll(async () => {
  await startScopedHarness();
  scoped = await sessionOf("side-dev");
  open = await sessionOf("eng-dev");
});

describe.skipIf(process.platform === "win32")("scopedOpencodeSpecFor", () => {
  it("is the session's department, its stage directory as the engine sees it and the skills its definition lists", () => {
    const spec = scopedOpencodeSpecFor(scoped.id)!;
    expect(spec.department).toBe("side-project");
    expect(spec.stageDir).toBe(resolvedStageDir("side-project"));
    expect(path.basename(spec.stageDir)).toBe(path.basename(departmentStageDir("side-project")));
    expect(spec.skills).toEqual(["dev-workflow"]);
  });

  it("is nothing for a session that is not scoped, or no session at all", () => {
    expect(scopedOpencodeSpecFor(open.id)).toBeUndefined();
    expect(scopedOpencodeSpecFor(undefined)).toBeUndefined();
    expect(scopedOpencodeSpecFor("no-such-session")).toBeUndefined();
  });

  it("holds the MCP set to the department's once more: the built-in server stays, a company server goes", () => {
    const mcp = { mcpServers: { hundredfold: { command: "node" }, "company-crm": { command: "node", env: { KEY: "secret" } } } } as unknown as ResolvedMcpConfig;
    const spec = scopedOpencodeSpecFor(scoped.id);
    expect(Object.keys(confinedScopedMcp(mcp, spec)!.mcpServers)).toEqual(["hundredfold"]);
    expect(confinedScopedMcp(mcp, undefined)).toBe(mcp);
  });
});

describe.skipIf(process.platform === "win32")("a scoped opencode process's environment", () => {
  const dirs = { configHome: "/run/scoped/config", home: "/run/scoped/home" };

  it("keeps only the scoped allow-list of the gateway's, drops its configuration inputs, and carries the session's markers", () => {
    // The suite may run inside a department session that carries its own markers.
    vi.stubEnv("HUNDREDFOLD_DEPARTMENT", undefined);
    vi.stubEnv("COMPANY_API_KEY", "gateway-only");
    vi.stubEnv("OPENAI_API_KEY", "gateway-provider-key");
    vi.stubEnv("OPENCODE_CONFIG_DIR", "/operator/opencode");
    vi.stubEnv("OPENCODE_PERMISSION", '{"*":"allow"}');
    vi.stubEnv("OPENCODE_CONFIG_CONTENT", '{"permission":{"bash":"allow"}}');
    try {
      const env = cleanEnv(scoped.id, { disableFff: true, disableSubagents: true, scoped: dirs });
      expect(env).not.toHaveProperty("COMPANY_API_KEY");
      expect(env).not.toHaveProperty("OPENAI_API_KEY");
      expect(env).not.toHaveProperty("OPENCODE_CONFIG_DIR");
      expect(env).not.toHaveProperty("OPENCODE_PERMISSION");
      expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({ permission: { subagent: "deny", task: "deny" } });
      expect(env).toMatchObject({
        HUNDREDFOLD_SESSION_ID: scoped.id,
        HUNDREDFOLD_DEPARTMENT: "side-project",
        HUNDREDFOLD_EMPLOYEE: "side-dev",
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_CLAUDE_CODE: "1",
        OPENCODE_DISABLE_FFF: "1",
        XDG_CONFIG_HOME: "/run/scoped/config",
        OPENCODE_TEST_HOME: "/run/scoped/home",
      });
      expect(env.HOME).toBe(process.env.HOME);
      // The same call for an unscoped session keeps what an operator set, as it always did.
      const plain = cleanEnv(open.id, { disableFff: true, disableSubagents: false });
      expect(plain.OPENAI_API_KEY).toBe("gateway-provider-key");
      expect(plain).not.toHaveProperty("HUNDREDFOLD_DEPARTMENT");
      expect(plain).not.toHaveProperty("OPENCODE_TEST_HOME");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe.skipIf(process.platform === "win32")("the Claude-only gates on a scoped session", () => {
  it("asks nothing of Claude Code for a turn on opencode, and still prepares the stage directory for it", () => {
    expect(refuseScopedTurn(scoped, "claude")).toMatch(/cannot start a turn: this Claude Code cannot skip/);
    expect(refuseScopedTurn(scoped, "opencode")).toBeUndefined();
    expect(refuseScopedTurn({ ...scoped, engine: "opencode" }, undefined)).toBeUndefined();
    expect(fs.existsSync(path.join(resolvedStageDir("side-project"), "CLAUDE.md"))).toBe(true);
  });

  it("asks nothing of Claude Code for a session that runs on opencode (its terminal starts opencode)", () => {
    expect(localScopedClaudeRefusal({ ...scoped, engine: "claude" }, "claude")).toMatch(/cannot start Claude Code: this Claude Code cannot skip/);
    expect(localScopedClaudeRefusal({ ...scoped, engine: "opencode" }, "claude")).toBeNull();
  });
});
