import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CLAUDE_CONTROL_ARGS, claudeControlEnv, claudeControlRequest, controlResponseInOutput } from "../claude-cli-control.js";
import { claudeProfileFromDir } from "../claude-profile.js";
import { installFakeClaude, processAlive, removeFakeClaude, type FakeClaude } from "./helpers/fake-claude-cli.js";

/** The CLI is a stand-in script (helpers/fake-claude-cli.ts): a shebang cannot run on Windows. */
describe.skipIf(process.platform === "win32")("a one-shot control request to the Claude CLI", () => {
  let fake: FakeClaude;
  let scratch: string;

  beforeAll(() => {
    fake = installFakeClaude();
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-control-profile-"));
  });
  afterAll(() => {
    removeFakeClaude(fake);
    fs.rmSync(scratch, { recursive: true, force: true });
  });
  afterEach(() => {
    fake.set({});
    fake.reset();
  });

  it("sends one initialize control_request over stream-json and returns the answer's payload", async () => {
    fake.set({ control: { initialize: { models: [{ value: "opus" }], marker: 1 } } });

    const result = await claudeControlRequest({ bin: fake.bin, subtype: "initialize" });

    expect(result).toEqual({ ok: true, response: { models: [{ value: "opus" }], marker: 1 } });
    const [launch] = fake.launches();
    expect(launch!.argv).toEqual([...CLAUDE_CONTROL_ARGS]);
    // Pinned: the read starts no MCP server and runs no hook of the operator's, whatever the config dir holds.
    expect(launch!.argv).toEqual([
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
      "--strict-mcp-config", "--settings", '{"disableAllHooks":true}',
    ]);
    expect(launch!.argv).toEqual(expect.arrayContaining(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]));
    // The CLI refuses an OAuth login under --bare, so it is never passed.
    expect(launch!.argv).not.toContain("--bare");
    expect(launch!.request).toMatchObject({ type: "control_request", request: { subtype: "initialize" } });
    expect(typeof launch!.request!.request_id).toBe("string");
  });

  it("answers only for its own request id, ignoring other lines on stdout", async () => {
    // The stand-in writes a system line and another request's response before the one asked for.
    fake.set({ control: { get_usage: { rate_limits: { five_hour: { utilization: 3 } } } } });
    const result = await claudeControlRequest({ bin: fake.bin, subtype: "get_usage" });
    expect(result).toEqual({ ok: true, response: { rate_limits: { five_hour: { utilization: 3 } } } });
  });

  it("runs in a scratch directory outside the gateway's, removed afterwards", async () => {
    fake.set({ control: { initialize: {} } });
    await claudeControlRequest({ bin: fake.bin, subtype: "initialize" });
    const cwd = fake.launches()[0]!.cwd;
    expect(fs.realpathSync(path.dirname(cwd))).toBe(fs.realpathSync(os.tmpdir()));
    expect(cwd).not.toBe(process.cwd());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fs.existsSync(cwd)).toBe(false);
  });

  it("reports an older release's unsupported_request as unsupported, other errors as error", async () => {
    fake.set({ unsupported: ["get_usage"], failing: ["initialize"] });
    expect(await claudeControlRequest({ bin: fake.bin, subtype: "get_usage" })).toEqual({ ok: false, reason: "unsupported" });
    expect(await claudeControlRequest({ bin: fake.bin, subtype: "initialize" })).toEqual({ ok: false, reason: "error" });
  });

  describe("fails closed, never throws", () => {
    it("with no binary", async () => {
      expect(await claudeControlRequest({ bin: path.join(scratch, "no-such-claude"), subtype: "initialize" })).toEqual({ ok: false, reason: "unavailable" });
    });

    it("when the CLI exits non-zero without answering", async () => {
      fake.set({ behaviour: "exit1" });
      expect(await claudeControlRequest({ bin: fake.bin, subtype: "initialize" })).toEqual({ ok: false, reason: "exited" });
    });

    it("when its output is not a control_response", async () => {
      fake.set({ behaviour: "garbage" });
      expect(await claudeControlRequest({ bin: fake.bin, subtype: "initialize" })).toEqual({ ok: false, reason: "exited" });
    });

    it("on a hang: times out and the child is terminated", async () => {
      fake.set({ behaviour: "hang" });
      const result = await claudeControlRequest({ bin: fake.bin, subtype: "initialize", timeoutMs: 300 });
      expect(result).toEqual({ ok: false, reason: "timeout" });
      expect(processAlive(fake.launches()[0]!.pid)).toBe(false);
    });

    it("on a child that ignores SIGTERM: it is killed after the grace period", { timeout: 15_000 }, async () => {
      fake.set({ behaviour: "stubborn" });
      const result = await claudeControlRequest({ bin: fake.bin, subtype: "initialize", timeoutMs: 300 });
      expect(result).toEqual({ ok: false, reason: "timeout" });
      expect(processAlive(fake.launches()[0]!.pid)).toBe(false);
    });
  });

  describe("accounts", () => {
    it("runs the default account with the environment it was given: its config dir and token as inherited", async () => {
      fake.set({ control: { initialize: {} } });
      await claudeControlRequest({
        bin: fake.bin,
        subtype: "initialize",
        env: { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: scratch, CLAUDE_CODE_OAUTH_TOKEN: "default-account-token" },
      });
      await claudeControlRequest({ bin: fake.bin, subtype: "initialize", env: { PATH: process.env.PATH } });
      const [inherited, bare] = fake.launches();
      expect(inherited).toMatchObject({ configDir: scratch, oauthEnv: "default-account-token" });
      expect(bare!.configDir).toBeNull();
    });

    it("never starts the CLI as an API key or a gateway the environment names, for either account", async () => {
      fake.set({ control: { initialize: {} } });
      const env = { PATH: process.env.PATH, ANTHROPIC_API_KEY: "key", ANTHROPIC_AUTH_TOKEN: "token", ANTHROPIC_BASE_URL: "http://elsewhere.test" };
      await claudeControlRequest({ bin: fake.bin, subtype: "initialize", env });
      await claudeControlRequest({ bin: fake.bin, subtype: "initialize", env, profile: claudeProfileFromDir(scratch) });
      expect(fake.launches().map((launch) => launch.anthropicEnv)).toEqual([[], []]);
      for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]) {
        expect(claudeControlEnv(null, env), name).not.toHaveProperty(name);
        expect(claudeControlEnv(claudeProfileFromDir(scratch), env), name).not.toHaveProperty(name);
      }
      expect(claudeControlEnv(null, env).PATH).toBe(process.env.PATH);
    });

    it("runs a named profile under its own CLAUDE_CONFIG_DIR, without the default account's inherited token", async () => {
      fake.set({ control: { initialize: {} } });
      const profile = claudeProfileFromDir(scratch);

      await claudeControlRequest({
        bin: fake.bin,
        subtype: "initialize",
        profile,
        env: { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: "/the/default/accounts/dir", CLAUDE_CODE_OAUTH_TOKEN: "default-account-token" },
      });

      const [launch] = fake.launches();
      expect(launch!.configDir).toBe(profile.dir);
      expect(launch!.oauthEnv).toBeNull();
    });

    it("does not start the CLI for a profile whose directory does not exist, which it would create", async () => {
      const profile = claudeProfileFromDir(path.join(scratch, "never-created"));
      expect(await claudeControlRequest({ bin: fake.bin, subtype: "initialize", profile })).toEqual({ ok: false, reason: "unavailable" });
      expect(fake.launches()).toEqual([]);
      expect(fs.existsSync(path.join(scratch, "never-created"))).toBe(false);
    });
  });
});

describe("controlResponseInOutput", () => {
  const line = (body: unknown) => JSON.stringify({ type: "control_response", response: body });

  it("finds the answer to the id among other lines", () => {
    const out = [
      JSON.stringify({ type: "system" }),
      "junk",
      line({ request_id: "other", subtype: "success", response: { no: true } }),
      line({ request_id: "mine", subtype: "success", response: { yes: true } }),
    ].join("\n");
    expect(controlResponseInOutput(out, "mine")).toEqual({ ok: true, response: { yes: true } });
  });

  it("reads an error and an unsupported request, and an answer that is missing", () => {
    expect(controlResponseInOutput(line({ request_id: "a", subtype: "error", error: "x" }), "a")).toEqual({ ok: false, reason: "error" });
    expect(controlResponseInOutput(line({ request_id: "a", subtype: "error", error_code: "unsupported_request" }), "a")).toEqual({ ok: false, reason: "unsupported" });
    expect(controlResponseInOutput(line({ request_id: "b", subtype: "success", response: {} }), "a")).toBeUndefined();
    expect(controlResponseInOutput(line({ request_id: "a", subtype: "success", response: "text" }), "a")).toEqual({ ok: false, reason: "error" });
    expect(controlResponseInOutput("", "a")).toBeUndefined();
  });
});
