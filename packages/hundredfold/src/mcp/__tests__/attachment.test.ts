import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HUNDREDFOLD_ATTACH_DEFAULT,
  decideHundredfoldAttachment,
  hundredfoldAttachGloballyOn,
  anyEmployeeForcesHundredfold,
  getHundredfoldAttachGate,
  setHundredfoldAttachGate,
  runHundredfoldAuthedSmokeTest,
  armHundredfoldAttachGate,
  settleHundredfoldAttachGate,
  holdForBootAttachArm,
  hundredfoldAttachVerdictPending,
  SMOKE_NOTIFY_AFTER_FAILURES,
  readGatewayJsonToken,
} from "../attachment.js";
import type { Employee, McpGlobalConfig } from "../../shared/types.js";
import { envAliases } from "../../shared/codename-env.js";

/**
 * GRS-017e — default-attachment MACHINERY (built; default NOT flipped), plus
 * the GRS-017e-fix hardening (codex adversarial review, 3 findings):
 *
 *   The authed smoke gate is a MANDATORY CONJUNCT of every positive attach
 *   decision — no arm (master on, employee pilot, future default-on) can
 *   route around it, and an UNARMED gate fails CLOSED (finding 1). Arming
 *   covers `hundredfoldMcp: true` pilots via an org scan and fails closed while a
 *   probe is in flight, so hot-reload can never serve a stale-ok verdict
 *   (finding 2). The probe's token lookup uses the instance-aware HUNDREDFOLD_HOME
 *   (finding 3).
 *
 * The shipped default is pinned OFF (HUNDREDFOLD_ATTACH_DEFAULT === false): with
 * `mcp.gateway.enabled` absent/false and no per-employee force-on, the
 * decision is NO for every combination — today's behavior, byte-identical,
 * zero probes. Flipping default-on at merge time is the ONE-LINE constant
 * change; exactly one test below (named "THE FLIP LINE") pins it.
 */

const emp = (extra: Partial<Employee> = {}): Employee =>
  ({ name: "e", displayName: "E", department: "d", rank: "senior", engine: "codex", model: "m", persona: "p", ...extra }) as Employee;

/** A passed gate — required for ANY positive decision since the fix. */
const OK = { ok: true as const };

afterEach(() => setHundredfoldAttachGate(null));

describe("HUNDREDFOLD_ATTACH_DEFAULT — THE FLIP LINE", () => {
  it("is ON for upgraded instances that do not yet have an mcp block", () => {
    expect(HUNDREDFOLD_ATTACH_DEFAULT).toBe(true);
  });
});

describe("decideHundredfoldAttachment — default-on upgrade behavior", () => {
  it("attaches on capable engines when the mcp block is absent and the smoke gate passed", () => {
    for (const globalMcp of [undefined, {} as McpGlobalConfig, { gateway: {} } as McpGlobalConfig]) {
      for (const engine of [undefined, "claude", "codex", "hermes", "grok", "antigravity"]) {
        expect(decideHundredfoldAttachment({ globalMcp, engine, gate: OK }).attach).toBe(true);
      }
    }
  });

  it("keeps explicit global and employee opt-outs as kill switches", () => {
    expect(decideHundredfoldAttachment({ globalMcp: { gateway: { enabled: false } } as McpGlobalConfig, engine: "codex", gate: OK }).attach).toBe(false);
    expect(decideHundredfoldAttachment({ globalMcp: undefined, employee: emp({ hundredfoldMcp: false }), engine: "codex", gate: OK }).attach).toBe(false);
    expect(decideHundredfoldAttachment({ globalMcp: undefined, employee: emp({ mcp: false }), engine: "codex", gate: OK }).attach).toBe(false);
    expect(decideHundredfoldAttachment({ globalMcp: undefined, employee: emp({ mcp: ["search"] }), engine: "codex", gate: OK }).attach).toBe(false);
  });
});

describe("decideHundredfoldAttachment — master switch (gate passed)", () => {
  const ON: McpGlobalConfig = { gateway: { enabled: true } } as McpGlobalConfig;

  it("enabled: true attaches for capable engines and engine-undefined (caller-gated) calls", () => {
    expect(decideHundredfoldAttachment({ globalMcp: ON, gate: OK }).attach).toBe(true);
    for (const engine of ["antigravity", "claude", "codex", "hermes", "grok", "pi"]) {
      expect(decideHundredfoldAttachment({ globalMcp: ON, engine, gate: OK }).attach).toBe(true);
    }
  });

  it("an MCP-incapable engine NEVER attaches, whatever the flags say (hard capability gate)", () => {
    for (const engine of ["unknown", ""]) {
      const d = decideHundredfoldAttachment({ globalMcp: ON, engine, employee: emp({ hundredfoldMcp: true }), gate: OK });
      expect(d.attach).toBe(false);
      expect(d.reason).toContain("MCP-capable");
    }
  });

  it("enabled: false is a GLOBAL KILL SWITCH — beats per-employee force-on", () => {
    const OFF: McpGlobalConfig = { gateway: { enabled: false } } as McpGlobalConfig;
    const d = decideHundredfoldAttachment({ globalMcp: OFF, engine: "codex", employee: emp({ hundredfoldMcp: true }), gate: OK });
    expect(d.attach).toBe(false);
    expect(d.reason).toContain("kill switch");
  });
});

describe("decideHundredfoldAttachment — per-engine opt-out (mcp.gateway.engines)", () => {
  const cfg = (engines: Record<string, boolean>): McpGlobalConfig =>
    ({ gateway: { enabled: true, engines } }) as McpGlobalConfig;

  it("engines.<name>: false opts that engine out; others unaffected", () => {
    const c = cfg({ grok: false });
    expect(decideHundredfoldAttachment({ globalMcp: c, engine: "grok", gate: OK }).attach).toBe(false);
    expect(decideHundredfoldAttachment({ globalMcp: c, engine: "codex", gate: OK }).attach).toBe(true);
    expect(decideHundredfoldAttachment({ globalMcp: c, engine: "claude", gate: OK }).attach).toBe(true);
  });

  it("a known-broken engine beats per-employee force-on (correctness over preference)", () => {
    const d = decideHundredfoldAttachment({ globalMcp: cfg({ codex: false }), engine: "codex", employee: emp({ hundredfoldMcp: true }), gate: OK });
    expect(d.attach).toBe(false);
    expect(d.reason).toContain("engine");
  });

  it("engines.<name>: true is redundant but harmless; engine-undefined calls skip per-engine checks", () => {
    expect(decideHundredfoldAttachment({ globalMcp: cfg({ codex: true }), engine: "codex", gate: OK }).attach).toBe(true);
    // No engine named: the caller (manager/api) already gated capability; a
    // per-engine opt-out cannot apply without a name.
    expect(decideHundredfoldAttachment({ globalMcp: cfg({ codex: false }), gate: OK }).attach).toBe(true);
  });
});

describe("decideHundredfoldAttachment — per-employee override (gate passed)", () => {
  const ON: McpGlobalConfig = { gateway: { enabled: true } } as McpGlobalConfig;

  it("hundredfoldMcp: false force-detaches even when the master is on", () => {
    const d = decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", employee: emp({ hundredfoldMcp: false }), gate: OK });
    expect(d.attach).toBe(false);
  });

  it("hundredfoldMcp: true explicitly force-attaches (single-employee override)", () => {
    expect(decideHundredfoldAttachment({ globalMcp: {} as McpGlobalConfig, engine: "codex", employee: emp({ hundredfoldMcp: true }), gate: OK }).attach).toBe(true);
    // Even with NO mcp: section at all — the pilot needs no other MCP config.
    expect(decideHundredfoldAttachment({ globalMcp: undefined, engine: "codex", employee: emp({ hundredfoldMcp: true }), gate: OK }).attach).toBe(true);
  });

  it("hundredfoldMcp (specific) beats the general mcp field: force-on wins over mcp:false and a hundredfold-less allowlist", () => {
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", employee: emp({ hundredfoldMcp: true, mcp: false }), gate: OK }).attach).toBe(true);
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", employee: emp({ hundredfoldMcp: true, mcp: ["search"] }), gate: OK }).attach).toBe(true);
  });

  it("existing semantics unchanged: mcp:false and an allowlist without 'hundredfold' detach; allowlist WITH 'hundredfold' follows the master", () => {
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", employee: emp({ mcp: false }), gate: OK }).attach).toBe(false);
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", employee: emp({ mcp: ["search"] }), gate: OK }).attach).toBe(false);
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", employee: emp({ mcp: ["hundredfold"] }), gate: OK }).attach).toBe(true);
    expect(decideHundredfoldAttachment({ globalMcp: {} as McpGlobalConfig, engine: "codex", employee: emp({ mcp: ["hundredfold"] }), gate: OK }).attach).toBe(true);
  });
});

describe("decideHundredfoldAttachment — the smoke gate is a MANDATORY CONJUNCT of every positive path (GRS-017e-fix finding 1)", () => {
  const ON: McpGlobalConfig = { gateway: { enabled: true } } as McpGlobalConfig;
  const FAILED = { ok: false as const, reason: "authed smoke test got 401 from /api/org" };

  it("a FAILED gate denies EVERY positive arm — master on, AND the hundredfoldMcp pilot with the master absent (the finding-1 repro)", () => {
    const d = decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", gate: FAILED });
    expect(d.attach).toBe(false);
    expect(d.reason).toContain("401");
    // THE FINDING-1 REGRESSION: force-on pilot, global mcp ABSENT, failing
    // gate → NO attach (pre-fix this returned attach: true).
    const pilot = decideHundredfoldAttachment({ globalMcp: undefined, engine: "codex", employee: emp({ hundredfoldMcp: true }), gate: FAILED });
    expect(pilot.attach).toBe(false);
    expect(pilot.reason).toContain("401");
    // Same with the master on + force-on.
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", employee: emp({ hundredfoldMcp: true }), gate: FAILED }).attach).toBe(false);
  });

  it("an UNARMED gate (null) fails CLOSED for every positive arm — attach requires a verified probe, not the absence of one", () => {
    for (const opts of [
      { globalMcp: ON, engine: "codex" as const },
      { globalMcp: undefined, engine: "codex" as const, employee: emp({ hundredfoldMcp: true }) },
      { globalMcp: ON, engine: "codex" as const, employee: emp({ mcp: ["hundredfold"] }) },
    ]) {
      const d = decideHundredfoldAttachment({ ...opts, gate: null });
      expect(d.attach, JSON.stringify(opts)).toBe(false);
      expect(d.reason).toContain("not armed");
    }
  });

  it("a PASSED gate lets the positive verdict stand, with the verdict's own reason", () => {
    const d = decideHundredfoldAttachment({ globalMcp: ON, engine: "codex", gate: OK });
    expect(d.attach).toBe(true);
    expect(d.reason).toContain("mcp.gateway.enabled: true");
  });

  it("defaults to the MODULE gate state when no gate is passed (the resolver's path)", () => {
    setHundredfoldAttachGate({ ok: false, reason: "boot smoke failed" });
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex" }).attach).toBe(false);
    setHundredfoldAttachGate(OK);
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex" }).attach).toBe(true);
    setHundredfoldAttachGate(null);
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex" }).attach).toBe(false); // unarmed = closed
  });
});

describe("hundredfoldAttachGloballyOn + anyEmployeeForcesHundredfold — when the smoke gate must be armed", () => {
  it("globallyOn: true only for enabled:true (until the default flips); false for absent/false", () => {
    expect(hundredfoldAttachGloballyOn({ gateway: { enabled: true } } as McpGlobalConfig)).toBe(true);
    expect(hundredfoldAttachGloballyOn({ gateway: { enabled: false } } as McpGlobalConfig)).toBe(false);
    expect(hundredfoldAttachGloballyOn({ gateway: {} } as McpGlobalConfig)).toBe(HUNDREDFOLD_ATTACH_DEFAULT);
    expect(hundredfoldAttachGloballyOn({} as McpGlobalConfig)).toBe(HUNDREDFOLD_ATTACH_DEFAULT);
    expect(hundredfoldAttachGloballyOn(undefined)).toBe(HUNDREDFOLD_ATTACH_DEFAULT);
  });

  it("anyEmployeeForcesHundredfold detects a hundredfoldMcp:true pilot in the org registry", () => {
    expect(anyEmployeeForcesHundredfold([emp(), emp({ hundredfoldMcp: false })])).toBe(false);
    expect(anyEmployeeForcesHundredfold([emp(), emp({ hundredfoldMcp: true })])).toBe(true);
    expect(anyEmployeeForcesHundredfold([])).toBe(false);
    expect(anyEmployeeForcesHundredfold(undefined)).toBe(false);
  });
});

describe("runHundredfoldAuthedSmokeTest — the child-context auth proof", () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-attach-smoke-"));
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  const token = "t".repeat(40); // >= 32 chars, the auth.ts shape check
  const writeGatewayJson = (t?: string) =>
    fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ token: t ?? token }), { mode: 0o600 });

  it("reads the bearer from gateway.json (the codex clean-env channel, NOT the tautological in-process env) and passes on 200", async () => {
    writeGatewayJson();
    let sawAuth: string | null = null;
    let sawUrl = "";
    const fetchFn = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      sawUrl = String(url);
      sawAuth = init?.headers?.["Authorization"] ?? null;
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;
    const r = await runHundredfoldAuthedSmokeTest({ gatewayUrl: "http://127.0.0.1:7811", home, fetchFn });
    expect(r).toEqual({ ok: true });
    expect(sawUrl).toBe("http://127.0.0.1:7811/api/org");
    expect(sawAuth).toBe(`Bearer ${token}`);
  });

  it("no gateway.json → probes UNAUTHENTICATED; still ok on 200 (auth-disabled gateway is a working config)", async () => {
    let sawAuth: string | null = "unset";
    const fetchFn = (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
      sawAuth = init?.headers?.["Authorization"] ?? null;
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;
    const r = await runHundredfoldAuthedSmokeTest({ gatewayUrl: "http://127.0.0.1:7811", home, fetchFn });
    expect(r).toEqual({ ok: true });
    expect(sawAuth).toBeNull();
  });

  it("401/403 → failed with a reason naming the status (stale/missing token on an auth-enabled gateway)", async () => {
    writeGatewayJson("short"); // < 32 chars — rejected by the same shape check the server uses
    const fetchFn = (async () => ({ ok: false, status: 401 }) as Response) as unknown as typeof fetch;
    const r = await runHundredfoldAuthedSmokeTest({ gatewayUrl: "http://127.0.0.1:7811", home, fetchFn });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("401");
  });

  it("network failure → failed with the error message (wrong URL / gateway unreachable)", async () => {
    writeGatewayJson();
    const fetchFn = (async () => {
      throw new Error("ECONNREFUSED 127.0.0.1:1");
    }) as unknown as typeof fetch;
    const r = await runHundredfoldAuthedSmokeTest({ gatewayUrl: "http://127.0.0.1:1", home, fetchFn });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("ECONNREFUSED");
  });
});

describe("readGatewayJsonToken", () => {
  it("returns the token only when it passes the auth.ts shape check (>= 32 chars)", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-attach-token-"));
    try {
      expect(readGatewayJsonToken(home)).toBeUndefined(); // no file
      fs.writeFileSync(path.join(home, "gateway.json"), "not json");
      expect(readGatewayJsonToken(home)).toBeUndefined(); // malformed
      fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ token: "short" }));
      expect(readGatewayJsonToken(home)).toBeUndefined(); // wrong shape
      const good = "g".repeat(48);
      fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ token: good }));
      expect(readGatewayJsonToken(home)).toBe(good);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("GRS-017e-fix finding 3: the default home is INSTANCE-AWARE — HUNDREDFOLD_INSTANCE without HUNDREDFOLD_HOME resolves ~/.<instance>, not ~/.hundredfold", async () => {
    // Env-isolated fresh import: shared/paths bakes HUNDREDFOLD_HOME at import time,
    // so the regression must re-import the module graph under the target env.
    const fakeHomeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-instance-home-"));
    const instanceHome = path.join(fakeHomeRoot, ".qafoo");
    const wrongHome = path.join(fakeHomeRoot, ".hundredfold");
    fs.mkdirSync(instanceHome, { recursive: true });
    fs.mkdirSync(wrongHome, { recursive: true });
    const instanceToken = "i".repeat(40);
    const wrongToken = "w".repeat(40);
    fs.writeFileSync(path.join(instanceHome, "gateway.json"), JSON.stringify({ token: instanceToken }));
    fs.writeFileSync(path.join(wrongHome, "gateway.json"), JSON.stringify({ token: wrongToken }));

    const envBackup = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      HUNDREDFOLD_HOME: process.env.HUNDREDFOLD_HOME,
      HUNDREDFOLD_INSTANCE: process.env.HUNDREDFOLD_INSTANCE,
    };
    try {
      // os.homedir() reads $HOME on POSIX and %USERPROFILE% on Windows. Setting
      // only HOME left the real home in play on Windows, so the probe read the
      // operator's actual ~/.hundredfold instead of the fixture. Redirect both.
      process.env.HOME = fakeHomeRoot;
      process.env.USERPROFILE = fakeHomeRoot;
      for (const key of envAliases("HOME")) delete process.env[key];
      process.env.HUNDREDFOLD_INSTANCE = "qafoo";
      vi.resetModules();
      const fresh = (await import("../attachment.js")) as typeof import("../attachment.js");
      // The probe's default read is the ACTIVE instance's file — pre-fix this
      // returned the ~/.hundredfold token.
      expect(fresh.readGatewayJsonToken()).toBe(instanceToken);
    } finally {
      for (const [k, v] of Object.entries(envBackup)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      vi.resetModules();
      fs.rmSync(fakeHomeRoot, { recursive: true, force: true });
    }
  });
});

describe("armHundredfoldAttachGate — boot/reload/org-reload wiring semantics", () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-attach-arm-"));
    fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ token: "a".repeat(40) }), { mode: 0o600 });
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    setHundredfoldAttachGate(null);
  });

  const okFetch = (counter?: { calls: number }) =>
    (async () => {
      if (counter) counter.calls++;
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;
  const failFetch = (async () => ({ ok: false, status: 401 }) as Response) as unknown as typeof fetch;

  it("boot hold: pending until the first arm or a set verdict; turns do not wait on it, a dispatch can", async () => {
    setHundredfoldAttachGate(null);
    expect(hundredfoldAttachVerdictPending()).toBe(false);

    holdForBootAttachArm();
    expect(hundredfoldAttachVerdictPending()).toBe(true);
    expect(settleHundredfoldAttachGate()).toBeUndefined();
    const waiting = settleHundredfoldAttachGate({ includeBoot: true });
    expect(waiting).toBeDefined();

    // Arming with nothing attachable is an answer: the gate is deliberately off, and a refusal from it is lasting.
    await armHundredfoldAttachGate(undefined, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: okFetch() });
    await waiting;
    expect(hundredfoldAttachVerdictPending()).toBe(false);

    holdForBootAttachArm();
    setHundredfoldAttachGate({ ok: true });
    expect(hundredfoldAttachVerdictPending()).toBe(false);
  });

  it("settle: nothing to wait for with no gate or a passing one", async () => {
    expect(settleHundredfoldAttachGate()).toBeUndefined();
    await armHundredfoldAttachGate(undefined, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: okFetch() });
    expect(settleHundredfoldAttachGate()).toBeUndefined();
  });

  it("settle: waits out a probe in flight, the config or org reload window", async () => {
    let answer: (res: Response) => void = () => {};
    const slowFetch = (() => new Promise<Response>((resolve) => { answer = resolve; })) as unknown as typeof fetch;
    const armed = armHundredfoldAttachGate(undefined, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: slowFetch });
    const settling = settleHundredfoldAttachGate();
    expect(settling).toBeDefined();
    answer({ ok: true, status: 200 } as Response);
    await armed;
    await settling;
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
  });

  it("settle: gives up once the outage is one the operator is told about, and holds no later turn", async () => {
    let probes = 0;
    const down = (async () => { probes++; return { status: 401 } as Response; }) as unknown as typeof fetch;
    await armHundredfoldAttachGate(undefined, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: down, retryDelayMs: () => 1 });
    await settleHundredfoldAttachGate();
    expect(probes).toBeGreaterThanOrEqual(SMOKE_NOTIFY_AFTER_FAILURES);
    expect(getHundredfoldAttachGate()).toMatchObject({ ok: false });
    expect(settleHundredfoldAttachGate()).toBeUndefined();
  });

  it("settle: a disarm releases a waiting turn", async () => {
    const hung = (() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    void armHundredfoldAttachGate(undefined, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: hung });
    const settling = settleHundredfoldAttachGate();
    await armHundredfoldAttachGate({ gateway: { enabled: false } } as McpGlobalConfig, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: hung });
    await settling;
    expect(getHundredfoldAttachGate()).toBeNull();
  });

  it("default-on probes when config is absent, while explicit false disarms without another probe", async () => {
    setHundredfoldAttachGate({ ok: false, reason: "stale" });
    const counter = { calls: 0 };
    const r = await armHundredfoldAttachGate(undefined, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: okFetch(counter) });
    expect(r).toEqual({ ok: true });
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
    expect(counter.calls).toBe(1);
    await armHundredfoldAttachGate({ gateway: { enabled: false } } as McpGlobalConfig, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: okFetch(counter), employees: [emp()] });
    expect(getHundredfoldAttachGate()).toBeNull();
    expect(counter.calls).toBe(1);
  });

  it("kill switch beats a pilot: enabled:false + hundredfoldMcp:true employee → disarm, no probe (nothing can attach anyway)", async () => {
    const counter = { calls: 0 };
    const r = await armHundredfoldAttachGate({ gateway: { enabled: false } } as McpGlobalConfig, {
      gatewayUrl: "http://127.0.0.1:7811",
      home,
      fetchFn: okFetch(counter),
      employees: [emp({ hundredfoldMcp: true })],
    });
    expect(r).toBeNull();
    expect(getHundredfoldAttachGate()).toBeNull();
    expect(counter.calls).toBe(0);
  });

  it("GRS-017e-fix finding 1: a hundredfoldMcp:true PILOT with the master ABSENT arms the probe — pilot attach is gate-guarded end to end", async () => {
    const counter = { calls: 0 };
    // Passing probe → pilot attaches.
    let r = await armHundredfoldAttachGate(undefined, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: okFetch(counter), employees: [emp(), emp({ hundredfoldMcp: true })] });
    expect(counter.calls).toBe(1);
    expect(r).toEqual({ ok: true });
    expect(decideHundredfoldAttachment({ globalMcp: undefined, engine: "codex", employee: emp({ hundredfoldMcp: true }) }).attach).toBe(true);
    // Failing probe → pilot denied (the finding-1 end-to-end regression).
    r = await armHundredfoldAttachGate(undefined, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: failFetch, employees: [emp({ hundredfoldMcp: true })] });
    expect(r && !r.ok).toBe(true);
    expect(decideHundredfoldAttachment({ globalMcp: undefined, engine: "codex", employee: emp({ hundredfoldMcp: true }) }).attach).toBe(false);
  });

  it("globally ON + passing probe → gate ok; attachment proceeds", async () => {
    const r = await armHundredfoldAttachGate({ gateway: { enabled: true } } as McpGlobalConfig, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: okFetch() });
    expect(r).toEqual({ ok: true });
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
  });

  it("globally ON + failing probe → gate failed; broad attach degrades to no-attach with the logged reason", async () => {
    const r = await armHundredfoldAttachGate({ gateway: { enabled: true } } as McpGlobalConfig, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: failFetch });
    expect(r && !r.ok).toBe(true);
    const gate = getHundredfoldAttachGate();
    expect(gate && !gate.ok).toBe(true);
    const d = decideHundredfoldAttachment({ globalMcp: { gateway: { enabled: true } } as McpGlobalConfig, engine: "codex" });
    expect(d.attach).toBe(false);
  });

  it("GRS-017e-fix finding 2: re-arm fails CLOSED while the probe is in flight — a stale ok can never serve attach decisions", async () => {
    const ON = { gateway: { enabled: true } } as McpGlobalConfig;
    // Simulate an armed-ok gateway about to hot-reload into a failing config.
    setHundredfoldAttachGate({ ok: true });
    let release!: () => void;
    const gatePending = new Promise<void>((res) => (release = res));
    const hangingThenFailFetch = (async () => {
      await gatePending;
      return { ok: false, status: 401 } as Response;
    }) as unknown as typeof fetch;

    // Fire-and-forget, exactly like reloadConfig does.
    const armPromise = armHundredfoldAttachGate(ON, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: hangingThenFailFetch });

    // DURING the in-flight probe: the stale {ok:true} is already replaced by a
    // denying probe-in-flight state (set synchronously, before the first await).
    const during = getHundredfoldAttachGate();
    expect(during && !during.ok).toBe(true);
    if (during && !during.ok) expect(during.reason).toContain("in flight");
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex" }).attach).toBe(false);

    // AFTER the probe lands: still deny (this config's probe fails).
    release();
    await armPromise;
    const after = getHundredfoldAttachGate();
    expect(after && !after.ok).toBe(true);
    expect(decideHundredfoldAttachment({ globalMcp: ON, engine: "codex" }).attach).toBe(false);
  });

  it("overlapping arms: a SLOW stale probe cannot overwrite a newer verdict (epoch guard)", async () => {
    const ON = { gateway: { enabled: true } } as McpGlobalConfig;
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((res) => (releaseSlow = res));
    const slowOkFetch = (async () => {
      await slowGate;
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;

    // Arm #1 (e.g. config reload) hangs; arm #2 (e.g. org reload) lands a FAIL.
    const arm1 = armHundredfoldAttachGate(ON, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: slowOkFetch });
    const arm2 = await armHundredfoldAttachGate(ON, { gatewayUrl: "http://127.0.0.1:7811", home, fetchFn: failFetch });
    expect(arm2 && !arm2.ok).toBe(true);
    // Now the stale slow probe resolves ok — it must NOT reopen the gate.
    releaseSlow();
    await arm1;
    const gate = getHundredfoldAttachGate();
    expect(gate && !gate.ok).toBe(true);
  });
});

describe("armHundredfoldAttachGate — failed probes are retried until one passes", () => {
  const ON = { gateway: { enabled: true } } as McpGlobalConfig;
  const URL_ = "http://127.0.0.1:7811";
  let home: string;
  beforeEach(() => {
    vi.useFakeTimers();
    home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-attach-retry-"));
    fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ token: "a".repeat(40) }), { mode: 0o600 });
  });
  afterEach(() => {
    setHundredfoldAttachGate(null);
    vi.useRealTimers();
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** A fetch whose n-th call (1-based) takes its outcome from `script[n-1]`; the last entry repeats. */
  const scripted = (script: Array<"abort" | 200 | 500>, counter: { calls: number }) =>
    (async () => {
      const step = script[Math.min(counter.calls, script.length - 1)];
      counter.calls++;
      if (step === "abort") throw new Error("This operation was aborted");
      return { ok: step === 200, status: step } as Response;
    }) as unknown as typeof fetch;
  const logs = () => ({ info: vi.fn(), warn: vi.fn() });
  const verdict = () => decideHundredfoldAttachment({ globalMcp: ON, engine: "claude" });

  it("first probe times out, a later one passes: the gate arms with no reload, and the log says it is retrying", async () => {
    const counter = { calls: 0 };
    const log = logs();
    const first = await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort", "abort", 200], counter), log, retryDelayMs: () => 1_000 });
    expect(first && !first.ok).toBe(true);
    expect(verdict().attach).toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(String(log.warn.mock.calls[0]?.[0])).toMatch(/retrying in 1s/);

    await vi.advanceTimersByTimeAsync(1_000); // retry #1: still aborted
    expect(counter.calls).toBe(2);
    expect(verdict().attach).toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1_000); // retry #2: passes
    expect(counter.calls).toBe(3);
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
    expect(verdict().attach).toBe(true);
    expect(log.info).toHaveBeenCalledWith(expect.stringMatching(/armed.*after 2 failed probe/));

    await vi.advanceTimersByTimeAsync(60_000); // no further probes once armed
    expect(counter.calls).toBe(3);
  });

  it("backs off: 5s, 10s, 20s … doubling up to a 5 minute ceiling", async () => {
    const { defaultSmokeRetryDelayMs } = await import("../attachment.js");
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(defaultSmokeRetryDelayMs)).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000]);

    const counter = { calls: 0 };
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted([500], counter) });
    expect(counter.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(counter.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(counter.calls).toBe(2);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(counter.calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(counter.calls).toBe(3);
  });

  it("keeps failing closed between retries and keeps the real failure reason (not the in-flight placeholder)", async () => {
    const counter = { calls: 0 };
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort"], counter), retryDelayMs: () => 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    const gate = getHundredfoldAttachGate();
    expect(gate && !gate.ok && gate.reason).toMatch(/aborted/);
  });

  it("tells the operator once after three failures in a row, and again on recovery", async () => {
    const counter = { calls: 0 };
    const notify = vi.fn();
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort", "abort", "abort", "abort", 200], counter), notify, retryDelayMs: () => 1_000 });
    expect(notify).not.toHaveBeenCalled(); // failure 1: a boot blip is only a log line
    await vi.advanceTimersByTimeAsync(1_000); // failure 2
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000); // failure 3
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[0]).toMatch(/DISABLED.*failed 3 times.*aborted/s);
    await vi.advanceTimersByTimeAsync(1_000); // failure 4: no repeat
    expect(notify).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000); // passes
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[1]?.[0]).toMatch(/recovered/);
  });

  it("a blip that clears before the operator was told does not send a recovery notice either", async () => {
    const notify = vi.fn();
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort", 200], { calls: 0 }), notify, retryDelayMs: () => 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it("a config/org re-arm cancels the pending retry and owns the verdict", async () => {
    const counter = { calls: 0 };
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort"], counter), retryDelayMs: () => 1_000 });
    const rearm = { calls: 0 };
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted([200], rearm) });
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(counter.calls).toBe(1); // the stale retry never fired
    expect(rearm.calls).toBe(1);
  });

  it("disarming (kill switch) cancels the pending retry", async () => {
    const counter = { calls: 0 };
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort"], counter), retryDelayMs: () => 1_000 });
    await armHundredfoldAttachGate({ gateway: { enabled: false } } as McpGlobalConfig, { gatewayUrl: URL_, home, fetchFn: scripted(["abort"], counter) });
    expect(getHundredfoldAttachGate()).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(counter.calls).toBe(1);
  });

  it("a retry probe that was in flight when a newer arm landed cannot overwrite the newer verdict", async () => {
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    let n = 0;
    const slowOnRetry = (async () => {
      n++;
      if (n === 1) throw new Error("aborted");
      await held; // retry probe hangs …
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: slowOnRetry, retryDelayMs: () => 1_000 });
    await vi.advanceTimersByTimeAsync(1_000); // … retry now in flight
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: (async () => ({ ok: false, status: 401 }) as Response) as unknown as typeof fetch, retryDelayMs: () => 1_000 });
    release();
    await vi.advanceTimersByTimeAsync(0);
    const gate = getHundredfoldAttachGate();
    expect(gate && !gate.ok && gate.reason).toMatch(/401/);
  });

  it("an outage keeps one operator alert and one recovery notice across a config/org re-arm", async () => {
    const notify = vi.fn();
    const base = { gatewayUrl: URL_, home, notify, retryDelayMs: () => 1_000 };
    await armHundredfoldAttachGate(ON, { ...base, fetchFn: scripted(["abort"], { calls: 0 }) });
    await vi.advanceTimersByTimeAsync(2_000); // failures 2 and 3: operator told
    expect(notify).toHaveBeenCalledTimes(1);

    // Reload during the outage, probe still failing: the count continues, no second DISABLED alert.
    await armHundredfoldAttachGate(ON, { ...base, fetchFn: scripted(["abort"], { calls: 0 }) });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(notify).toHaveBeenCalledTimes(1);

    // Reload whose probe passes: the operator gets the recovery notice.
    await armHundredfoldAttachGate(ON, { ...base, fetchFn: scripted([200], { calls: 0 }) });
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[1]?.[0]).toMatch(/recovered/);

    // A new outage starts counting from zero and alerts again after three failures.
    await armHundredfoldAttachGate(ON, { ...base, fetchFn: scripted(["abort"], { calls: 0 }) });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it("an alert that did not reach the channel is tried again on the next failure", async () => {
    const notify = vi.fn((_m: string, onResult?: (sent: boolean) => void) => onResult?.(false));
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort"], { calls: 0 }), notify, retryDelayMs: () => 1_000 });
    await vi.advanceTimersByTimeAsync(2_000); // failure 3: sent=false
    expect(notify).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000); // failure 4: tried again
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("a throwing notify or logger cannot end the retry chain", async () => {
    const counter = { calls: 0 };
    const notify = vi.fn(() => {
      throw new Error("channel exploded");
    });
    const log = { info: vi.fn(), warn: vi.fn() };
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort", "abort", "abort", "abort", 200], counter), notify, log, retryDelayMs: () => 1_000 });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(counter.calls).toBe(5);
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
  });

  it("a probe that throws is treated as a failed probe and retried", async () => {
    let n = 0;
    const throwing = (async () => {
      n++;
      if (n === 2) throw new TypeError("fetch exploded");
      return n < 3 ? ({ ok: false, status: 500 } as Response) : ({ ok: true, status: 200 } as Response);
    }) as unknown as typeof fetch;
    // runHundredfoldAuthedSmokeTest catches fetch errors itself; this pins that the chain survives either way.
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: throwing, retryDelayMs: () => 1_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
  });

  it("setHundredfoldAttachGate owns the verdict: it cancels a pending retry", async () => {
    const counter = { calls: 0 };
    await armHundredfoldAttachGate(ON, { gatewayUrl: URL_, home, fetchFn: scripted(["abort"], counter), retryDelayMs: () => 1_000 });
    setHundredfoldAttachGate({ ok: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(counter.calls).toBe(1);
    expect(getHundredfoldAttachGate()).toEqual({ ok: true });
  });

  it("the refusal reason says the verdict is cached, that it retries, and how to re-check", () => {
    const failed = decideHundredfoldAttachment({ globalMcp: ON, engine: "claude", gate: { ok: false, reason: "GET /api/org failed: aborted" } });
    const unarmed = decideHundredfoldAttachment({ globalMcp: ON, engine: "claude", gate: null });
    for (const d of [failed, unarmed]) {
      expect(d.attach).toBe(false);
      expect(d.reason).toMatch(/cached/);
      expect(d.reason).toMatch(/touching config\.yaml or restarting the gateway/);
      expect(d.reason).not.toMatch(/\.$/); // callers append their own sentence
    }
    expect(failed.reason).toMatch(/retried automatically/);
    expect(unarmed.reason).not.toMatch(/retried automatically/); // nothing is pending on an unarmed gate
  });
});
