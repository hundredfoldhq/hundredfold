import { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDirect, workWords } from "../work.js";
import { commandPolicy, TestHost, until } from "./grant-helpers.js";

const posix = process.platform !== "win32";

describe.skipIf(!posix)("the shell of a shell line", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "grants-work-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("is bash where there is one, and sh otherwise", () => {
    const work = { words: [], shell: "a && b" };
    expect(workWords(work, { PATH: dir })).toEqual(["sh", "-c", "a && b"]);
    fs.writeFileSync(path.join(dir, "bash"), "", { mode: 0o755 });
    expect(workWords(work, { PATH: dir })).toEqual(["bash", "-c", "a && b"]);
    expect(workWords({ words: ["make", "a"], shell: null }, { PATH: dir })).toEqual(["make", "a"]);
  });
});

describe.skipIf(!posix)("the work", () => {
  it("is not taken as ended, or as never started, when a signal cannot be sent to it", async () => {
    const said: string[] = [];
    const kill = vi.spyOn(ChildProcess.prototype, "kill").mockImplementation(function (this: ChildProcess) {
      this.emit("error", Object.assign(new Error("kill EPERM"), { code: "EPERM" }));
      return false;
    });
    try {
      const done = runDirect({ words: ["sh", "-c", "sleep 0.5; exit 3"], shell: null }, process.env, process.cwd(), (message) => said.push(message));
      await new Promise((resolve) => setTimeout(resolve, 100));
      process.emit("SIGHUP");
      expect(kill).toHaveBeenCalled();
      expect(await done).toBe(3);
      expect(said).toEqual([]);
    } finally {
      kill.mockRestore();
    }
  });

  it("gets one Ctrl-C once, also when standard input is not the terminal", async () => {
    const { spawn } = await import("node-pty");
    const host = new TestHost();
    try {
      for (const input of ["", " </dev/null"]) {
        const file = path.join(host.root, `log${input.length}`);
        const work = `trap 'echo int >> "${file}"' INT; echo up >> "${file}"; for i in 1 2 3 4 5 6 7 8 9 10; do sleep 0.1; done`;
        const words = host.words(["run", "{}", "sh", "-c", work]).map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
        const terminal = spawn("sh", ["-c", `${words}${input}; :`], { cwd: host.root, env: host.env() as Record<string, string> });
        const ended = new Promise((resolve) => terminal.onExit(resolve));
        await until(() => fs.existsSync(file));
        terminal.write("\x03");
        await ended;
        expect(fs.readFileSync(file, "utf-8")).toBe("up\nint\n");
      }
    } finally {
      host.dispose();
    }
  }, 30_000);
});

describe.skipIf(!posix)("a command host whose policies change under a waiting request", { timeout: 30_000 }, () => {
  it("ends the row of one that then runs without a grant", async () => {
    const host = new TestHost();
    try {
      host.setPolicy(commandPolicy({ atOnce: 1 }));
      host.run({ shell: "exec sleep 30" }, []);
      await until(async () => (await host.rows().catch(() => [])).some((row) => row.state === "running"));
      const second = host.run({ auto: true, shell: "exit 4" }, []);
      await until(async () => (await host.rows()).some((row) => row.state === "queued"));
      host.setPolicy({ ...commandPolicy(), backend: "enforced" }, "0b0b0b0b");
      expect((await second.done).status).toBe(4);
      const row = (await host.rows())[1];
      expect(row).toMatchObject({ state: "cancelled", startedAt: null, reason: expect.stringContaining("different backends") });
      expect(row.endedAt).not.toBeNull();
    } finally {
      host.dispose();
    }
  });
});
