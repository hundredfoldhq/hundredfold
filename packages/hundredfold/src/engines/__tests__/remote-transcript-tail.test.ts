import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The follow's real script, over an `ssh` that is a shell on this machine. */
vi.mock("../remote-stage.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../remote-stage.js")>()),
  gatherFacts: async () => ({ nodeBin: process.execPath }),
}));

import { followRemoteTranscript, type TranscriptFollow } from "../remote-transcript-tail.js";

const queued = (prompt: string) => JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt } }) + "\n";
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe.skipIf(process.platform === "win32")("following a transcript on another host", () => {
  let dir: string;
  let transcript: string;
  let seen: string;
  let follow: TranscriptFollow | undefined;
  const originalPath = process.env.PATH;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-follow-"));
    transcript = path.join(dir, "it's here.jsonl");
    seen = "";
    const ssh = path.join(dir, "ssh");
    // The remote command is the last argument. The pid is the process the command becomes.
    fs.writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\necho $$ > "${dir}/pid"\n[ -e "${dir}/down" ] && exit 255\nexec sh -c "exec $last"\n`, { mode: 0o755 });
    process.env.PATH = `${dir}:${originalPath}`;
  });
  afterEach(() => {
    follow?.close();
    process.env.PATH = originalPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const begin = async () => {
    follow = followRemoteTranscript("builder@build-box", transcript, (text) => { seen += text; });
    await follow.ready;
  };

  it("reports only the taken-in entries written since it began, whole lines only", async () => {
    fs.writeFileSync(transcript, queued("before"));
    await begin();
    const entry = queued("after é");
    fs.appendFileSync(transcript, `{"type":"assistant"}\n${entry.slice(0, 30)}`);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(seen).not.toContain("queued_command");
    fs.appendFileSync(transcript, entry.slice(30));
    await vi.waitFor(() => expect(seen).toContain(entry), 5_000);
    expect(seen).not.toContain("before");
    expect(seen).not.toContain("assistant");
  });

  it("leaves nothing running on the host once closed", async () => {
    fs.writeFileSync(transcript, "");
    await begin();
    const pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf-8"));
    expect(alive(pid)).toBe(true);
    follow!.close();
    await vi.waitFor(() => expect(alive(pid)).toBe(false), 5_000);
  });

  it("does not hold the caller when the host cannot be reached", async () => {
    fs.writeFileSync(path.join(dir, "down"), "");
    const startedAt = Date.now();
    await begin();
    expect(Date.now() - startedAt).toBeLessThan(2_500);
    expect(seen).toBe("");
  });
});
