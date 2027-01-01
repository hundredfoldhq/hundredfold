import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, EngineResult, HundredfoldConfig } from "../../shared/types.js";
import type { TurnSurface } from "../turn/types.js";

/**
 * When a session that left its refused Claude login goes back to it, driven through whole turns with the real auth
 * watch and real credential files: on a sign-in, and not on anything that merely looks like one.
 */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-signed-in-again-"));
process.env.HUNDREDFOLD_HOME = tmp;
const DIR = { own: path.join(tmp, "claude-own"), B: path.join(tmp, "claude-b"), C: path.join(tmp, "claude-c") };
vi.stubEnv("CLAUDE_CONFIG_DIR", DIR.own);
vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
vi.stubEnv("ANTHROPIC_API_KEY", "");
const reg = await import("../registry.js");
const { runTurn } = await import("../turn/runner.js");
const { maybeRevertEngineOverride } = await import("../engine-override.js");

const HOUR = 3_600_000;
const config = {
  gateway: {}, sessions: {},
  engines: {
    default: "claude",
    claude: { model: "opus", accounts: { B: { configDir: DIR.B }, C: { configDir: DIR.C, fallback: [{ engine: "claude", profile: "B" }] } }, fallback: [{ engine: "claude", profile: "B" }] },
  },
} as unknown as HundredfoldConfig;

const ok: EngineResult = { sessionId: "thread", result: "answered" };
const refused: EngineResult = { sessionId: "", result: "", error: "Interactive turn failed: authentication_failed" };
const limited = (): EngineResult => ({ sessionId: "", result: "", error: "429 Too Many Requests", rateLimit: { status: "rejected", resetsAt: Math.floor((Date.now() + 120 * HOUR) / 1000) } });

type Login = keyof typeof DIR;
/** Signs in on `login`: a live pair, told from another by when it runs out. */
function signIn(login: Login, hours: number) {
  fs.mkdirSync(DIR[login], { recursive: true });
  fs.writeFileSync(path.join(DIR[login], ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "a", refreshToken: "r", expiresAt: Date.now() + hours * HOUR } }));
}

const newSession = (claudeConfigDir?: string) =>
  reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, model: "opus", ...(claudeConfigDir ? { claudeConfigDir } : {}) }).id;

/** One turn of a session, sent back to its own target first if it is due, as dispatch does. Answers the logins it launched on. */
async function turn(id: string, answers: Partial<Record<Login, () => EngineResult | Promise<EngineResult>>>) {
  maybeRevertEngineOverride(reg.getSession(id)!, undefined, config);
  reg.insertMessage(id, "user", "hello");
  const attempt = reg.beginSessionAttempt(id)!;
  const launched: Login[] = [];
  const claude: Engine = {
    name: "claude",
    async run(run) {
      const login = (Object.keys(DIR) as Login[]).find((name) => run.claudeProfile?.dir === DIR[name]) ?? "own";
      launched.push(login);
      return await (answers[login] ?? (() => ok))();
    },
  };
  let waited = false;
  const surface: TurnSurface = {
    started: async () => {}, delta: () => {}, settled: async () => {}, notice: async () => {}, reply: async () => {},
    // A wait is ended at once, as a stop would end it.
    waiting: async (active) => { if (active) { waited = true; reg.updateSession(id, { status: "idle" }); } },
  };
  await runTurn({
    session: reg.getSession(id)!, attemptToken: attempt.attemptToken!, prompt: "hello", attachments: [], config,
    engines: new Map([["claude", claude]]), engineOverride: claude, gatewayBootId: "test-boot", connectorNames: [], channel: "web", user: "operator",
  }, surface);
  return { launched, waited, status: reg.getSession(id)!.status };
}

beforeEach(() => {
  fs.rmSync(path.join(tmp, "tmp"), { recursive: true, force: true });
  for (const dir of Object.values(DIR)) fs.rmSync(dir, { recursive: true, force: true });
  signIn("own", 7);
  signIn("B", 7);
});
afterAll(() => vi.unstubAllEnvs());

describe.skipIf(process.platform === "darwin")("a session that left its refused Claude login", () => {
  it("stays away when a turn that began before the refusal is served", async () => {
    let finish!: (result: EngineResult) => void;
    const long = turn(newSession(), { own: () => new Promise((resolve) => { finish = resolve; }) });
    await vi.waitFor(() => expect(finish).toBeDefined());
    // The refusal has to be later than the long turn's start by the clock.
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    const id = newSession();
    expect((await turn(id, { own: () => refused })).launched).toEqual(["own", "B"]);

    const next = await turn(id, { own: () => refused, B: async () => { finish(ok); await long; return limited(); } });

    expect(next).toEqual({ launched: ["B"], waited: true, status: "idle" });
    // That served turn closed the outage; a sign-in is still seen.
    signIn("own", 8);
    expect((await turn(id, {})).launched).toEqual(["own"]);
  });

  it("goes back when a turn that began after the refusal is served", async () => {
    const id = newSession();
    await turn(id, { own: () => refused });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    await turn(newSession(), {});

    expect((await turn(id, {})).launched).toEqual(["own"]);
  });

  it.each([
    ["the default login", "own", undefined],
    ["a named profile", "C", DIR.C],
  ] as const)("goes back to %s, which had no credentials, once it is signed in and the stand-in is limited", async (_name, own, dir) => {
    fs.rmSync(DIR[own], { recursive: true, force: true });
    fs.mkdirSync(DIR[own], { recursive: true });
    const id = newSession(dir);
    expect((await turn(id, { [own]: () => refused })).launched.at(-1)).toBe("B");

    expect(await turn(id, { B: limited })).toMatchObject({ launched: ["B"], waited: true });
    const next = await turn(id, { B: () => { signIn(own, 8); return limited(); } });

    expect(next).toEqual({ launched: ["B", own], waited: false, status: "idle" });
  });

  it("goes back at the next message after a sign-in, inside the hour and with the stand-in healthy", async () => {
    const id = newSession();
    await turn(id, { own: () => refused });
    expect((await turn(id, {})).launched).toEqual(["B"]);

    signIn("own", 8);

    expect((await turn(id, {})).launched).toEqual(["own"]);
  });
});
