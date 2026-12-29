import { describe, expect, it } from "vitest";
import type { ResolvedMcpConfig } from "../../shared/types.js";
import { envName } from "../../shared/codename-env.js";
import { buildMuseViewArgs, buildMuseViewMcp } from "../musecode-view-args.js";

const P = envName("MCP_");
const ID = "01a13fb8-5801-7983-8ae6-77432f86606b";
const RULES_OFF = ["-c", "context.foreign_personal_rules=false", "-c", "context.foreign_personal_skills=false"];

describe("buildMuseViewArgs", () => {
  it("resumes the session's conversation", () => {
    expect(buildMuseViewArgs({ engineSessionId: ID }).args).toEqual(["resume", ID, "--disable-sandbox", "--trust-workspace", ...RULES_OFF]);
  });

  it("opens a fresh TUI when there is no conversation yet", () => {
    expect(buildMuseViewArgs({}).args).toEqual(["--disable-sandbox", "--trust-workspace", ...RULES_OFF]);
  });

  it("puts the model before, and the agent's own flags after, everything the gateway adds", () => {
    const { args } = buildMuseViewArgs({ engineSessionId: ID, model: "muse-spark-1.2", cliFlags: ["--provider", "echo"] });
    expect(args).toEqual(["resume", ID, "--disable-sandbox", "--trust-workspace", ...RULES_OFF, "--model", "muse-spark-1.2", "--provider", "echo"]);
  });
});

describe("buildMuseViewMcp", () => {
  const resolved = {
    mcpServers: {
      hundredfold: { command: "/usr/bin/node", args: ["/opt/hundredfold/server-entry.js"], env: { HUNDREDFOLD_HOME: "/home/x/.hundredfold", HUNDREDFOLD_SESSION_ID: "s-1", EMPTY: "" } },
      remote: { url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer sekrit-token" } },
      "bad.name": { command: "/bin/true" },
    },
  } as unknown as ResolvedMcpConfig;

  it("names each server in its own -c, as optional as a turn's host has it, with every env and header value a reference", () => {
    const { flags, env, skipped } = buildMuseViewMcp(resolved);
    expect(flags.filter((f) => f === "-c")).toHaveLength(2);
    const hundredfold = JSON.parse(flags[1].replace("mcpServers.hundredfold=", ""));
    expect(flags[1]).toMatch(/^mcpServers\.hundredfold=/);
    expect(hundredfold).toEqual({
      transport: "stdio",
      command: "/usr/bin/node",
      args: ["/opt/hundredfold/server-entry.js"],
      env: { HUNDREDFOLD_HOME: `\${${P}1}`, HUNDREDFOLD_SESSION_ID: `\${${P}2}` },
      mode: "optional",
    });
    expect(JSON.parse(flags[3].replace("mcpServers.remote=", ""))).toEqual({
      transport: "streamableHttp",
      url: "https://mcp.example.test/mcp",
      headers: { Authorization: `\${${P}3}` },
      mode: "optional",
    });
    expect(env).toEqual({ [`${P}1`]: "/home/x/.hundredfold", [`${P}2`]: "s-1", [`${P}3`]: "Bearer sekrit-token" });
    expect(skipped).toEqual(["bad.name"]);
  });

  it("never puts a value on the command line", () => {
    const { args, env } = buildMuseViewArgs({ engineSessionId: ID, resolvedMcp: resolved });
    const joined = args.join(" ");
    for (const value of Object.values(env)) expect(joined).not.toContain(value);
    expect(joined).not.toContain("sekrit-token");
  });

  it("escapes `$` in a value, which Muse expands a second time after resolving the reference", () => {
    const { env } = buildMuseViewMcp({ mcpServers: { s: { command: "/bin/x", env: { A: "pre${NOPE}post", B: "a$b" } } } } as unknown as ResolvedMcpConfig);
    expect(env).toEqual({ [`${P}1`]: "pre$${NOPE}post", [`${P}2`]: "a$$b" });
  });

  it("adds nothing for a session with no servers", () => {
    expect(buildMuseViewMcp(undefined)).toEqual({ flags: [], env: {}, skipped: [] });
    expect(buildMuseViewMcp({ mcpServers: {} })).toEqual({ flags: [], env: {}, skipped: [] });
  });
});
