// The fallback chain scenarios (docs/fallback-chains.md). Each is `{ id, title, run(h) }`:
// it writes the chain through the real API, scripts what each fake provider does for each
// profile and model, drives sessions through the real HTTP API, and asserts on API state and
// on the ledger the fakes wrote, which proves which profile and model actually served each hop.
//
// To add one: append an entry to SCENARIOS (see README.md). Ids are single letters; the shell
// script's --pending list names the ones that wait on runtime work not yet merged (none now).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expectEqual, expectTrue, sleep, triesBy, waitFor, walkOf } from "./lib.mjs";

const RATE_LIMITS = ["rate-limit", "quota"];
const WALK_A = "claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:rate-limit -> opencode/x-provider/model-x:rate-limit -> opencode/y-provider/model-y:ok";
export const linkKey = (link) => `${link.engine}|${link.profile ?? ""}|${link.model ?? ""}`;
/** The hops the session API reports (`fallback.chain.hops`, most recent first), oldest first. */
export const chainHops = (session) => [...(session.fallback?.chain?.hops ?? [])].reverse();
const hopTargets = (session) => chainHops(session).map((hop) => hop.to);

/** The session API's own account of where a session was served and how it got there. */
function expectServedBy(session, link) {
  expectEqual("transportMeta.fallbackServedBy.key", session.transportMeta?.fallbackServedBy?.key, linkKey(link));
  expectEqual("fallback.chain.servedBy", session.fallback?.chain?.servedBy, linkKey(link));
}

async function fourLinkWalk(h) {
  const { claudeB, opencodeX, opencodeY, profileDirs } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB, opencodeX, opencodeY] } } } } });
  h.writeScenario({
    claude: { "profile-a|opus": "rate-limit", "profile-b|sonnet": "rate-limit" },
    opencode: { [opencodeX.model]: "rate-limit", [opencodeY.model]: "ok" },
  });
  const tag = h.newTag();
  const session = await h.settled(await h.startSession({ employee: h.layout.employees.onA, tag }));
  const rows = h.rowsFor(tag);
  expectEqual("the walk the ledger recorded", walkOf(rows), WALK_A);
  expectEqual("profile directories", [rows[0].profileDir, rows[1].profileDir], [profileDirs.A, profileDirs.B]);
  expectEqual("hop targets in order", hopTargets(session), [claudeB, opencodeX, opencodeY].map(linkKey));
  expectTrue("every hop is a limit", chainHops(session).every((hop) => RATE_LIMITS.includes(hop.reason)));
  expectServedBy(session, opencodeY);
  expectEqual("session status", session.status, "idle");
}

async function everyLinkLimited(h) {
  const { claudeB, opencodeX, opencodeY } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB, opencodeX, opencodeY] } } } } });
  h.writeScenario({ claude: { "*": "rate-limit" }, opencode: { "*": "rate-limit" } });
  const tag = h.newTag();
  const id = await h.startSession({ employee: h.layout.employees.onA, tag });
  const session = await h.settled(id);
  const rows = h.rowsFor(tag);
  expectEqual("each target tried exactly once", triesBy(rows), { "claude|profile-a|opus": 1, "claude|profile-b|sonnet": 1, "opencode|x-provider/model-x": 1, "opencode|y-provider/model-y": 1 });
  expectEqual("session status", session.status, "waiting");
  expectEqual("the run out of chain is recorded", session.fallback?.chain?.hops?.[0]?.to, null);
  // settled() already held the ledger still for its quiet window, and the wait is for the reset an hour away.
}

async function loopGuard(h) {
  await h.putConfig({
    engines: {
      claude: { fallback: ["claude:A", "opencode"], accounts: { A: { fallback: ["claude", "opencode"] } } },
      opencode: { fallback: ["claude", "claude:A"] },
    },
  });
  h.writeScenario({ claude: { "*": "rate-limit" }, opencode: { "*": "rate-limit" } });
  const tag = h.newTag();
  const session = await h.settled(await h.startSession({ employee: h.layout.employees.onDefault, tag }));
  const rows = h.rowsFor(tag);
  expectEqual("each target of the cycle tried once", triesBy(rows), { "claude|default|opus": 1, "claude|profile-a|opus": 1, [`opencode|${h.layout.opencodeModels.own}`]: 1 });
  expectEqual("session status", session.status, "waiting");
}

async function employeeOverride(h) {
  const { opencodeX, opencodeY } = h.links();
  const employee = h.layout.employees.override;
  await h.putConfig({ engines: { claude: { fallback: [opencodeX] } } });
  const patched = await h.api("PATCH", `/api/org/employees/${employee}`, { fallback: [opencodeY] });
  expectEqual("PATCH agent fallback", patched.status, 200);
  h.writeScenario({ claude: { "default|opus": "rate-limit" }, opencode: { "*": "ok" } });
  const tag = h.newTag();
  const session = await h.settled(await h.startSession({ employee, tag }));
  expectEqual("the agent's chain ran, not the engine's", walkOf(h.rowsFor(tag)), "claude/default/opus:rate-limit -> opencode/y-provider/model-y:ok");
  expectEqual("chain source", session.fallback?.chain?.source, "employee");
}

async function legacyParity(h) {
  await h.putConfig({ engines: { claude: { fallback: ["opencode"] } } });
  h.writeScenario({ claude: { "default|opus": "rate-limit" }, opencode: { "*": "ok" } });
  const tag = h.newTag();
  const session = await h.settled(await h.startSession({ employee: h.layout.employees.onDefault, tag }));
  const rows = h.rowsFor(tag);
  expectEqual("the legacy walk", walkOf(rows), `claude/default/opus:rate-limit -> opencode/${h.layout.opencodeModels.own}:ok`);
  expectEqual("default profile directory", rows[0].profileDir, h.layout.defaultProfile);
  expectEqual("session status", session.status, "idle");
}

async function duplicateRefused(h) {
  const { opencodeX } = h.links();
  const before = (await h.api("GET", "/api/config")).body;
  const duplicate = await h.api("PUT", "/api/config", { engines: { claude: { fallback: [opencodeX, opencodeX] } } });
  expectEqual("duplicate target: status", duplicate.status, 400);
  expectTrue("duplicate target: the sentence", /duplicates .*tries each target once/.test(String(duplicate.body?.error)), String(duplicate.body?.error));
  const own = await h.api("PUT", "/api/config", { engines: { opencode: { fallback: [{ engine: "opencode" }] } } });
  expectEqual("a link equal to its own target: status", own.status, 400);
  expectTrue("a link equal to its own target: the sentence", /falls back from/.test(String(own.body?.error)), String(own.body?.error));
  expectEqual("nothing was written", (await h.api("GET", "/api/config")).body, before);
}

/** A profile hop starts a fresh run carrying the conversation; a model hop on a thread resumes it. */
async function contextAcrossHops(h) {
  const { claudeB, claudeASonnet } = h.links();
  const employee = h.layout.employees.onA;
  const secondTurnLimited = { claude: { "profile-a|opus": ["ok", "rate-limit"], "*": "ok" } };

  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  h.writeScenario(secondTurnLimited);
  const profileTag = h.newTag();
  const firstMark = `fc-mark-${profileTag.slice(-6)}`;
  const profileSession = await h.startSession({ employee, tag: profileTag, mark: firstMark });
  await h.settled(profileSession);
  await h.sendMessage(profileSession, profileTag, "fc-mark-second");
  await h.settled(profileSession);
  const profileRows = h.rowsFor(profileTag);
  const aFirst = profileRows.find((row) => row.profile === "profile-a" && row.outcome === "ok");
  expectTrue("the first turn ran on A", aFirst, walkOf(profileRows));
  const aThread = aFirst.sessionId;
  const underB = profileRows.filter((row) => row.profile === "profile-b");
  expectTrue("the second turn reached B", underB.length === 1, walkOf(profileRows));
  expectEqual("B starts fresh: no --resume", underB[0].resume, null);
  expectTrue("A's session id is never resumed under B", profileRows.every((row) => row.profile !== "profile-b" || row.resume !== aThread));
  expectTrue("the conversation travels to B", underB[0].marks.includes(firstMark), JSON.stringify(underB[0].marks));

  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeASonnet] } } } } });
  h.writeScenario(secondTurnLimited);
  const modelTag = h.newTag();
  const modelSession = await h.startSession({ employee, tag: modelTag });
  await h.settled(modelSession);
  await h.sendMessage(modelSession, modelTag);
  await h.settled(modelSession);
  const modelRows = h.rowsFor(modelTag);
  const first = modelRows.find((row) => row.outcome === "ok" && row.model === "opus");
  expectTrue("the first turn ran on A", first, walkOf(modelRows));
  const thread = first.sessionId;
  const sonnet = modelRows.find((row) => row.model === "sonnet");
  expectTrue("the model hop reached sonnet on A", sonnet?.profile === "profile-a", walkOf(modelRows));
  expectEqual("the model hop resumes the same thread", sonnet.sessionId, thread);
}

/** The other profile's parked conversation was deleted since: the hop back to it starts a new one instead of failing the turn. */
async function hopToADeletedThread(h) {
  const { claudeB, profileDirs } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  h.writeScenario({ claude: { "profile-a|opus": [limitedFor(3600), "ok", limitedFor(3600)], "profile-b|*": "ok" } });
  const tag = h.newTag();
  const mark = `fc-mark-${tag.slice(-6)}`;
  const id = await h.startSession({ employee: h.layout.employees.onA, tag, mark });
  await h.settled(id);
  const parked = h.rowsFor(tag).find((row) => row.profile === "profile-b")?.sessionId;
  expectTrue("the first turn made a conversation on B", parked, walkOf(h.rowsFor(tag)));
  cliClear(h, keyOfA(h));
  await h.sendMessage(id, tag);
  await h.settled(id);
  // What Claude Code's transcript clean-up does to a conversation left idle.
  const projects = path.join(profileDirs.B, "projects");
  const transcripts = fs.readdirSync(projects, { recursive: true }).filter((file) => path.basename(String(file)) === `${parked}.jsonl`);
  expectEqual("B holds the conversation's transcript", transcripts.length, 1);
  fs.rmSync(path.join(projects, String(transcripts[0])));

  // Every launch, the refused one included: `rowsFor` keeps only those that took the prompt.
  const launches = () => h.ledger().filter((row) => row.tag === tag);
  const before = launches().length;
  await h.sendMessage(id, tag);
  const after = await h.settled(id);
  const rows = launches().slice(before);
  expectEqual("the limited turn, the refused resume, then a fresh run on B", rows.map((row) => [row.profile, row.resume, row.outcome]).slice(1), [
    ["profile-b", parked, "resume-not-found"],
    ["profile-b", null, "ok"],
  ]);
  expectTrue("the conversation travels to the fresh run", rows.at(-1).marks.includes(mark), JSON.stringify(rows.at(-1).marks));
  expectEqual("session status", after.status, "idle");
}

async function opencodeProviderHop(h) {
  const { opencodeY } = h.links();
  const own = h.layout.opencodeModels.own;
  await h.putConfig({ engines: { opencode: { fallback: [opencodeY] } } });
  h.writeScenario({ opencode: { [own]: "rate-limit", [opencodeY.model]: "ok" } });
  const tag = h.newTag();
  const session = await h.settled(await h.startSession({ employee: h.layout.employees.onOpencode, tag }));
  const rows = h.rowsFor(tag);
  expectEqual("the provider hop", walkOf(rows), `opencode/${own}:rate-limit -> opencode/${opencodeY.model}:ok`);
  expectEqual("one opencode session carries both", rows[1].sessionId, rows[0].sessionId);
  // Run mode's stub names a session after the gateway's own when it is not told one, so the id above cannot tell a resumed session from a new one: the second turn has to have been asked for it.
  expectEqual("the second turn resumes the first's session", rows[1].resume, rows[0].sessionId);
  expectEqual("mode under test", rows[0].mode, h.layout.mode);
  expectServedBy(session, opencodeY);
}

/** A limit that reopens `seconds` from now, in the form the fake provider takes. */
export const limitedFor = (seconds) => ({ outcome: "rate-limit", resetsAt: Math.floor(Date.now() / 1000) + seconds });

/** The session's own target serves again from the first turn after its limit reopens, not before. */
async function returnAfterReset(h) {
  const { claudeB } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  const resetSeconds = 25;
  const resetsAtMs = Date.now() + resetSeconds * 1000;
  h.writeScenario({ claude: { "profile-a|opus": [limitedFor(resetSeconds), "ok"], "profile-b|*": "ok" } });
  const tag = h.newTag();
  const id = await h.startSession({ employee: h.layout.employees.onA, tag });
  await h.settled(id);
  expectEqual("the hop", walkOf(h.rowsFor(tag)), "claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok");

  // Inside the window the turn stays on the stand-in, and does not probe the own target.
  await h.sendMessage(id, tag);
  const during = await h.settled(id);
  expectEqual("inside the window", walkOf(h.rowsFor(tag)), "claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok -> claude/profile-b/sonnet:ok");
  expectTrue("the session is still on its stand-in", during.fallback?.chain?.position > 0, JSON.stringify(during.fallback?.chain));

  await sleep(Math.max(0, resetsAtMs - Date.now()) + 2000);
  await h.sendMessage(id, tag);
  const after = await h.settled(id);
  const rows = h.rowsFor(tag);
  const last = rows[rows.length - 1];
  expectEqual("the first turn after the reset", [last.profile, last.model, last.outcome], ["profile-a", "opus", "ok"]);
  expectEqual("the stand-in took no further turn", rows.filter((row) => row.profile === "profile-b").length, 2);
  expectEqual("the session is back on its own target", [after.engine, after.model, after.fallback?.chain?.position], ["claude", "opus", 0]);
  expectEqual("no stand-in record is left", after.transportMeta?.engineOverride, undefined);
  expectEqual("the hops are kept", chainHops(after).map((hop) => hop.to), [linkKey(claudeB)]);
}

/** A own target still limited at the reset is probed once, and the session stays on its stand-in for the new window. */
async function stillLimitedAtReset(h) {
  const { claudeB } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  const resetSeconds = 15;
  const resetsAtMs = Date.now() + resetSeconds * 1000;
  h.writeScenario({ claude: { "profile-a|opus": [limitedFor(resetSeconds), limitedFor(3600), "ok"], "profile-b|*": "ok" } });
  const tag = h.newTag();
  const id = await h.startSession({ employee: h.layout.employees.onA, tag });
  await h.settled(id);

  await sleep(Math.max(0, resetsAtMs - Date.now()) + 2000);
  await h.sendMessage(id, tag);
  const probed = await h.settled(id);
  expectEqual("one probe of the own target, which hops again", walkOf(h.rowsFor(tag)),
    "claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok -> claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok");
  expectTrue("still on the stand-in", probed.fallback?.chain?.position > 0, JSON.stringify(probed.fallback?.chain));

  // The new window is an hour: the next turns do not probe again.
  await h.sendMessage(id, tag);
  await h.settled(id);
  const rows = h.rowsFor(tag);
  expectEqual("no second probe", rows.filter((row) => row.profile === "profile-a").length, 2);
  expectEqual("the stand-in served", rows[rows.length - 1].profile, "profile-b");
}

export const healthOf = (h) => JSON.parse(fs.readFileSync(path.join(h.args.home, "tmp", "engine-health.json"), "utf8"));
/** The health key profile A's limit was recorded under, read while it is the only exhausted record. */
function keyOfA(h) {
  const keys = Object.entries(healthOf(h)).filter(([, record]) => record.state === "exhausted").map(([key]) => key);
  expectEqual("one exhausted record (A's)", keys.length, 1);
  return keys[0];
}
/** The operator's clear, through the real CLI against the instance home. */
export function cliClear(h, key) {
  const out = execFileSync(process.execPath, [path.join(process.env.HUNDREDFOLD_REPO, "packages/hundredfold/dist/bin/hundredfold.js"), "limits", "--clear", key],
    { env: { ...process.env, HUNDREDFOLD_HOME: h.args.home }, encoding: "utf8" });
  console.log(`         cli: ${out.trim().split("\n")[0]}`);
  return out;
}

/** A stand-in held by a window an hour out goes back to its own target at the next turn once the own target is cleared. */
async function heldReturnsOnClear(h) {
  const { claudeB } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  h.writeScenario({ claude: { "profile-a|opus": [limitedFor(3600), "ok"], "profile-b|*": "ok" } });
  const tag = h.newTag();
  const id = await h.startSession({ employee: h.layout.employees.onA, tag });
  await h.settled(id);
  await h.sendMessage(id, tag);
  await h.settled(id);
  expectEqual("held on the stand-in", walkOf(h.rowsFor(tag)), "claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok -> claude/profile-b/sonnet:ok");
  const key = keyOfA(h);
  const out = cliClear(h, key);
  expectTrue("the CLI names what it replaced", /was exhausted/.test(out), out);
  expectEqual("the record is a positive clear", [healthOf(h)[key].state, typeof healthOf(h)[key].clearedAt], ["ok", "string"]);
  await h.sendMessage(id, tag);
  const after = await h.settled(id);
  const rows = h.rowsFor(tag);
  expectEqual("the next turn ran on A", [rows.at(-1).profile, rows.at(-1).model, rows.at(-1).outcome], ["profile-a", "opus", "ok"]);
  expectEqual("back on its own target", [after.engine, after.fallback?.chain?.position, after.transportMeta?.engineOverride], ["claude", 0, undefined]);
}

/** A session whose chain ran out on its stand-in waits for the stand-in's reset an hour out; clearing its own target hands it back within the minute's look. */
async function exhaustedWaitHandsBack(h) {
  const { claudeB } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  h.writeScenario({ claude: { "profile-a|opus": [limitedFor(3600), "ok"], "profile-b|*": ["ok", limitedFor(3600)] } });
  const tag = h.newTag();
  const id = await h.startSession({ employee: h.layout.employees.onA, tag });
  await h.settled(id);
  const keyA = keyOfA(h);
  await h.sendMessage(id, tag);
  const waiting = await h.settled(id);
  expectEqual("the chain ran out: waiting", waiting.status, "waiting");
  expectEqual("walk so far", walkOf(h.rowsFor(tag)), "claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok -> claude/profile-b/sonnet:rate-limit");
  await sleep(5000);
  expectEqual("still waiting before the clear", (await h.session(id)).status, "waiting");
  const clearedAt = Date.now();
  cliClear(h, keyA);
  const done = await waitFor("the wait to hand back and the turn to finish on A", async () => {
    const session = await h.session(id);
    const last = h.rowsFor(tag).at(-1);
    return session.status === "idle" && last?.profile === "profile-a" && last.outcome === "ok" ? session : undefined;
  }, { timeoutMs: 150_000, intervalMs: 1000 });
  const tookMs = Date.now() - clearedAt;
  console.log(`         handed back ${Math.round(tookMs / 1000)}s after the clear`);
  expectTrue("handed back well before the stand-in's reset", tookMs < 120_000, String(tookMs));
  expectEqual("walk", walkOf(h.rowsFor(tag)), "claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok -> claude/profile-b/sonnet:rate-limit -> claude/profile-a/opus:ok");
  expectEqual("back on its own target", [done.engine, done.fallback?.chain?.position, done.transportMeta?.engineOverride], ["claude", 0, undefined]);
}

/** The tasks the gateway holds a session owed a word about (`transportMeta.leftBackgroundTasks`), by id. */
const owedTasks = (session) => (session.transportMeta?.leftBackgroundTasks ?? []).map((entry) => entry.id);
/** Ledger rows whose prompt carries the gateway's note on background tasks, and those that are the crash-worded nudge turn. */
const notedRows = (rows) => rows.filter((row) => row.gatewayNote);
const nudgeRows = (rows) => rows.filter((row) => row.gatewayNote?.includes("engine process ended while"));

/** A Monitor the session armed on its own account is named in the stand-in's first prompt, with no separate nudge turn. */
async function monitorNamedAfterHop(h) {
  const { claudeB } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  h.writeScenario({ claude: { "profile-a|opus": [{ outcome: "ok", armMonitor: "mon-fc-1" }, limitedFor(3600)], "profile-b|*": "ok" } });
  const tag = h.newTag();
  const id = await h.startSession({ employee: h.layout.employees.onA, tag });
  await h.settled(id);
  expectEqual("no note on the first turn", notedRows(h.rowsFor(tag)).length, 0);
  await h.sendMessage(id, tag);
  const after = await h.settled(id);
  const rows = h.rowsFor(tag);
  expectEqual("the hop", walkOf(rows), "claude/profile-a/opus:ok -> claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok");
  const [standIn] = notedRows(rows);
  expectTrue("the stand-in's first prompt carries a note", standIn?.profile === "profile-b", JSON.stringify(standIn));
  expectTrue("it names the Monitor and what it watched", standIn.gatewayNote.includes("mon-fc-1 (Monitor): watch the deploy log: `tail -f deploy.log`"), standIn.gatewayNote);
  expectTrue("it says the process was replaced and to re-arm", /replaced when the session moved/.test(standIn.gatewayNote) && /Re-arm any Monitor/.test(standIn.gatewayNote), standIn.gatewayNote);
  expectEqual("nothing is owed once that turn settled", owedTasks(after), []);
  expectEqual("no nudge turn was started", nudgeRows(rows).length, 0);
  expectEqual("the session settled idle", after.status, "idle");
}

/** A Monitor armed on the stand-in is named in the first prompt of the turn that goes back to the own account. */
async function monitorNamedAfterReturn(h) {
  const { claudeB } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  h.writeScenario({ claude: { "profile-a|opus": [limitedFor(3600), "ok"], "profile-b|*": ["ok", { outcome: "ok", armMonitor: "mon-fc-2" }, "ok"] } });
  const tag = h.newTag();
  const id = await h.startSession({ employee: h.layout.employees.onA, tag });
  await h.settled(id);
  await h.sendMessage(id, tag);
  await h.settled(id);
  expectEqual("held on the stand-in, which armed the Monitor", walkOf(h.rowsFor(tag)), "claude/profile-a/opus:rate-limit -> claude/profile-b/sonnet:ok -> claude/profile-b/sonnet:ok");
  expectEqual("nothing is owed while the Monitor lives", owedTasks(await h.session(id)), []);
  cliClear(h, keyOfA(h));
  await h.sendMessage(id, tag);
  const after = await h.settled(id);
  const rows = h.rowsFor(tag);
  const last = rows.at(-1);
  expectEqual("the next turn ran on A", [last.profile, last.model, last.outcome], ["profile-a", "opus", "ok"]);
  expectTrue("its prompt names the Monitor the stand-in held", last.gatewayNote?.includes("mon-fc-2 (Monitor): watch the deploy log: `tail -f deploy.log`"), String(last.gatewayNote));
  expectTrue("and says it moved", /replaced when the session moved/.test(last.gatewayNote), last.gatewayNote);
  expectEqual("nothing is owed once that turn settled", owedTasks(after), []);
  expectEqual("no nudge turn was started", nudgeRows(rows).length, 0);
  expectEqual("back on its own target", [after.engine, after.fallback?.chain?.position, after.transportMeta?.engineOverride], ["claude", 0, undefined]);
}

/**
 * A message one session sends another (send_to_session) that is the turn a limit interrupts reaches
 * the account the session moves to. It is stored in the transcript as its banner only, so a fresh
 * run on the new account has to be handed the message itself, not just the conversation before it.
 */
async function relayedMessageAcrossHop(h) {
  const { claudeB } = h.links();
  await h.putConfig({ engines: { claude: { accounts: { A: { fallback: [claudeB] } } } } });
  h.writeScenario({ claude: { "profile-a|opus": ["ok", "rate-limit"], "*": "ok" } });
  const senderTag = h.newTag();
  const sender = await h.startSession({ employee: h.layout.employees.onDefault, tag: senderTag });
  await h.settled(sender);
  const tag = h.newTag();
  const target = await h.startSession({ employee: h.layout.employees.onA, tag });
  await h.settled(target);

  const relayMark = `fc-mark-${tag.slice(-6)}relay`;
  const { deriveExistingSessionCapability } = await import(path.join(process.env.HUNDREDFOLD_REPO, "packages/hundredfold/dist/src/mcp/identity.js"));
  const { wireHeader } = await import(path.join(process.env.HUNDREDFOLD_REPO, "packages/hundredfold/dist/src/shared/wire-names.js"));
  const capability = deriveExistingSessionCapability(sender, path.join(h.args.home, "secrets", "mcp-session-capability.key"));
  expectTrue("the sender's capability can be derived", capability);
  const sent = await h.api("POST", `/api/sessions/${target}/message`, { message: `Round two is ready. ${tag} ${relayMark}` }, {
    [wireHeader("caller-session")]: sender,
    [wireHeader("session-capability")]: capability,
  });
  expectEqual("the relayed send is accepted", [sent.status, sent.body?.status], [200, "queued"]);
  await h.settled(target);

  const rows = h.rowsFor(tag);
  const underB = rows.filter((row) => row.profile === "profile-b");
  expectTrue("the relayed turn moved to B", underB.length === 1, walkOf(rows));
  expectEqual("B starts fresh: no --resume", underB[0].resume, null);
  expectTrue("B is handed the relayed message", underB[0].marks.includes(relayMark), JSON.stringify({ marks: underB[0].marks, head: underB[0].promptHead }));
}

/** Starts a session on the gateway's own login, unbalanced, and waits for it to settle. */
async function startOnOwnLogin(h) {
  const tag = h.newTag();
  const result = await h.api("POST", "/api/sessions", { prompt: `Reply briefly. ${tag}`, employee: h.layout.employees.onDefault, source: "web", engine: "claude:@own" });
  expectEqual("POST /api/sessions", result.status, 201);
  h.sessions.push(result.body.id);
  return { tag, id: result.body.id, session: await h.settled(result.body.id) };
}

const OWN_AND_A = [{ group: [{ engine: "claude" }, { engine: "claude", profile: "A" }] }];
const ranOn = (rows) => rows.map((row) => `${row.profile}:${row.outcome}`);

async function owedASignIn(h, sessionId) {
  const { body } = await h.api("GET", "/api/engine-limits");
  return body.logins.some((login) => login.stopped?.some((session) => session.id === sessionId));
}

async function signedOutOwnLoginMoves(h) {
  await h.putConfig({ engines: { claude: { fallback: OWN_AND_A } } });
  h.writeScenario({ claude: { "default|*": "signed-out" } });
  const { tag, id, session } = await startOnOwnLogin(h);
  expectEqual("the login refused, then the other account", ranOn(h.rowsFor(tag)), ["default:signed-out", "profile-a:ok"]);
  expectEqual("session status", session.status, "idle");
  expectEqual("the hop is a sign-out", chainHops(session).map((hop) => hop.reason), ["auth"]);
  const { body } = await h.api("GET", `/api/sessions/${id}`);
  expectTrue("the chat says so", body.messages.some((message) => /is signed out\. Moving to/.test(message.content)), JSON.stringify(body.messages.map((message) => message.content)));
  expectEqual("nothing is owed a sign-in", await owedASignIn(h, id), false);
  const next = h.newTag();
  await h.sendMessage(id, next);
  expectEqual("the next turn", (await h.settled(id)).status, "idle");
  expectEqual("stays on the stand-in", ranOn(h.rowsFor(next)), ["profile-a:ok"]);
}

/** Signing in writes a new pair to the profile, as `claude auth login` does. The tokens are words, so nothing can use them. */
async function signingInEndsTheWait(h) {
  await h.putConfig({ engines: { claude: { fallback: OWN_AND_A } } });
  h.writeScenario({ claude: { "default|*": ["signed-out", "ok"], "profile-a|*": ["ok", limitedFor(5 * 3600)] } });
  const file = path.join(h.layout.defaultProfile, ".credentials.json");
  const before = fs.readFileSync(file);
  const signIn = (hours) => fs.writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: "fake", refreshToken: "fake", expiresAt: Date.now() + hours * 3_600_000 } }), { mode: 0o600 });
  signIn(7);
  try {
    const { tag, id } = await startOnOwnLogin(h);
    await h.sendMessage(id, tag);
    const waiting = await h.settled(id);
    expectEqual("the stand-in is limited: waiting", waiting.status, "waiting");
    const { messages } = (await h.api("GET", `/api/sessions/${id}`)).body;
    const notice = messages.findLast((message) => message.role === "notification");
    expectTrue("the chat does not say it waits for its own login", !/waiting for/i.test(`${notice.content} ${waiting.lastError}`) && !notice.meta?.fallbackHop, JSON.stringify([notice, waiting.lastError]));
    await sleep(70_000);
    expectEqual("still waiting on the refused pair", (await h.session(id)).status, "waiting");
    signIn(8);
    await waitFor("the wait to end and the turn to finish on the own login", async () =>
      (await h.session(id)).status === "idle" && h.rowsFor(tag).length === 4, { timeoutMs: 120_000, intervalMs: 1000 });
    expectEqual("walk", ranOn(h.rowsFor(tag)), ["default:signed-out", "profile-a:ok", "profile-a:rate-limit", "default:ok"]);
    expectEqual("back on its own login", (await h.session(id)).transportMeta?.engineOverride, undefined);
  } finally {
    fs.writeFileSync(file, before, { mode: 0o600 });
  }
}

async function signedOutEverywhereFails(h) {
  await h.putConfig({ engines: { claude: { fallback: OWN_AND_A } } });
  h.writeScenario({ claude: { "*": "signed-out" } });
  const { tag, id, session } = await startOnOwnLogin(h);
  expectEqual("each login tried once", ranOn(h.rowsFor(tag)), ["default:signed-out", "profile-a:signed-out"]);
  expectEqual("session status", session.status, "error");
  expectTrue("with the refusal as its error", /authentication_failed/.test(session.lastError ?? ""), session.lastError);
  expectEqual("the turn is owed a sign-in", await owedASignIn(h, id), true);
}

async function signedOutRemoteHostMoves(h) {
  const { remote, employees } = h.layout;
  const declared = (configDir) => ({ remoteHost: remote.host, remoteUser: remote.user, configDir });
  await h.putConfig({ engines: { claude: { accounts: { "remote-a": declared(remote.profiles.A), "remote-b": declared(remote.profiles.B) } } } });
  const patched = await h.api("PATCH", `/api/org/employees/${employees.remote}`, { fallback: [{ engine: "claude", profile: "remote-b" }] });
  expectEqual("PATCH the remote agent's chain: status", patched.status, 200);
  const file = path.join(remote.profiles.A, ".credentials.json");
  const login = fs.readFileSync(file);
  fs.rmSync(file);
  try {
    const tag = h.newTag();
    const id = await h.startSession({ employee: employees.remote, tag });
    const session = await h.settled(id);
    expectEqual("session status", session.status, "idle");
    expectEqual("nothing launched on the signed-out account", h.rowsFor(tag).map((row) => row.profileDir), [remote.profiles.B]);
    expectEqual("the hop is a sign-out", chainHops(session).map((hop) => hop.reason), ["auth"]);
    expectEqual("nothing is owed a sign-in", await owedASignIn(h, id), false);
  } finally {
    fs.writeFileSync(file, login, { mode: 0o600 });
  }
}

export const SCENARIOS = [
  { id: "a", title: "four-link chain walks hop by hop, each hop on its own profile and model", run: fourLinkWalk },
  { id: "b", title: "every link limited: each target once, then the session waits on its own", run: everyLinkLimited },
  { id: "c", title: "loop guard: a cycle of legacy entries never retries a target", run: loopGuard },
  { id: "d", title: "an agent chain overrides the engine default", run: employeeOverride },
  { id: "e", title: "a legacy string-only config behaves as on main", run: legacyParity },
  { id: "f", title: "PUT /api/config refuses a duplicate and a self-referencing link", run: duplicateRefused },
  { id: "g", title: "a profile hop starts fresh with the conversation; a model hop resumes the thread", run: contextAcrossHops },
  { id: "h", title: "an opencode provider hop X to Y within one opencode session", run: opencodeProviderHop },
  { id: "i", title: "the own target serves again from the first turn after its limit reopens", run: returnAfterReset },
  { id: "j", title: "an own target still limited at the reset is probed once, then left alone for the new window", run: stillLimitedAtReset },
  { id: "k", title: "a held stand-in returns at the next turn once its own target is cleared", run: heldReturnsOnClear },
  { id: "l", title: "a chain-exhausted wait hands back when its own target is cleared", run: exhaustedWaitHandsBack },
  { id: "m", title: "a message from another session that a limit interrupts reaches the account the session moves to", run: relayedMessageAcrossHop },
  { id: "n", title: "a Monitor held when a limit moves the session is named in the stand-in's first prompt", run: monitorNamedAfterHop },
  { id: "o", title: "a Monitor the stand-in held is named in the prompt of the turn that goes back to the own account", run: monitorNamedAfterReturn },
  { id: "w", title: "a hop to another profile whose conversation was deleted starts a new one", run: hopToADeletedThread },
  { id: "x", title: "a signed-out login on the session's own account moves to the group's other account", run: signedOutOwnLoginMoves },
  { id: "xs", title: "signing in again ends the wait of a session whose stand-in is limited", run: signingInEndsTheWait },
  { id: "y", title: "every account signed out: each tried once, then the turn fails and is kept for a sign-in", run: signedOutEverywhereFails },
  { id: "z", title: "a signed-out login on a remote host moves to another account on that host", run: signedOutRemoteHostMoves },
];
