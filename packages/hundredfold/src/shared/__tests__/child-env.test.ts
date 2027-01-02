import { afterEach, describe, it, expect } from "vitest";
import path from "node:path";
import { buildEngineChildEnv, isScopedSessionEnvName, resetOpencodeAccountKeysForTest, setOpencodeAccountKeyEnv, setVoiceKeyEnv, voiceKeyEnvironment, withOpencodeAccountKeys } from "../child-env.js";

describe("buildEngineChildEnv", () => {
  // The gateway resolves CLAUDE_CONFIG_DIR against its own cwd; the engine is spawned
  // in the session's working directory. A relative value handed through untouched
  // would name two different directories — seeded consent flags the engine cannot see,
  // transcripts the gateway never finds.
  it("resolves a relative CLAUDE_CONFIG_DIR so the child agrees with the gateway", () => {
    const env = buildEngineChildEnv({ CLAUDE_CONFIG_DIR: "claude-state" });
    expect(env.CLAUDE_CONFIG_DIR).toBe(path.resolve("claude-state"));
  });

  it("leaves an absolute CLAUDE_CONFIG_DIR alone", () => {
    const absolute = path.resolve(path.join("/srv", "claude"));
    const env = buildEngineChildEnv({ CLAUDE_CONFIG_DIR: absolute });
    expect(env.CLAUDE_CONFIG_DIR).toBe(absolute);
  });

  it("does not invent the variable when it is unset", () => {
    const env = buildEngineChildEnv({ PATH: "/usr/bin" });
    expect("CLAUDE_CONFIG_DIR" in env).toBe(false);
  });

  it("still scrubs the engine-private keys", () => {
    const env = buildEngineChildEnv(
      { HUNDREDFOLD_HOME_IDENTITY: "x", HUNDREDFOLD_TAKE_PORT: "1", HUNDREDFOLD_RELAY_SAID: "1", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", KEEP: "yes" },
      { scrubClaudeCode: true },
    );
    expect(env).toEqual({ KEEP: "yes" });
  });

  // An opencode employee session exports its own OPENCODE_CONFIG (the parent
  // session's staged MCP config), password and pid into every child. Without
  // this scrub an opencode engine spawned with no config of its own inherits
  // another session's — so the engine's "no servers, leave opencode's config
  // alone" contract is only true when nobody ran the parent from opencode.
  it("drops opencode's inherited session env only when asked, and only the exact names", () => {
    const base = {
      OPENCODE: "1",
      OPENCODE_CONFIG: "/parent/session/tmp/opencode.json",
      OPENCODE_PID: "4242",
      OPENCODE_SERVER_PASSWORD: "secret",
      // Operator settings, not session plumbing: these must survive the scrub.
      OPENCODE_CONFIG_DIR: "/home/me/.config/opencode",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      KEEP: "yes",
    };
    // Default: untouched, so a caller that does not opt in keeps everything.
    expect(buildEngineChildEnv(base).OPENCODE_CONFIG).toBe(base.OPENCODE_CONFIG);
    // Asked: the four session keys go; the operator's OPENCODE_* stay.
    expect(buildEngineChildEnv(base, { scrubOpencode: true })).toEqual({
      OPENCODE_CONFIG_DIR: base.OPENCODE_CONFIG_DIR,
      OPENCODE_DISABLE_AUTOUPDATE: base.OPENCODE_DISABLE_AUTOUPDATE,
      KEEP: "yes",
    });
  });
});

describe("buildEngineChildEnv for a department-scoped session", () => {
  const gateway = {
    PATH: "/usr/bin", HOME: "/home/op", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", XDG_RUNTIME_DIR: "/run/user/1",
    https_proxy: "http://proxy.invalid:3128", HUNDREDFOLD_HOME: "/srv/instance", HUNDREDFOLD_GATEWAY_URL: "http://127.0.0.1:1", HUNDREDFOLD_BINDING_HOME: "/srv/instance",
    CLAUDE_CONFIG_DIR: "/home/op/.claude", ANTHROPIC_MODEL: "sonnet", DISABLE_TELEMETRY: "1",
    ALPHA_API_KEY: "alpha-secret", GITHUB_TOKEN: "github-secret", ANTHROPIC_API_KEY: "api-secret", NODE_OPTIONS: "--inspect",
  };

  it("keeps only the allow-list, dropping every other variable the gateway holds", () => {
    const env = buildEngineChildEnv(gateway, { scopedSession: true });
    expect(Object.keys(env).sort()).toEqual([
      "ANTHROPIC_MODEL", "CLAUDE_CONFIG_DIR", "DISABLE_TELEMETRY", "HOME", "HUNDREDFOLD_BINDING_HOME", "HUNDREDFOLD_GATEWAY_URL", "HUNDREDFOLD_HOME",
      "LANG", "LC_ALL", "PATH", "XDG_RUNTIME_DIR", "https_proxy",
    ]);
  });

  it("leaves an unscoped session's environment whole", () => {
    expect(buildEngineChildEnv(gateway)).toEqual(gateway);
  });

  it("matches names case-insensitively, as Windows does", () => {
    expect(isScopedSessionEnvName("Path")).toBe(true);
    expect(isScopedSessionEnvName("SystemRoot")).toBe(true);
    expect(isScopedSessionEnvName("Alpha_Api_Key")).toBe(false);
  });
});

describe("opencode account keys", () => {
  const gatewayEnv = { PATH: "/usr/bin", GO_B_KEY: "sk-secret-b", GO_C_KEY: "sk-secret-c", KEEP: "yes" };

  afterEach(() => setOpencodeAccountKeyEnv([]));

  it("keeps a declared account's key out of claude, codex, pi and every other engine child", () => {
    setOpencodeAccountKeyEnv(["GO_B_KEY", "GO_C_KEY"]);
    const children = [
      buildEngineChildEnv(gatewayEnv),
      buildEngineChildEnv(gatewayEnv, { scrubClaudeCode: true }),
      buildEngineChildEnv(gatewayEnv, { scrubClaudeCode: true, scrubCodex: true }),
      buildEngineChildEnv(gatewayEnv, { scrubClaudeCode: true, scrubCodex: true, scrubOpencode: true }),
    ];
    for (const env of children) {
      expect(env).not.toHaveProperty("GO_B_KEY");
      expect(env).not.toHaveProperty("GO_C_KEY");
      expect(env.KEEP).toBe("yes");
    }
  });

  it("keeps it out of a scoped session's MCP and tool children, even when the variable is allow-listed by prefix", () => {
    setOpencodeAccountKeyEnv(["XDG_KEY"]);
    const env = buildEngineChildEnv({ ...gatewayEnv, XDG_KEY: "sk-secret-x" }, { scopedSession: true });
    expect(env).not.toHaveProperty("XDG_KEY");
    expect(env).not.toHaveProperty("GO_B_KEY");
  });

  it("passes the variable through when no account declares it, and again once the declaration is cleared", () => {
    expect(buildEngineChildEnv(gatewayEnv).GO_B_KEY).toBe("sk-secret-b");
    setOpencodeAccountKeyEnv(["GO_B_KEY"]);
    expect(buildEngineChildEnv(gatewayEnv)).not.toHaveProperty("GO_B_KEY");
    setOpencodeAccountKeyEnv([]);
    expect(buildEngineChildEnv(gatewayEnv).GO_B_KEY).toBe("sk-secret-b");
  });
});

describe("voice provider keys", () => {
  const gatewayEnv = (): NodeJS.ProcessEnv => ({ PATH: "/usr/bin", VOICE_KEY: "sk-voice-secret", KEEP: "yes" });

  afterEach(() => resetOpencodeAccountKeysForTest());

  it("keeps a named voice key out of every engine child, scoped sessions included", () => {
    setVoiceKeyEnv(["VOICE_KEY"], {});
    const env = gatewayEnv();
    const children = [
      buildEngineChildEnv(env),
      buildEngineChildEnv(env, { scrubClaudeCode: true, scrubCodex: true, scrubOpencode: true }),
      buildEngineChildEnv(env, { scopedSession: true }),
    ];
    for (const child of children) expect(child).not.toHaveProperty("VOICE_KEY");
    expect(children[0].KEEP).toBe("yes");
  });

  it("takes the key out of the gateway's own environment but still resolves it for the gateway", () => {
    const env = gatewayEnv();
    setVoiceKeyEnv(["VOICE_KEY"], env);
    expect(env).not.toHaveProperty("VOICE_KEY");
    expect(voiceKeyEnvironment(env).VOICE_KEY).toBe("sk-voice-secret");
    expect(buildEngineChildEnv(env)).not.toHaveProperty("VOICE_KEY");
  });

  it("hands the key to the gateway's own successor, and to nothing else", () => {
    setVoiceKeyEnv(["VOICE_KEY"], gatewayEnv());
    expect(withOpencodeAccountKeys({ PATH: "/usr/bin" }).VOICE_KEY).toBe("sk-voice-secret");
  });

  it("puts a key back in the environment when the config stops naming it, so it is readable and reaches a successor", () => {
    const env = gatewayEnv();
    setVoiceKeyEnv(["VOICE_KEY"], env);
    expect(env).not.toHaveProperty("VOICE_KEY");
    setVoiceKeyEnv([], env);
    expect(env.VOICE_KEY).toBe("sk-voice-secret");
    expect(voiceKeyEnvironment(env).VOICE_KEY).toBe("sk-voice-secret");
    expect(withOpencodeAccountKeys(env).VOICE_KEY).toBe("sk-voice-secret");
    // No longer named, so no longer withheld from children.
    expect(buildEngineChildEnv(env).VOICE_KEY).toBe("sk-voice-secret");
  });

  it("does not overwrite a value the environment has been given since", () => {
    const env = gatewayEnv();
    setVoiceKeyEnv(["VOICE_KEY"], env);
    env.VOICE_KEY = "sk-newer";
    setVoiceKeyEnv([], env);
    expect(env.VOICE_KEY).toBe("sk-newer");
  });
});
