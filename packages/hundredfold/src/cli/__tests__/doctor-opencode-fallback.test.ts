import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { doctorFindings } from "../doctor.js";
import { localGateway, opencodeFallbackFindings, remoteReports, type OpencodeFallbackReading } from "../doctor-opencode-fallback.js";
import { detectOpencodeInternalFallbackFindings } from "../../engines/opencode-internal-fallback.js";
import { classifyFallbackPath, fixLine, internalFallbackFixLines } from "../../engines/opencode-internal-fallback-fix.js";

const reading = (extra: Partial<OpencodeFallbackReading> = {}): OpencodeFallbackReading => ({ local: [], remote: [], ...extra });
const text = (findings: ReturnType<typeof opencodeFallbackFindings>): string => findings.map((f) => f.message).join("\n");

describe("doctor's report on an opencode internal fallback", () => {
  it("is ok on a clean host", () => {
    expect(opencodeFallbackFindings(reading())).toEqual([{ level: "ok", message: "opencode has no internal model fallback configured." }]);
  });

  it("names every file to change on this host, in order: migrate first, then remove, then check", () => {
    const found = opencodeFallbackFindings(reading({
      local: [
        { kind: "config-plugin", file: "/p/config/opencode.json", key: "plugin", entry: "opencode-rate-limit@1.4.0" },
        { kind: "plugin-file", path: "/p/config/plugin/model-fallback.js" },
        { kind: "settings", file: "/p/dot/rate-limit-fallback.json" },
      ],
    }));
    expect(found[0]!.level).toBe("problem");
    const lines = found.slice(1).map((f) => f.message.trim());
    expect(lines).toEqual([
      "1. Turn the plugin's settings into a gateway chain first (the command reads rate-limit-fallback.json):",
      "hundredfold fallback migrate-opencode --write",
      "2. Then remove the plugin by hand:",
      "On this host:",
      "- remove `opencode-rate-limit@1.4.0` from `plugin` in /p/config/opencode.json",
      "- delete /p/config/plugin/model-fallback.js",
      '- delete /p/dot/rate-limit-fallback.json, or set "enabled": false in it',
      "3. Run `hundredfold doctor` again: it should report no internal fallback.",
    ]);
  });

  it("names a remote host's files under that host, from the paths it reported", () => {
    const found = opencodeFallbackFindings(reading({
      remote: [{ host: "build-host", sources: ["/r/.config/opencode/opencode.jsonc", "/r/.config/opencode/plugin/model-fallback.js", "/r/.opencode/rate-limit-fallback.json"] }],
    }));
    const out = text(found);
    expect(out).toContain("On build-host:");
    expect(out).toContain("remove the `opencode-rate-limit` (or model-fallback) entry from `plugin` in /r/.config/opencode/opencode.jsonc");
    expect(out).toContain("delete /r/.config/opencode/plugin/model-fallback.js");
    expect(out).toContain('delete /r/.opencode/rate-limit-fallback.json, or set "enabled": false in it');
    expect(out).toContain("copy /r/.opencode/rate-limit-fallback.json from build-host here, then: hundredfold fallback migrate-opencode --file <copy> --write");
    expect(out).not.toContain("On this host");
  });

  it("covers this host and a remote host together, and says when the remote hosts were not read", () => {
    const out = text(opencodeFallbackFindings(reading({
      local: [{ kind: "settings", file: "/l/rate-limit-fallback.json" }],
      remote: [{ host: "other", sources: ["/r/plugin/model-fallback.js"] }],
      remoteNote: "the running gateway did not answer /api/engines (HTTP 401), so remote hosts were not checked",
    })));
    expect(out).toContain("On this host:");
    expect(out).toContain("On other:");
    expect(out).toContain("HTTP 401");
  });

  it("says when there are no settings to migrate", () => {
    const out = text(opencodeFallbackFindings(reading({ local: [{ kind: "plugin-file", path: "/l/plugin/model-fallback.js" }] })));
    expect(out).toContain("No rate-limit-fallback.json was found");
    expect(out).not.toContain("migrate-opencode --write");
  });

  it("says why remote hosts were not checked, also on a clean host", () => {
    const out = text(opencodeFallbackFindings(reading({ remoteNote: "the running gateway could not be asked about remote hosts (fetch failed), so only this host was checked" })));
    expect(out).toContain("opencode has no internal model fallback configured.");
    expect(out).toContain("only this host was checked");
  });

  it("is added to doctor's report only when given a reading", () => {
    const without = doctorFindings({ env: {}, home: "/nowhere", instances: [] });
    const withReading = doctorFindings({ env: {}, home: "/nowhere", instances: [], opencodeFallback: reading() });
    expect(withReading).toHaveLength(without.length + 1);
  });
});

describe("the fix lines", () => {
  it("classify a reported path by what it is", () => {
    expect(classifyFallbackPath("/x/.opencode/rate-limit-fallback.json")).toEqual({ kind: "settings", file: "/x/.opencode/rate-limit-fallback.json" });
    expect(classifyFallbackPath("/x/opencode.json")).toMatchObject({ kind: "config-plugin" });
    expect(classifyFallbackPath("/x/plugin/model-fallback.js")).toEqual({ kind: "plugin-file", path: "/x/plugin/model-fallback.js" });
    expect(classifyFallbackPath("/x/plugins/model-fallback")).toEqual({ kind: "plugin-file", path: "/x/plugins/model-fallback" });
  });

  it("name the 2.x `plugins` key when that is where the entry is", () => {
    expect(fixLine({ kind: "config-plugin", file: "/c/opencode.json", key: "plugins", entry: '{"package":"opencode-rate-limit@1.4.0"}' })).toBe(
      'remove `{"package":"opencode-rate-limit@1.4.0"}` from `plugins` in /c/opencode.json',
    );
    expect(internalFallbackFixLines([{ findings: [] }]).at(-1)).toContain("hundredfold doctor");
  });
});

describe("findings from the files on disk", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-fix-"));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("keep the key, the entry and the path, so the fix names what is really there", () => {
    const config = path.join(root, ".config", "opencode", "opencode.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ plugin: ["x", "opencode-rate-limit@1.4.0"] }));
    const found = detectOpencodeInternalFallbackFindings({ env: {}, home: root });
    expect(found).toEqual([{ kind: "config-plugin", file: config, key: "plugin", entry: "opencode-rate-limit@1.4.0" }]);
    expect(fixLine(found[0]!)).toBe(`remove \`opencode-rate-limit@1.4.0\` from \`plugin\` in ${config}`);
  });
});

describe("doctor's request for the remote hosts' reports", () => {
  const body = { engines: { opencode: { internalFallback: { remote: [{ host: "build-host", sources: ["/r/plugin/model-fallback.js"] }] } } } };
  const ask = (token: string | undefined, fetchImpl: typeof fetch) =>
    remoteReports({ fetchImpl, running: () => ({ running: true }), connection: async () => ({ baseUrl: "http://127.0.0.1:1", token }) });

  it("sends the operator's token and reports the remote hosts", async () => {
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) =>
      new Response(JSON.stringify(body), { status: (init?.headers as Record<string, string>)?.authorization === "Bearer secret-token" ? 200 : 401 })) as unknown as typeof fetch;
    const got = await ask("secret-token", fetchImpl);
    expect(got).toEqual({ remote: body.engines.opencode.internalFallback.remote });
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:1/api/engines");
    expect((init as RequestInit).headers).toEqual({ authorization: "Bearer secret-token" });
  });

  it("sends no Authorization header when there is no token to send", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    const got = await ask(undefined, fetchImpl);
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1].headers).toEqual({});
    expect(got.remoteNote).toContain("HTTP 401");
  });

  it("does not ask a gateway that is not running", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const got = await remoteReports({ fetchImpl, running: () => ({ running: false }) });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(got.remoteNote).toContain("not running");
  });
});

// The first call imports the gateway lifecycle module, which is slow on a loaded host.
describe("doctor's default gateway connection", { timeout: 30_000 }, () => {
  const fileToken = "f".repeat(40);
  const envToken = "e".repeat(40);
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-gateway-"));
    fs.writeFileSync(path.join(home, "config.yaml"), "gateway:\n  port: 7123\n  host: 127.0.0.1\n");
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
  const writeInfo = (token?: string) => fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ port: 7123, ...(token ? { token } : {}) }));
  const connect = (env: NodeJS.ProcessEnv, owns = true) => localGateway({ home, env: { HUNDREDFOLD_HOME: home, ...env }, owns: () => owns });

  it("uses the home's gateway.json token, and the configured port", async () => {
    writeInfo(fileToken);
    expect(await connect({ HUNDREDFOLD_GATEWAY_TOKEN: envToken })).toEqual({ baseUrl: "http://127.0.0.1:7123", token: fileToken });
  });

  it("falls back to the environment's token when gateway.json has none", async () => {
    writeInfo();
    expect((await connect({ HUNDREDFOLD_GATEWAY_TOKEN: envToken })).token).toBe(envToken);
  });

  it("has no token when neither source has one", async () => {
    expect((await connect({})).token).toBeUndefined();
  });

  it("gives no token to a listener that is not this instance's gateway", async () => {
    writeInfo(fileToken);
    expect((await connect({ HUNDREDFOLD_GATEWAY_TOKEN: envToken }, false)).token).toBeUndefined();
  });

  it("sends nothing to a foreign listener on the port", async () => {
    writeInfo(fileToken);
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    await remoteReports({ fetchImpl, running: () => ({ running: true }), connection: () => connect({}, false) });
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1].headers).toEqual({});
  });
});
