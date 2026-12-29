// The sign-out scenarios (docs/internals/engine-logins.md, "Signing in again"): sessions stopped by a login the provider refuses,
// and the Engines page's "I've logged in, try again". The fakes refuse a turn the way the real CLIs do (`signed-out` for
// claude, a typed 401 for opencode), and "signing in" is the scenario file letting that login through again.
//
// Ids la, lb, lc, ld.
import fs from "node:fs";
import path from "node:path";
import { expectEqual, expectTrue, waitFor } from "./lib.mjs";

const OPENCODE_REFUSED = { outcome: "provider-error", type: "provider.auth", status: 401, message: "This API key has expired" };

async function loginRows(h) {
  const { body } = await h.api("GET", "/api/engine-limits");
  return Object.fromEntries(body.logins.map((login) => [login.key, login]));
}

/** The login that stopped `session`, as the Limits API lists it. */
async function loginOf(h, sessionId) {
  return waitFor(`a login listing session ${sessionId}`, async () =>
    Object.values(await loginRows(h)).find((login) => login.stopped?.some((session) => session.id === sessionId)), { timeoutMs: 30_000 });
}

/** Press the button for a login and wait for the run to end. */
async function press(h, key) {
  const started = await h.api("POST", "/api/engine-limits/logins/retry", { key });
  expectEqual(`retry ${key}: status`, started.status, 202);
  return waitFor(`the retry of ${key} to end`, async () => {
    const retry = (await loginRows(h))[key]?.retry;
    return retry?.phase === "done" ? retry : undefined;
  }, { timeoutMs: 120_000 });
}

/** Start sessions one after another, so they are refused in that order, and wait for each to fail. */
async function stoppedSessions(h, employee, count) {
  const sessions = [];
  for (let i = 0; i < count; i += 1) {
    const tag = h.newTag();
    const id = await h.startSession({ employee, tag });
    sessions.push({ tag, id });
    expectEqual("a session on a signed-out login", (await h.settled(id)).status, "error");
  }
  return sessions;
}

const turns = (h, session) => h.rowsFor(session.tag).length;

async function expectAnswered(h, sessions, times) {
  for (const session of sessions) {
    const settled = await h.settled(session.id);
    expectEqual("a restarted session", settled.status, "idle");
    expectEqual("the times its message reached the engine", turns(h, session), times);
    const { messages } = (await h.api("GET", `/api/sessions/${session.id}`)).body;
    expectEqual("the message is in the chat once", messages.filter((message) => message.role === "user").length, 1);
  }
}

/** Four logins go down together; each is restarted from its own row, once, and only once its provider accepts it. */
async function everyLogin(h) {
  const { employees, mode } = h.layout;
  const withOpencode = mode === "run"; // the fake raises typed provider errors in run mode only
  const down = { "default|*": "signed-out", "profile-a|*": "signed-out", "profile-ra|*": "signed-out" };
  const opencode = withOpencode ? { "*": OPENCODE_REFUSED } : {};
  h.writeScenario({ claude: down, opencode });
  const onDefault = await stoppedSessions(h, employees.onDefault, 3);
  const onProfile = await stoppedSessions(h, employees.onA, 1);
  const onRemote = await stoppedSessions(h, employees.remote, 1);
  const onOpencode = withOpencode ? await stoppedSessions(h, employees.onOpencode, 1) : [];
  const others = [...onProfile, ...onRemote, ...onOpencode];
  expectEqual("sessions listed on the default login", (await loginOf(h, onDefault[0].id)).stopped.map((session) => session.id), onDefault.map((session) => session.id));

  const refused = await press(h, "claude");
  expectEqual("pressed while still refused", [refused.outcome, refused.restarted.length, refused.proof.id], ["refused", 0, onDefault[0].id]);
  expectEqual("only the first session was tried", onDefault.map((session) => turns(h, session)), [2, 1, 1]);

  await h.restartGateway();
  expectEqual("still listed after a gateway restart", (await loginOf(h, onDefault[0].id)).stopped.length, 3);

  delete down["default|*"];
  h.writeScenario({ claude: down, opencode });
  const [first, second] = await Promise.all([press(h, "claude"), press(h, "claude")]);
  expectEqual("two presses are one run", first.startedAt, second.startedAt);
  expectEqual("signed in again", [first.outcome, first.restarted.length, first.skipped.length], ["restarted", 3, 0]);
  await expectAnswered(h, onDefault.slice(1), 2);
  await expectAnswered(h, onDefault.slice(0, 1), 3);
  expectEqual("the other logins' sessions were left alone", others.map((session) => turns(h, session)), others.map(() => 1));

  h.writeScenario({});
  for (const session of others) {
    const { key } = await loginOf(h, session.id);
    const run = await press(h, key);
    expectEqual(`${key}: restarted`, run.restarted.map((entry) => entry.id), [session.id]);
  }
  await expectAnswered(h, others, 2);
  expectTrue("nothing is left on any login", Object.values(await loginRows(h)).every((login) => !login.stopped));
}

/** The credentials file is gone and Claude Code refuses the turn: a retry launches nothing until somebody signs in. */
async function credentialsGone(h) {
  const file = path.join(h.layout.defaultProfile, ".credentials.json");
  const login = fs.readFileSync(file);
  h.writeScenario({});
  fs.rmSync(file);
  try {
    const [session] = await stoppedSessions(h, h.layout.employees.onDefault, 1);
    const still = await press(h, "claude");
    expectEqual("still signed out", [still.outcome, still.restarted.length], ["signed-out", 0]);
    expectEqual("the retry launched nothing", turns(h, session), 1);
    expectTrue("the row says how to sign in", /claude auth login/.test((await loginRows(h)).claude.renew));
    fs.writeFileSync(file, login, { mode: 0o600 });
    expectEqual("signed in again", (await press(h, "claude")).outcome, "restarted");
    await expectAnswered(h, [session], 2);
  } finally {
    fs.writeFileSync(file, login, { mode: 0o600 });
  }
}

/** A session waiting out a usage limit on the same login is not the button's business. */
async function limitUntouched(h) {
  h.writeScenario({ claude: { "default|*": ["rate-limit", "signed-out", "ok"] } });
  const limitedTag = h.newTag();
  const limited = await h.startSession({ employee: h.layout.employees.onDefault, tag: limitedTag });
  expectEqual("limited", (await h.settled(limited)).status, "waiting");
  const [session] = await stoppedSessions(h, h.layout.employees.onDefault, 1);
  expectEqual("restarted", (await press(h, "claude")).restarted.map((entry) => entry.id), [session.id]);
  await expectAnswered(h, [session], 2);
  expectEqual("still waiting for its reset", [(await h.session(limited)).status, h.rowsFor(limitedTag).length], ["waiting", 1]);
}

/** Signed in again, but the provider is failing: that is not the sessions' fault, so it must not use them up. */
async function providerDown(h) {
  h.writeScenario({ claude: { "default|*": "signed-out" } });
  const sessions = await stoppedSessions(h, h.layout.employees.onDefault, 3);
  h.writeScenario({ claude: { "default|*": { outcome: "fail", code: "server_error" } } });
  const run = await press(h, "claude");
  expectEqual("the provider is down", [run.outcome, run.restarted.length, run.proof.id], ["unreachable", 0, sessions[0].id]);
  expectEqual("one session found out", sessions.map((session) => turns(h, session)), [2, 1, 1]);
  await h.settled(sessions[0].id);
  expectEqual("all three are still listed", (await loginOf(h, sessions[0].id)).stopped.length, 3);
  h.writeScenario({});
  expectEqual("the provider is back", (await press(h, "claude")).restarted.length, 3);
  await expectAnswered(h, sessions.slice(0, 1), 3);
  await expectAnswered(h, sessions.slice(1), 2);
}

export const LOGIN_SCENARIOS = [
  { id: "la", title: "sign-outs on the default login, a profile, a remote account and opencode: each restarted once from its own row", run: everyLogin },
  { id: "lb", title: "no credentials on disk: a retry starts nothing until somebody signs in", run: credentialsGone },
  { id: "lc", title: "a session waiting out a usage limit on the same login is left waiting", run: limitUntouched },
  { id: "ld", title: "the provider is down at the press: one session finds out and all stay listed", run: providerDown },
];
