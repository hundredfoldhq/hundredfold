import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { turnSpend } from "../claude-turn-cost.js";
import { readRemoteTurnTranscripts, readTurnTranscripts, REMOTE_TRANSCRIPTS_TIMEOUT_MS, type TurnTranscripts } from "../claude-turn-transcripts.js";
import type { SshRunResult } from "../remote-stage.js";

/**
 * A remote session's transcripts are read on its host by a script the gateway pipes to Node there. These run the real
 * script through a local shell in place of ssh, and hold it to one rule: the same cost as a local read, or "unreadable".
 */

type Run = (destination: string, args: string[], opts?: { stdin?: string | Buffer; timeoutMs?: number }) => Promise<SshRunResult>;

/** What ssh does with the command, on this machine. */
const shell: Run = (_destination, args, opts = {}) => new Promise((resolve) => {
  const child = spawn("sh", ["-c", args.join(" ")], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf-8").on("data", (d: string) => { stdout += d; });
  child.stderr.setEncoding("utf-8").on("data", (d: string) => { stderr += d; });
  child.on("close", (code) => resolve({ code, stdout, stderr }));
  child.stdin.end(opts.stdin);
});

const NOW = Date.now();
const FROM = NOW - 60_000;
const WINDOW = { from: FROM, subagentsFrom: FROM, until: NOW + 60_000 };

function entry(id: string, at: number, text = "x"): string {
  return JSON.stringify({
    type: "assistant", timestamp: new Date(at).toISOString(), uuid: `u-${id}`,
    message: { id, model: "claude-opus-5-5", content: [{ type: "text", text }], usage: { input_tokens: 10, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 500, cache_creation: { ephemeral_1h_input_tokens: 200 }, output_tokens: 321 } },
  });
}

describe.skipIf(process.platform === "win32")("readRemoteTurnTranscripts", () => {
  let dir: string;
  let transcript: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-turn-transcripts-"));
    transcript = path.join(dir, "it's a session.jsonl");
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const readRemote = (run: Run = shell, answered: (read: TurnTranscripts) => boolean = () => true) =>
    readRemoteTurnTranscripts({ destination: "builder@build-box", nodeBin: async () => process.execPath, transcriptPath: transcript, since: FROM, answered }, run as never);

  function writeSubagent(name: string, ...entries: string[]): string {
    const file = path.join(transcript.replace(/\.jsonl$/, ""), "subagents", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entries.join("\n") + "\n");
    return file;
  }

  const priced = (read: unknown) => {
    expect(read).toMatchObject({ main: expect.any(String) });
    return turnSpend(read as TurnTranscripts, "opus", WINDOW).all;
  };

  it("prices the same as a local read: long, with sub-agents at any depth, odd line breaks and a line cut mid-write", async () => {
    const toolOutput = JSON.stringify({ type: "user", timestamp: new Date(NOW).toISOString(), message: { content: "\"usage\" ".repeat(150_000) } });
    const lines = [entry("old", FROM - 3_600_000), entry("m1", FROM + 1), entry("m1", FROM + 2), entry("m2", FROM + 3, "a b  — é 🙂")];
    for (let i = 0; i < 8; i++) lines.push(toolOutput, entry(`long-${i}`, FROM + 10 + i));
    fs.writeFileSync(transcript, `${lines.join("\n")}\n${entry("cut", NOW).slice(0, 90)}`);
    writeSubagent("agent-a.jsonl", entry("a1", FROM + 5), entry("a1", FROM + 6));
    writeSubagent("workflows/wf_1/agent-b.jsonl", entry("b1", FROM + 7));
    writeSubagent("agent-a.meta.json", "{}");
    fs.utimesSync(writeSubagent("agent-finished.jsonl", entry("z1", FROM - 7_200_000)), new Date(0), new Date(0));
    expect(fs.statSync(transcript).size).toBeGreaterThan(8 * 1024 * 1024);

    const remote = priced(await readRemote());
    expect(remote).toEqual(priced(readTurnTranscripts(transcript, FROM)));
    expect(remote.turns).toBe(12);
  });

  it("says missing, not unreadable, for a session that never wrote a transcript", async () => {
    expect(await readRemote()).toBe("missing");
    expect(readTurnTranscripts(transcript, FROM)).toBe("missing");
  });

  it.skipIf(process.getuid?.() === 0)("is unreadable when one sub-agent's transcript cannot be opened", async () => {
    fs.writeFileSync(transcript, entry("m1", FROM + 1) + "\n");
    fs.chmodSync(writeSubagent("agent-a.jsonl", entry("a1", FROM + 5)), 0o000);
    expect(await readRemote()).toBe("unreadable");
    expect(readTurnTranscripts(transcript, FROM)).toBe("unreadable");
  });

  it("is unreadable at whatever byte the output is cut, even when the exit code is zero", async () => {
    fs.writeFileSync(transcript, [entry("m1", FROM + 1), entry("m2", FROM + 2)].join("\n") + "\n");
    writeSubagent("agent-a.jsonl", entry("a1", FROM + 5));
    const whole = await shell("", [`'${process.execPath}' --input-type=module - '${transcript.replace("'", "'\\''")}' 0`], { stdin: fs.readFileSync(path.join(process.cwd(), "assets", "remote-turn-transcripts.mjs")) });
    expect(whole.stdout).toContain("\nend ");
    for (let length = 0; length < whole.stdout.length; length += 7) {
      expect(await readRemote(async () => ({ ...whole, stdout: whole.stdout.slice(0, length) }))).toBe("unreadable");
    }
    expect(priced(await readRemote(async () => whole)).turns).toBe(3);
  });

  it("is unreadable when the host is down, the read times out or ssh cannot start", async () => {
    expect(await readRemote(async () => ({ code: 255, stdout: "", stderr: "connect: No route to host" }))).toBe("unreadable");
    expect(await readRemote(async () => ({ code: null, stdout: "main {}\n", stderr: "" }))).toBe("unreadable");
    expect(await readRemote(async () => { throw new Error("spawn ssh ENOENT"); })).toBe("unreadable");
  });

  it("reads again until the answer is there", async () => {
    fs.writeFileSync(transcript, entry("m1", FROM + 1) + "\n");
    setTimeout(() => fs.appendFileSync(transcript, entry("m2", FROM + 2, "the answer") + "\n"), 300);
    expect(priced(await readRemote(shell, (read) => read.main.includes("the answer"))).turns).toBe(2);
  });

  describe("on a fake clock", () => {
    beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
    afterEach(() => { vi.useRealTimers(); });
    const output = (now: number) => ({ code: 0, stdout: `main ${entry("m1", FROM + 1)}\nend ${JSON.stringify({ now, found: true })}\n`, stderr: "" });

    it("gives up on an answer that never lands, rather than report the turn without it", async () => {
      const read = readRemote(async () => output(Date.now()), () => false);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(await read).toBe("unreadable");
    });

    it("never takes longer than its limit, however slowly the host answers", async () => {
      const startedAt = Date.now();
      // Each read hangs for a little less than the retry window, then for as long as it is allowed.
      let reads = 0;
      const run: Run = async (_d, _a, opts) => {
        const hang = reads++ === 0 ? 1_900 : opts!.timeoutMs!;
        await new Promise((resolve) => setTimeout(resolve, hang));
        return reads === 1 ? output(Date.now()) : { code: null, stdout: "", stderr: "" };
      };
      let took: number | undefined;
      const read = readRemote(run, () => false).then((r) => { took = Date.now() - startedAt; return r; });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await read).toBe("unreadable");
      expect(reads).toBe(2);
      expect(took).toBeLessThanOrEqual(REMOTE_TRANSCRIPTS_TIMEOUT_MS);
    });

    it("measures a clock that is wrong, and refuses one too wrong to place the turn by", async () => {
      const at = (offset: number) => readRemote(async () => output(Date.now() + offset));
      expect(await at(0)).toMatchObject({ clockOffsetMs: 0 });
      expect(await at(-90_000)).toMatchObject({ clockOffsetMs: -90_000 });
      expect(await at(90_000)).toMatchObject({ clockOffsetMs: 90_000 });
      expect(await at(-11 * 60_000)).toBe("unreadable");
    });
  });

  it("reaches out for nothing but an absolute transcript path", async () => {
    const run = vi.fn(shell);
    for (const bad of ["projects/a.jsonl", "/etc/passwd"]) {
      transcript = bad;
      expect(await readRemote(run)).toBe("unreadable");
    }
    expect(run).not.toHaveBeenCalled();
  });
});
