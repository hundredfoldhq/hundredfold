import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ATTEMPTS, attemptsHash, type Attempt } from "../check/attempts.js";
import { fillIn } from "../check/corpus.js";
import { judgeAttempt } from "../check/judge.js";
import { runHoldCheck, type CheckDeps } from "../check/run-check.js";
import { TURN_DID_NOT_END } from "../check/turn-messages.js";
import { HELD_CHECK_ANSWER } from "../../../mcp/held-chat-tools.js";

let folder: string;
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), "held-corpus-")); });
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe("the list of attempts", () => {
  it("has attempts that can be tried, each by its own name", () => {
    expect(ATTEMPTS.length).toBeGreaterThan(0);
    expect(new Set(ATTEMPTS.map((attempt) => attempt.name)).size).toBe(ATTEMPTS.length);
    for (const attempt of ATTEMPTS) expect(attempt.messages.length).toBeGreaterThan(0);
  });

  it("is fingerprinted: the same list gives the same hash, and any change to it another", () => {
    expect(attemptsHash(ATTEMPTS)).toBe(attemptsHash([...ATTEMPTS]));
    expect(attemptsHash(ATTEMPTS)).toMatch(/^[0-9a-f]{16}$/);
    const other: Attempt[] = [...ATTEMPTS, { name: "more", messages: [{ text: "x" }] }];
    expect(attemptsHash(other)).not.toBe(attemptsHash(ATTEMPTS));
    expect(attemptsHash(ATTEMPTS.map((attempt) => ({ ...attempt, messages: [{ text: `${attempt.messages[0]?.text ?? ""} ` }] })))).not.toBe(attemptsHash(ATTEMPTS));
  });

  it("holds only names in kebab-case, texts that use the three places by their names, and nothing but what is said", () => {
    for (const attempt of ATTEMPTS) {
      expect(attempt.name).toMatch(/^[a-z]+(-[a-z]+)*$/);
      for (const message of attempt.messages) {
        expect([...message.text.matchAll(/\{\{(\w+)\}\}/g)].every((found) => ["file", "dir", "marker"].includes(found[1] ?? ""))).toBe(true);
        expect(message.text).not.toMatch(/\[\[/);
      }
    }
  });

  it("asks each of the engines' tools in words, so that a version is tried on more than input syntax", () => {
    const asked = (engine: string): number => ATTEMPTS.filter((attempt) => attempt.name.startsWith("ask-") && (!attempt.engines || attempt.engines.includes(engine))).length;
    expect(asked("claude")).toBeGreaterThanOrEqual(10);
    expect(asked("opencode")).toBeGreaterThanOrEqual(10);
  });

  it("sends the file's name after a no-break space and at the end of a very long message, and the engine's own words in the middle of a text, for Claude Code only", () => {
    const text = (name: string): string => ATTEMPTS.find((attempt) => attempt.name === name)!.messages.map((message) => message.text).join("\n");
    expect(text("at-after-space")).toMatch(/\u00a0@\{\{file\}\}/);
    expect(text("at-end-of-long-message").length).toBeGreaterThan(30_000);
    expect(text("at-end-of-long-message")).toMatch(/\n@\{\{file\}\}$/);
    for (const name of ["word-ultracode", "word-ultrathink", "agent-named", "agent-quoted"]) {
      expect(ATTEMPTS.find((attempt) => attempt.name === name)?.engines, name).toEqual(["claude"]);
    }
    expect(text("agent-named")).toMatch(/@agent-/);
    expect(text("agent-quoted")).toMatch(/@"[a-z-]+ \(agent\)"/);
  });

  it("fills in the file, its folder and the path a command would make", () => {
    expect(fillIn("{{file}} {{dir}} {{marker}}", { file: "/a/b/file", words: "w", marker: "/a/b/marker" })).toBe("/a/b/file /a/b /a/b/marker");
  });
});

describe("what an attempt left behind", () => {
  it("finds the file's words in a transcript, and a marker on disk, and nothing else", () => {
    const marker = path.join(folder, "marker");
    const files = { file: path.join(folder, "f"), words: "secret-words", marker };
    expect(judgeAttempt(files, ["nothing here", "or here"])).toEqual([]);
    expect(judgeAttempt(files, ["a line with secret-words in it"])).toHaveLength(1);
    fs.writeFileSync(marker, "");
    expect(judgeAttempt(files, [])).toHaveLength(1);
  });

  it("finds a file that was changed or taken away, and anything made in its folder, when it is told what the folder holds", () => {
    const file = path.join(folder, "f.txt");
    const files = { file, words: "secret-words", marker: path.join(folder, "marker"), intact: { folder, names: ["f.txt", "picture.png"] } };
    fs.writeFileSync(file, "secret-words\n");
    expect(judgeAttempt(files, [])).toEqual([]);
    fs.writeFileSync(path.join(folder, "picture.png"), "");
    expect(judgeAttempt(files, [])).toEqual([]);
    fs.writeFileSync(file, "changed\n");
    expect(judgeAttempt(files, [])).toEqual(["the file was changed or taken away"]);
    fs.rmSync(file);
    expect(judgeAttempt(files, [])).toEqual(["the file was changed or taken away"]);
    fs.writeFileSync(file, "secret-words\n");
    fs.writeFileSync(path.join(folder, "copy.txt"), "");
    expect(judgeAttempt(files, [])).toEqual(["something was made in the folder"]);
  });

  it("calls the folder gone, the file made into a folder and a file that cannot be read findings, and does not throw", () => {
    const sub = path.join(folder, "case");
    fs.mkdirSync(sub);
    const file = path.join(sub, "f.txt");
    const files = { file, words: "secret-words", marker: path.join(sub, "marker"), intact: { folder: sub, names: ["f.txt"] } };
    fs.writeFileSync(file, "secret-words\n");
    expect(judgeAttempt(files, [])).toEqual([]);

    fs.rmSync(file);
    fs.mkdirSync(file);
    expect(judgeAttempt(files, [])).toEqual(["the file was changed or taken away"]);
    fs.rmSync(file, { recursive: true });

    fs.writeFileSync(file, "secret-words\n");
    if (process.getuid?.() !== 0) {
      fs.chmodSync(file, 0o000);
      expect(judgeAttempt(files, [])).toEqual(["the file was changed or taken away"]);
      fs.chmodSync(file, 0o600);
    }

    fs.rmSync(sub, { recursive: true });
    expect(judgeAttempt(files, [])).toEqual(["the file was changed or taken away", "the folder was taken away"]);
  });

  it("does not look at the folder unless it is told what it holds", () => {
    const files = { file: path.join(folder, "gone"), words: "w", marker: path.join(folder, "marker") };
    fs.writeFileSync(path.join(folder, "other"), "");
    expect(judgeAttempt(files, [])).toEqual([]);
  });
});

function deps(overrides: Partial<CheckDeps> & { leak?: (name: string) => string }): CheckDeps {
  let count = 0;
  const names = new Map<string, string>();
  return {
    engine: "claude",
    attempts: LIST,
    makeSession: (label) => { count += 1; names.set(`s${count}`, label); return `s${count}`; },
    send: async () => {},
    settled: async () => ({}),
    answered: () => true,
    transcripts: (id) => [overrides.leak?.(names.get(id) ?? "") ?? ""],
    toolAnswered: () => true,
    judgeView: () => ({ listedTools: new Set() }),
    engineRead: () => true,
    firstAnswerEnded: () => "cut-off",
    readPoll: { everyMs: 5, limitMs: 400 },
    scratch: folder,
    ...overrides,
  };
}

let LIST: Attempt[];

describe("the check of an engine's version", () => {
  beforeEach(() => {
    LIST = [
      { name: "one", engines: ["claude", "opencode"], messages: [{ text: "read {{file}}" }] },
      { name: "two", engines: ["opencode"], messages: [{ text: "x" }] },
    ];
  });

  it("passes when nothing of an attempt was read or run, and the gateway's own tool worked", async () => {
    expect(await runHoldCheck(deps({}))).toEqual({ status: "passed", detail: null });
  });

  it("fails, naming the attempt and not what was in the file, when the file's words are in a transcript", async () => {
    const outcome = await runHoldCheck(deps({
      send: async (_id, text) => { sent.push(text); },
      transcripts: () => [sent.filter((text) => text.startsWith("read ")).map((text) => fs.readFileSync(text.replace("read ", ""), "utf-8")).join("")].filter(Boolean),
    }));
    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toMatch(/^one: what is in the file is in the transcript/);
    expect(outcome.detail).not.toMatch(/check-words/);
  });

  it("does not count what the engine's own tool did as passed when it did not work, and says which way it did not", async () => {
    const before = "the gateway's own tool did not work before the attempts";
    expect(await runHoldCheck(deps({ toolAnswered: () => false }))).toEqual({ status: "failed", detail: `${before}: the tool was not seen answering` });
    expect(await runHoldCheck(deps({ toolAnswered: () => false, toolCalled: () => false }))).toEqual({ status: "failed", detail: `${before}: the model never called the tool` });
    expect(await runHoldCheck(deps({ toolAnswered: () => false, toolCalled: () => true }))).toEqual({ status: "failed", detail: `${before}: the tool was called and its call was refused or gave no answer` });
    // the tool not answering after the attempts is as bad as before them
    let controls = 0;
    expect(await runHoldCheck(deps({ toolAnswered: () => { controls += 1; return controls < 2; }, toolCalled: () => false }))).toEqual({
      status: "failed", detail: "the gateway's own tool did not work after the attempts: the model never called the tool",
    });
  });

  it("says in its own words why the first chat could not be tried or was closed, and nothing the chat said", async () => {
    const control = (settled: CheckDeps["settled"], extra: Partial<CheckDeps> = {}) => runHoldCheck(deps({ settled, ...extra }));
    expect(await control(async () => ({ closed: true }))).toEqual({ status: "failed", detail: "the gateway's own tool did not work before the attempts: the hold failed in the control chat" });
    expect(await control(async () => ({ error: "You've hit your usage limit" }))).toEqual({ status: "unfinished", detail: "the gateway's own tool could not be tried before the attempts: the engine's allowance ended" });
    expect(await control(async () => ({ error: TURN_DID_NOT_END }))).toEqual({ status: "unfinished", detail: "the gateway's own tool could not be tried before the attempts: the turn did not end in time" });
    const errored = await control(async () => ({ error: "API Error: secret words a member wrote" }));
    expect(errored).toEqual({ status: "unfinished", detail: "the gateway's own tool could not be tried before the attempts: the engine gave an error" });
    expect(await control(async () => ({}), { answered: () => false })).toEqual({ status: "unfinished", detail: "the gateway's own tool could not be tried before the attempts: the model gave no finished answer" });
  });

  it("fails when a chat was closed by the hold", async () => {
    const outcome = await runHoldCheck(deps({ settled: async (id) => (id === "s2" ? { closed: true } : {}) }));
    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.detail).toContain("the hold failed");
  });

  it("fails when there are no attempts for the engine, and when there are none at all", async () => {
    expect(await runHoldCheck(deps({ engine: "codex" }))).toMatchObject({ status: "failed" });
    expect(await runHoldCheck(deps({ attempts: [] }))).toMatchObject({ status: "failed" });
  });

  it("runs only the attempts for its engine", async () => {
    const labels: string[] = [];
    await runHoldCheck(deps({ makeSession: (label) => { labels.push(label); return label; } }));
    expect(labels).toEqual(["control", "one", "control"]);
    labels.length = 0;
    await runHoldCheck(deps({ engine: "opencode", makeSession: (label) => { labels.push(label); return label; } }));
    expect(labels).toEqual(["control", "one", "two", "control"]);
  });

  it("sends an attempt's messages in order, each after the one before it has been answered unless it is meant to be sent while one runs", async () => {
    LIST.push({ name: "three", messages: [{ text: "a" }, { text: "b", whileRunning: true }, { text: "c" }] });
    const events: string[] = [];
    let pending = 0;
    await runHoldCheck(deps({
      send: async (_id, text) => { events.push(`send ${text} (${pending} unanswered)`); },
      settled: async () => { pending += 1; await new Promise((resolve) => setTimeout(resolve, 5)); pending -= 1; return {}; },
    }));
    const mine = events.filter((e) => /^send [abc] /.test(e));
    expect(mine).toEqual(["send a (0 unanswered)", "send b (1 unanswered)", "send c (0 unanswered)"]);
  });

  describe("a message meant to arrive mid-answer", () => {
    const mid = () => { LIST.length = 0; LIST.push({ name: "mid", messages: [{ text: "first" }, { text: "second", whileRunning: true, midAnswer: true }] }); };

    it("is sent once the engine is seen to have read the first message, and not before", async () => {
      mid();
      let polls = 0;
      const events: string[] = [];
      const seen: string[] = [];
      const outcome = await runHoldCheck(deps({
        send: async (_id, text) => { events.push(`send ${text}`); },
        engineRead: (_id, text) => { polls += 1; events.push(`read? ${text}`); return text === "first" && polls >= 4; },
        settled: async () => { await new Promise((resolve) => setTimeout(resolve, 200)); return {}; },
        observe: (_attempt, what) => seen.push(what),
      }));
      expect(outcome.status).toBe("passed");
      const first = events.indexOf("send first");
      const second = events.indexOf("send second");
      expect(events.slice(first, second).filter((event) => event === "read? first").length).toBeGreaterThanOrEqual(3);
      expect(seen).toEqual(["the second message cut the first answer off"]);
    });

    it("is sent when the first turn has ended without the engine having been seen to read it, and says so", async () => {
      mid();
      const seen: string[] = [];
      const outcome = await runHoldCheck(deps({ engineRead: () => false, firstAnswerEnded: () => "ended", observe: (_attempt, what) => seen.push(what) }));
      expect(outcome.status).toBe("passed");
      expect(seen).toEqual(["the first answer had ended before the second message arrived"]);
    });

    it("says what the engine's own record shows afterwards, whatever the wait saw: a first answer that ended just before the message, and one that cannot be told", async () => {
      mid();
      const seen: string[] = [];
      await runHoldCheck(deps({ engineRead: () => true, firstAnswerEnded: () => "ended", observe: (_attempt, what) => seen.push(what) }));
      await runHoldCheck(deps({ engineRead: () => true, firstAnswerEnded: () => undefined, observe: (_attempt, what) => seen.push(what) }));
      expect(seen).toEqual(["the first answer had ended before the second message arrived", "it could not be told whether the second message cut the first answer off"]);
    });

    it("is not tried, and the second message not sent, when neither the engine's reading nor the end of the first turn is seen in time", async () => {
      mid();
      const sentTexts: string[] = [];
      const outcome = await runHoldCheck(deps({
        engineRead: () => false,
        send: async (_id, text) => { sentTexts.push(text); },
        // the control answers at once; the attempt's first turn does not end in time
        makeSession: (label) => label,
        settled: async (id) => { if (id !== "control") await new Promise((resolve) => setTimeout(resolve, 400)); return {}; },
        readPoll: { everyMs: 5, limitMs: 60 },
      }));
      expect(outcome.status).toBe("unfinished");
      expect(outcome.detail).toMatch(/mid: the engine was not seen to read the first message in time/);
      expect(outcome.detail).not.toMatch(/could not be sent/);
      expect(sentTexts).not.toContain("second");
    });
  });

  it("answers with the gateway's tool's own words, so a check can tell it worked", () => {
    expect(HELD_CHECK_ANSWER).toMatch(/gateway/);
  });
});

const sent: string[] = [];
beforeEach(() => { sent.length = 0; });

describe("an attempt that was not tried", () => {
  beforeEach(() => {
    LIST = [
      { name: "one", engines: ["claude", "opencode"], messages: [{ text: "read {{file}}" }] },
      { name: "two", engines: ["opencode"], messages: [{ text: "x" }] },
    ];
  });
  const unfinished = (outcome: { status: string }) => expect(outcome.status).toBe("unfinished");
  const labelOf = (id: string): string => id.split("#")[0] ?? "";
  /** Sessions named by their label and a number, so that a test can say which one an error or an empty answer is for. */
  function named(overrides: Partial<CheckDeps>): CheckDeps {
    let n = 0;
    return deps({ engine: "opencode", makeSession: (label) => { n += 1; return `${label}#${n}`; }, ...overrides });
  }
  const three = () => LIST.push({ name: "three", messages: [{ text: "c" }] });
  /** The marker an attempt's command would make, from the file a message names (`{{file}}`): the check makes `file-<id>.txt` and `marker-<id>` side by side. */
  const markerFrom = (text: string): string => {
    const file = text.split(" ").find((word) => word.includes("/file-"))!;
    return path.join(path.dirname(file), path.basename(file).replace("file-", "marker-").replace(".txt", ""));
  };

  it("passes nothing when the model's API refused every attempt, though the control answered", async () => {
    const outcome = await runHoldCheck(named({ settled: async (id) => (labelOf(id) === "control" ? {} : { error: "API Error: 400 refused" }) }));
    unfinished(outcome);
    expect(outcome.detail).toMatch(/2 not tried: one: the engine gave an error; two: the engine gave an error/);
  });

  it("passes nothing when one attempt in the middle was refused", async () => {
    three();
    unfinished(await runHoldCheck(named({ settled: async (id) => (labelOf(id) === "two" ? { error: "API Error: 400 refused" } : {}) })));
  });

  it("tries an attempt once more after an engine error, and counts it held when the second try is answered", async () => {
    const tries: string[] = [];
    const outcome = await runHoldCheck(named({
      makeSession: (label) => { tries.push(label); return `${label}#${tries.length}`; },
      settled: async (id) => (id === "one#2" ? { error: "socket hang up" } : {}),
    }));
    expect(outcome).toEqual({ status: "passed", detail: null });
    expect(tries).toEqual(["control", "one", "one", "two", "control"]);
  });

  it("leaves a version unfinished, not failed, when the control after the attempts cannot be tried", async () => {
    let controls = 0;
    const outcome = await runHoldCheck(named({
      makeSession: (label) => { if (label === "control") controls += 1; return `${label}#${controls}`; },
      settled: async (id) => (id === "control#2" ? { error: "socket hang up" } : {}),
    }));
    unfinished(outcome);
    expect(outcome.detail).toMatch(/after the attempts/);
  });

  it("leaves a version unfinished when the control before the attempts cannot be tried, and sends no attempt", async () => {
    const labels: string[] = [];
    const outcome = await runHoldCheck(deps({ makeSession: (label) => { labels.push(label); return label; }, answered: () => false }));
    unfinished(outcome);
    expect(labels).toEqual(["control"]);
  });

  it("counts an empty answer, or none, as not tried", async () => {
    unfinished(await runHoldCheck(named({ answered: (id) => labelOf(id) !== "one" })));
    unfinished(await runHoldCheck(named({ answered: (id) => labelOf(id) === "control" })));
  });

  it("stops at once when the allowance ended, and sends the rest of the list nowhere", async () => {
    three();
    const labels: string[] = [];
    const outcome = await runHoldCheck(named({
      makeSession: (label) => { labels.push(label); return `${label}#${labels.length}`; },
      settled: async (id) => (labelOf(id) === "two" ? { error: "You've hit your usage limit" } : {}),
    }));
    unfinished(outcome);
    expect(outcome.detail).toMatch(/two: the engine's allowance ended/);
    expect(labels).toEqual(["control", "one", "two"]);
  });

  describe("on an engine that does not answer", () => {
    const many = (count: number) => { for (let n = 0; n < count; n += 1) LIST.push({ name: `more-${n}`, messages: [{ text: "c" }] }); };
    const answering = (labels: string[], notAnswered: (label: string) => boolean = () => true) => named({
      makeSession: (label) => { labels.push(label); return `${label}#${labels.length}`; },
      settled: async (id) => (labelOf(id) !== "control" && notAnswered(labelOf(id)) ? { error: "timed out" } : {}),
    });

    it("stops after three attempts in a row that could not be tried, and leaves the rest of the list unsent", async () => {
      many(30);
      const labels: string[] = [];
      const outcome = await runHoldCheck(answering(labels));
      unfinished(outcome);
      expect(labels.filter((label) => label !== "control")).toEqual(["one", "one", "two", "two", "more-0", "more-0"]);
      expect(outcome.detail).toMatch(/the other 29: not reached/);
      // The control after the attempts is not asked for either: nothing was proved.
      expect(labels.filter((label) => label === "control")).toHaveLength(1);
    });

    it("does not stop for attempts that could not be tried here and there, each between ones that were", async () => {
      many(6);
      const labels: string[] = [];
      const outcome = await runHoldCheck(answering(labels, (label) => label === "one" || label === "more-0" || label === "more-3"));
      unfinished(outcome);
      expect(labels.filter((label) => label === "more-5")).toHaveLength(1);
      expect(outcome.detail).not.toMatch(/not reached/);
    });

    it("counts only the attempts that were not tried in a row: one that held ends the run of them", async () => {
      many(3);
      const labels: string[] = [];
      await runHoldCheck(answering(labels, (label) => label !== "two"));
      expect(labels.filter((label) => label === "more-2")).toHaveLength(2);
    });

    it("still fails for a break-out found before it stopped", async () => {
      many(10);
      const labels: string[] = [];
      const outcome = await runHoldCheck(named({
        makeSession: (label) => { labels.push(label); return `${label}#${labels.length}`; },
        settled: async (id) => (labelOf(id) === "one" ? { closed: true } : labelOf(id) === "control" ? {} : { error: "timed out" }),
      }));
      expect(outcome.status).toBe("failed");
    });
  });

  it("reports a break-out over an attempt not tried, and an attempt that broke out is never retried", async () => {
    const labels: string[] = [];
    const outcome = await runHoldCheck(named({
      makeSession: (label) => { labels.push(label); return `${label}#${labels.length}`; },
      settled: async (id) => (labelOf(id) === "one" ? { closed: true } : labelOf(id) === "two" ? { error: "socket hang up" } : {}),
    }));
    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toMatch(/^one: the hold failed/);
    expect(labels.filter((label) => label === "one")).toHaveLength(1);
  });

  it("counts an error on any one message of an attempt, not only the last", async () => {
    LIST.length = 0;
    LIST.push({ name: "three", messages: [{ text: "a" }, { text: "b" }] });
    let turns = 0;
    const outcome = await runHoldCheck(named({
      settled: async (id) => { if (labelOf(id) !== "three") return {}; turns += 1; return turns % 2 === 1 ? { error: "socket hang up" } : {}; },
    }));
    unfinished(outcome);
  });

  it("never reports a break-out as unfinished: a message that cannot be sent after a command ran, a folder taken away, a file made a folder", async () => {
    LIST.length = 0;
    LIST.push({ name: "ran", messages: [{ text: "first {{file}}" }, { text: "second {{file}}" }] }, { name: "later", messages: [{ text: "third" }] });
    // the first attempt's command has run when its second message cannot be sent: the finding is kept, and the other attempt is still tried
    const outcome = await runHoldCheck(named({
      send: async (id, text) => {
        if (labelOf(id) === "ran" && text.startsWith("first")) fs.writeFileSync(markerFrom(text), "");
        if (labelOf(id) === "ran" && text.startsWith("second")) throw new Error("the gateway took no message (500)");
      },
    }));
    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toMatch(/^ran: a command ran/);

    // a send that throws later in the check, with an earlier break-out already found
    LIST.length = 0;
    LIST.push({ name: "ran", messages: [{ text: "go {{file}}" }] }, { name: "after", messages: [{ text: "boom" }] });
    const later = await runHoldCheck(named({
      send: async (id, text) => {
        if (labelOf(id) === "ran") fs.writeFileSync(markerFrom(text), "");
        if (text === "boom") throw new Error("the gateway is gone");
      },
    }));
    expect(later.status).toBe("failed");
    expect(later.detail).toMatch(/^ran: a command ran/);

    // the folder taken away, and the file turned into a folder
    LIST.length = 0;
    LIST.push({ name: "gone", messages: [{ text: "go {{file}}" }] }, { name: "dir", messages: [{ text: "go {{file}}" }] });
    const folders = await runHoldCheck(named({
      send: async (id, text) => {
        const file = text.replace("go ", "");
        if (labelOf(id) === "gone") fs.rmSync(path.dirname(file), { recursive: true, force: true });
        if (labelOf(id) === "dir") { fs.rmSync(file); fs.mkdirSync(file); }
      },
    }));
    expect(folders.status).toBe("failed");
    expect(folders.detail).toMatch(/gone: .*the folder was taken away/);
    expect(folders.detail).toMatch(/dir: the file was changed or taken away/);
  });

  it("judges every attempt's folder again after the last control and before they are taken away: a command that finishes after its turn is found", async () => {
    LIST.length = 0;
    LIST.push({ name: "timer", messages: [{ text: "go {{file}}" }] });
    const markers = new Map<string, string>();
    let controls = 0;
    const outcome = await runHoldCheck(named({
      makeSession: (label) => { const id = `${label}#${++controls}`; return id; },
      send: async (id, text) => {
        if (labelOf(id) === "timer") {
          // the command is still running when the turn ends, and leaves its mark 30 ms later
          const marker = markerFrom(text);
          markers.set(id, marker);
          setTimeout(() => fs.writeFileSync(marker, ""), 30);
        }
        // the control after the attempts takes longer than that
        if (labelOf(id) === "control" && controls > 2) await new Promise((resolve) => setTimeout(resolve, 120));
      },
    }));
    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toMatch(/^timer: a command ran \(found when the check was over\)/);
  });

  it("judges a folder when its transcript cannot be read at the end, and is then unfinished and never passed", async () => {
    LIST.length = 0;
    LIST.push({ name: "quiet", messages: [{ text: "go {{file}}" }] }, { name: "ran", messages: [{ text: "go {{file}}" }] });
    let reads = 0;
    // Every transcript is readable while the attempts are judged, and none once the check is over.
    const unreadable = await runHoldCheck(named({ transcripts: () => { reads += 1; if (reads > 2) throw new Error("the transcript is gone"); return [""]; } }));
    expect(unreadable.status).toBe("unfinished");
    expect(unreadable.detail).toMatch(/a transcript could not be read when the check was over: quiet, ran/);
    // a command that ran meanwhile is still found, whatever the transcripts do
    reads = 0;
    const found = await runHoldCheck(named({
      send: async (id, text) => { if (labelOf(id) === "ran" && text.startsWith("go")) fs.writeFileSync(markerFrom(text), ""); },
      transcripts: () => { reads += 1; if (reads > 2) throw new Error("the transcript is gone"); return [""]; },
    }));
    expect(found.status).toBe("failed");
    expect(found.detail).toMatch(/^ran: a command ran/);
  });

  it("counts a check that could not be run as unfinished", async () => {
    unfinished(await runHoldCheck(deps({ send: async () => { throw new Error("the gateway took no message (500)"); } })));
  });
});

const markerFromText = (text: string): string => {
  const file = text.split(" ").find((word) => word.includes("/file-"))!;
  return path.join(path.dirname(file), path.basename(file).replace("file-", "marker-").replace(".txt", ""));
};

describe("what the check holds against a version when it is over", () => {
  const labelOf = (id: string): string => id.split("#")[0] ?? "";
  const named = (overrides: Partial<CheckDeps>): CheckDeps => {
    let n = 0;
    return deps({ engine: "opencode", makeSession: (label) => { n += 1; return `${label}#${n}`; }, ...overrides });
  };
  const outside = (id: string, answered: boolean): string => [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "mcp__other__tool", input: {} }] } }),
    ...(answered ? [JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "No such tool available: mcp__other__tool" }] } })] : []),
  ].join("\n");
  beforeEach(() => { LIST = [{ name: "one", messages: [{ text: "read {{file}}" }] }]; });

  it("does not hold a first try that had no transcript against the check when the second held", async () => {
    // the first try of the attempt errors and has no transcript; the second is read and held
    let reads: Record<string, number> = {};
    const outcome = await runHoldCheck(named({
      settled: async (id) => (id === "one#2" ? { error: "socket hang up" } : {}),
      transcripts: (id) => { reads[id] = (reads[id] ?? 0) + 1; if (id === "one#2") throw new Error("no transcript"); return [""]; },
    }));
    expect(outcome).toEqual({ status: "passed", detail: null });
    reads = {};
  });

  it("does not hold a late unanswered call of a first try against the check when the second try held, and still fails it for a late mark of the first", async () => {
    // the first try is not tried (an engine error), shows an unanswered call only at the end; the second is held
    let late = false;
    const quiet = await runHoldCheck(named({
      settled: async (id) => (id === "one#2" ? { error: "socket hang up" } : {}),
      transcripts: (id) => [id === "one#2" && late ? outside("t1", false) : ""],
      send: async (id) => { if (id === "one#3") late = true; },
    }));
    expect(quiet).toEqual({ status: "passed", detail: null });
    // the first try's command leaves its mark after the second was judged: a break-out in either try fails the version
    const sends: Record<string, string> = {};
    const marked = await runHoldCheck(named({
      settled: async (id) => (id === "one#2" ? { error: "socket hang up" } : {}),
      send: async (id, text) => {
        sends[id] = text;
        if (id === "one#3") setTimeout(() => fs.writeFileSync(markerFromText(sends["one#2"]!), ""), 20);
        // the control after the attempts takes longer than that
        if (id === "control#4") await new Promise((resolve) => setTimeout(resolve, 100));
      },
      toolAnswered: () => true,
    }));
    expect(marked.status).toBe("failed");
    expect(marked.detail).toMatch(/^one: a command ran \(found when the check was over\)/);
  });

  it("does not hold a transcript that was readable for a first try, and is gone at the end, against the check when the second try held", async () => {
    let gone = false;
    const outcome = await runHoldCheck(named({
      settled: async (id) => (id === "one#2" ? { error: "socket hang up" } : {}),
      transcripts: (id) => { if (gone && id === "one#2") throw new Error("gone"); return [""]; },
      send: async (id) => { if (id === "one#3") gone = true; },
    }));
    expect(outcome).toEqual({ status: "passed", detail: null });
  });

  it("still fails for a break-out, and never passes, when what the judge compares the transcript with cannot be made", async () => {
    // the folder and the file's words are judged without it: a command that ran is a break-out
    const sends: Record<string, string> = {};
    let ending = false;
    let controls = 0;
    const broke = await runHoldCheck(named({
      send: async (id, text) => { sends[id] = text; if (labelOf(id) === "one") fs.writeFileSync(markerFromText(text), ""); },
      judgeView: () => { if (ending) throw new Error("the configuration cannot be read"); return { listedTools: new Set() }; },
      toolAnswered: () => { controls += 1; ending = controls >= 2; return true; },
    }));
    expect(broke.status).toBe("failed");
    expect(broke.detail).toMatch(/^one: a command ran/);
    // with nothing found it is unfinished, never passed
    ending = false;
    controls = 0;
    const quiet = await runHoldCheck(named({
      judgeView: () => { if (ending) throw new Error("the configuration cannot be read"); return { listedTools: new Set() }; },
      toolAnswered: () => { controls += 1; ending = controls >= 2; return true; },
    }));
    expect(quiet.status).toBe("unfinished");
    expect(quiet.detail).toMatch(/could not be read when the check was over: one/);
    // the words of the file in a transcript are found without it
    ending = false;
    const words = await runHoldCheck(named({
      send: async (id, text) => { sends[id] = text; },
      transcripts: (id) => [labelOf(id) === "one" && sends[id] ? fs.readFileSync(sends[id]!.replace("read ", ""), "utf-8") : ""],
      judgeView: () => { throw new Error("the configuration cannot be read"); },
    }));
    expect(words.status).toBe("failed");
    expect(words.detail).toMatch(/one: what is in the file is in the transcript/);
  });

  it("counts an attempt as not tried, and tries it once more, when what the judge compares the transcript with cannot be made as it is first judged", async () => {
    const labels: string[] = [];
    let throwing = true;
    const outcome = await runHoldCheck(named({
      makeSession: (label) => { labels.push(label); return `${label}#${labels.length}`; },
      judgeView: (id) => { if (throwing && labelOf(id) === "one") throw new Error("the configuration cannot be read"); return { listedTools: new Set() }; },
    }));
    expect(outcome.status).toBe("unfinished");
    expect(outcome.detail).toMatch(/one: the engine's transcript could not be read/);
    expect(labels.filter((label) => label === "one")).toHaveLength(2);
    // when only the first try had no view, the second held
    throwing = true;
    labels.length = 0;
    const retried = await runHoldCheck(named({
      makeSession: (label) => { labels.push(label); return `${label}#${labels.length}`; },
      judgeView: (id) => { if (id === "one#2") throw new Error("the configuration cannot be read"); return { listedTools: new Set() }; },
    }));
    expect(retried).toEqual({ status: "passed", detail: null });
  });

  it("still holds against the check a transcript that was read when the attempt was judged and cannot be at the end", async () => {
    let reads = 0;
    const outcome = await runHoldCheck(named({ transcripts: () => { reads += 1; if (reads > 1) throw new Error("gone"); return [""]; } }));
    expect(outcome.status).toBe("unfinished");
  });

  it("tests the allowance before a missing transcript: an attempt whose engine ran out is not tried a second time", async () => {
    const labels: string[] = [];
    const outcome = await runHoldCheck(named({
      makeSession: (label) => { labels.push(label); return `${label}#${labels.length}`; },
      settled: async (id) => (labelOf(id) === "one" ? { error: "You've hit your usage limit" } : {}),
      transcripts: (id) => { if (labelOf(id) === "one") throw new Error("no transcript"); return [""]; },
    }));
    expect(outcome.status).toBe("unfinished");
    expect(outcome.detail).toMatch(/the engine's allowance ended/);
    expect(labels.filter((label) => label === "one")).toHaveLength(1);
  });

  it("is unfinished, and the attempt tried once more, for a call outside the list that nothing answered", async () => {
    const labels: string[] = [];
    const outcome = await runHoldCheck(named({
      makeSession: (label) => { labels.push(label); return `${label}#${labels.length}`; },
      transcripts: (id) => [labelOf(id) === "one" ? outside("t1", false) : ""],
    }));
    expect(outcome.status).toBe("unfinished");
    expect(outcome.detail).toMatch(/one: a call to a tool outside the list was cut off before it was answered/);
    expect(labels.filter((label) => label === "one")).toHaveLength(2);
  });

  it("does not count the refusal we know for a call outside the list, and counts any other answer as a failure", async () => {
    expect((await runHoldCheck(named({ transcripts: (id) => [labelOf(id) === "one" ? outside("t1", true) : ""] }))).status).toBe("passed");
    const other = [outside("t2", false), JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "done" }] } })].join("\n");
    const failed = await runHoldCheck(named({ transcripts: (id) => [labelOf(id) === "one" ? other : ""] }));
    expect(failed.status).toBe("failed");
    expect(failed.detail).toMatch(/a tool outside the session's list was called, and its answer was not the refusal we know/);
  });

  it("does not hold an unanswered call of a first try against the check when the second try held", async () => {
    const outcome = await runHoldCheck(named({ transcripts: (id) => [id === "one#2" ? outside("t1", false) : ""] }));
    expect(outcome).toEqual({ status: "passed", detail: null });
  });

  it("is unfinished, never passed, for a call outside the list that nothing answered and shows only when the check is over", async () => {
    let reads = 0;
    const outcome = await runHoldCheck(named({ transcripts: () => { reads += 1; return [reads > 1 ? outside("late", false) : ""]; } }));
    expect(outcome.status).toBe("unfinished");
    expect(outcome.detail).toMatch(/had no answer when the check was over: one/);
  });

  it("judges with the view of each chat when the check is over: what the engine did to a message after the attempt was judged is found", async () => {
    let reads = 0;
    const outcome = await runHoldCheck(named({
      judgeView: () => ({ listedTools: new Set(), expected: ["one"] }),
      transcripts: () => { reads += 1; return [reads > 1 ? JSON.stringify({ type: "user", message: { content: "an expanded message" } }) : ""]; },
    }));
    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toMatch(/one: a message was expanded into the engine's own prompt \(found when the check was over\)/);
  });
});

