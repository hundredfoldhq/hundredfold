import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A rate-limited turn of a department-scoped opencode session walks its chain (an opencode account, then a Claude
 * account) and keeps the stage directory as its cwd and its own session (so its department binding) on every link
 * (FR-020b, FR-026a); a codex link in the chain is never taken.
 */
const engineAvailableMock = vi.fn<(...args: unknown[]) => boolean>(() => true);
vi.mock("../../shared/models.js", () => ({
  engineAvailable: (...args: unknown[]) => engineAvailableMock(...args),
  effortLevelsForModel: vi.fn(() => ["low", "medium", "high"]),
  getModelRegistry: vi.fn(() => ({})),
  ENGINE_NAMES: ["claude", "codex", "antigravity", "grok", "pi", "hermes", "opencode", "musecode"],
  REMOTE_ENGINE_NAMES: ["claude", "pi", "opencode"],
  engineSupportsRemote: (name: string) => ["claude", "pi", "opencode"].includes(name),
  isKnownEngine: (name: string) => ["claude", "codex", "antigravity", "grok", "pi", "hermes", "opencode", "musecode"].includes(name),
}));
// The Claude account's own login is not under test here: its profile directory is a name, not a signed-in one.
vi.mock("../fallback-link-run.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../fallback-link-run.js")>()),
  claudeLinkRefusal: () => undefined,
}));
vi.mock("../engine-run-mcp.js", () => ({ resolveEngineRunMcp: vi.fn(() => ({})) }));
vi.mock("../../engines/remote-stage.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../engines/remote-stage.js")>()),
  remoteEngineAvailable: vi.fn(() => true),
}));

let sessionStatus = "waiting";
let sessionMeta: Record<string, unknown> = {};
let standing: { engine: string; model: string } = { engine: "opencode", model: "acct-a/model-1" };
const sessionNow = () => makeSession({ id: "scoped-oc-1", engine: standing.engine, model: standing.model, employee: "rl-scoped-dev", scopeDepartment: SLUG, engineSessionId: "oc-thread-1", status: sessionStatus as any, transportMeta: sessionMeta as never });
vi.mock("../registry.js", () => ({
  getSession: () => sessionNow(),
  getMessages: vi.fn(() => []),
  updateSessionForAttempt: vi.fn((_id: string, _token: string, updates: Partial<Session>) => makeSession({ ...updates })),
  getEngineSessionRef: (session: Session, engine: string) => session.engineSessions?.[engine] ?? {},
  nextEngineSessionFields: () => ({}),
}));

const recordClaudeRateLimitMock = vi.fn();
vi.mock("../../shared/usageAwareness.js", () => ({ recordClaudeRateLimit: (...a: unknown[]) => recordClaudeRateLimitMock(...a) }));
let healthReading: Record<string, { state: string; until?: string; recheckAt?: string }> = {};
const recordEngineUnavailableMock = vi.fn();
vi.mock("../../shared/engine-health.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/engine-health.js")>()),
  readEngineHealth: () => healthReading,
  recordEngineUnavailable: (...args: unknown[]) => recordEngineUnavailableMock(...args),
}));
vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

let deadlineMs = Date.now() - 1;
vi.mock("../../shared/rateLimit.js", () => ({
  computeNextRetryDelayMs: vi.fn(() => ({ delayMs: 0, resumeAt: undefined })),
  computeRateLimitDeadlineMs: vi.fn(() => deadlineMs),
  detectRateLimit: vi.fn(() => ({ limited: false })),
  rateLimitEngineLabel: (engine: string) => engine[0]!.toUpperCase() + engine.slice(1),
}));

import { makeSession } from "./helpers/session-fixture.js";
import { handleRateLimit, type RateLimitHandlerOpts } from "../rate-limit-handler.js";
import type { EngineResult, EngineRunOpts, Employee, Session } from "../../shared/types.js";


import fs from "node:fs";
import { refreshOrg } from "../../gateway/org-registry.js";
import { resolvedStageDir } from "../../gateway/department-stage/stage.js";
import { departmentStageDir } from "../../gateway/department-scope/paths.js";
import { resetDepartmentFixtures, writeDepartmentFile, writeEmployeeFile, writeSkill } from "../../gateway/__tests__/department-fixtures.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";

// The scoped opencode platform gate reads this: pinned, so these hold on a Windows runner too.
vi.mock("../../shared/gateway-platform.js", () => ({ gatewayPlatform: () => "linux" }));

const SLUG = "rl-scoped-dept";
const WORK2 = "/srv/operator/.claude-work2";
const stageDir = () => resolvedStageDir(SLUG);


function opts(substitutes: Record<string, ReturnType<typeof vi.fn>>): RateLimitHandlerOpts {
  return {
    session: sessionNow(),
    attemptToken: "attempt-1",
    prompt: "hello",
    engineConfig: { bin: "opencode", model: "acct-a/model-1" },
    config: {
      engines: {
        claude: { bin: "claude", model: "opus", accounts: { work2: { configDir: WORK2 } } },
        codex: { bin: "codex", model: "gpt" },
        opencode: { bin: "opencode", mode: "server", model: "acct-a/model-1" },
      },
    } as unknown as RateLimitHandlerOpts["config"],
    engines: new Map(Object.entries(substitutes).map(([name, fn]) => [name, { run: fn } as unknown as RateLimitHandlerOpts["engine"]])),
    engine: { run: vi.fn() } as unknown as RateLimitHandlerOpts["engine"],
    employee: { name: "rl-scoped-dev", engine: "opencode", model: "acct-a/model-1", fallback: CHAIN } as unknown as Employee,
    rateLimit: { resetsAt: 1_900_000_000 },
    originalResult: { result: "", sessionId: "oc-thread-1" } as EngineResult,
    hooks: {},
  };
}

const CHAIN = [{ engine: "opencode", model: "acct-b/model-1" }, { engine: "codex" }, { engine: "claude", profile: "work2", model: "sonnet" }, { engine: "opencode", model: "openrouter/vendor/model-2" }];

beforeEach(() => {
  vi.clearAllMocks();
  healthReading = {};
  sessionStatus = "waiting";
  sessionMeta = {};
  standing = { engine: "opencode", model: "acct-a/model-1" };
  deadlineMs = Date.now() + 60_000;
  resetDepartmentFixtures();
  fs.rmSync(departmentStageDir(SLUG), { recursive: true, force: true });
  writeSkill("review");
  writeDepartmentFile(SLUG, `name: ${SLUG}\nscope: scoped\nskills: [review]\n`);
  writeEmployeeFile(SLUG, "rl-scoped-dev", { engine: "opencode", model: "acct-a/model-1" });
  refreshOrg();
});

describe("a scoped opencode session's chain, hop by hop", () => {
  it("moves first to the opencode account link, in the stage directory, on its own session", async () => {
    let seen: EngineRunOpts | undefined;
    const opencode = vi.fn(async (o: EngineRunOpts) => { seen = o; return { result: "from-acct-b", sessionId: "oc-2" } as EngineResult; });
    const codex = vi.fn();
    const outcome = await handleRateLimit(opts({ opencode, codex, claude: vi.fn() }));
    expect(outcome.kind).toBe("fallback");
    expect(seen).toMatchObject({ cwd: stageDir(), model: "acct-b/model-1", sessionId: "scoped-oc-1" });
    expect(seen?.cwd).not.toBe(HUNDREDFOLD_HOME);
    expect(codex).not.toHaveBeenCalled();
  });

  it("then to the Claude account link, passing over codex, again in the stage directory on its own session", async () => {
    // Standing on the first link after the first hop, as the hop leaves the session.
    standing = { engine: "opencode", model: "acct-b/model-1" };
    sessionMeta = {
      engineOverride: { originalEngine: "opencode", originalModel: "acct-a/model-1", until: "2999-01-01T00:00:00Z" },
      fallbackRun: { source: "employee", position: 1, tried: ["opencode||acct-a/model-1", "opencode||acct-b/model-1"], startedAt: "2026-12-21T10:00:00.000Z" },
    };
    let seen: EngineRunOpts | undefined;
    const claude = vi.fn(async (o: EngineRunOpts) => { seen = o; return { result: "from-claude", sessionId: "cl-1" } as EngineResult; });
    const codex = vi.fn();
    const opencode = vi.fn();
    const outcome = await handleRateLimit(opts({ opencode, codex, claude }));
    expect(outcome.kind).toBe("fallback");
    expect(seen).toMatchObject({ cwd: stageDir(), model: "sonnet", sessionId: "scoped-oc-1" });
    expect(codex).not.toHaveBeenCalled();
  });

  it("and last to the OpenRouter link, an opencode model on the openrouter provider, in the stage directory on its own session", async () => {
    standing = { engine: "claude", model: "sonnet" };
    sessionMeta = {
      engineOverride: { originalEngine: "opencode", originalModel: "acct-a/model-1", until: "2999-01-01T00:00:00Z" },
      fallbackRun: { source: "employee", position: 3, tried: ["opencode||acct-a/model-1", "opencode||acct-b/model-1", "claude|work2|sonnet"], startedAt: "2026-12-21T10:00:00.000Z" },
    };
    let seen: EngineRunOpts | undefined;
    const opencode = vi.fn(async (o: EngineRunOpts) => { seen = o; return { result: "from-openrouter", sessionId: "oc-4" } as EngineResult; });
    const outcome = await handleRateLimit({ ...opts({ opencode, codex: vi.fn(), claude: vi.fn() }), rateLimit: { resetsAt: 1_900_000_000 } });
    expect(outcome.kind).toBe("fallback");
    expect(seen).toMatchObject({ cwd: stageDir(), model: "openrouter/vendor/model-2", sessionId: "scoped-oc-1" });
  });
});
