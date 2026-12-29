import { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isRunnable, runDirect, sessionShell, workWords } from "../work.js";
import { commandPolicy, earlyInterrupt, mark, marks, TestHost, until } from "./grant-helpers.js";

const posix = process.platform !== "win32";

describe.skipIf(!posix)("the shell of a shell line", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "grants-work-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const install = (name: string, mode = 0o755) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "", { mode });
    return file;
  };

  it("is bash where there is one, and sh otherwise, when SHELL is not set", () => {
    expect(sessionShell({ PATH: dir })).toBe("sh");
    install("bash");
    expect(sessionShell({ PATH: dir })).toBe("bash");
  });

  it("is the session's own when that is bash or zsh and can be run", () => {
    const own = fs.mkdtempSync(path.join(dir, "own-"));
    for (const name of ["bash", "zsh"]) {
      const shell = install(path.join(path.basename(own), name));
      expect(sessionShell({ PATH: dir, SHELL: shell })).toBe(shell);
    }
  });

  it("is not another kind of shell, one that is not there, or one that cannot be run", () => {
    install("bash");
    for (const SHELL of [install("fish"), path.join(dir, "gone", "zsh"), install("zsh", 0o644), dir, ""]) {
      expect(sessionShell({ PATH: dir, SHELL })).toBe("bash");
    }
  });

  it("gets the line as typed, and words need no shell", () => {
    expect(workWords({ words: [], shell: "a && b" }, "bash")).toEqual(["bash", "-c", "a && b"]);
    expect(workWords({ words: ["make", "a"], shell: null }, "bash")).toEqual(["make", "a"]);
  });

  it("is the session's own here, and never on the machine of an external command", async () => {
    const own = install("zsh");
    fs.writeFileSync(own, "#!/bin/sh\necho own\n");
    const host = new TestHost();
    const shown = async () => (await host.run({ shell: "echo plain" }, [], { env: { SHELL: own } }).done).stdout;
    try {
      expect(await shown()).toBe("own\n");
      host.setPolicy(commandPolicy());
      expect(await shown()).toBe("plain\n");
    } finally {
      host.dispose();
    }
  }, 30_000);

  it.skipIf(!isRunnable("zsh", process.env))("reads a line as zsh does for a zsh session", async () => {
    const host = new TestHost();
    const shell = "v='a b'; set -- $v; echo $#";
    const zsh = (process.env.PATH ?? "").split(path.delimiter).map((folder) => path.join(folder, "zsh")).find((file) => fs.existsSync(file));
    try {
      expect((await host.run({ shell }, [], { env: { SHELL: zsh } }).done).stdout).toBe("1\n");
      expect((await host.run({ shell }, []).done).stdout).toBe("2\n");
    } finally {
      host.dispose();
    }
  }, 30_000);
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

  it("ends at a Ctrl-C from just before its start, however late that is handled", async () => {
    const host = new TestHost();
    try {
      const file = path.join(host.root, "marks");
      for (const shell of [`echo began; sleep 4; ${mark(file)}`, `echo began; sh -c "sleep 4; ${mark(file)}"; ${mark(file)}`]) {
        const caller = await host.terminal(["run", JSON.stringify({ shell })], earlyInterrupt("bash", 300));
        expect(await caller.done, caller.output()).toBe(130);
        expect(caller.output()).toContain("began");
      }
      await new Promise((resolve) => setTimeout(resolve, 4_500));
      expect(marks(file)).toBe(0);
    } finally {
      host.dispose();
    }
  }, 30_000);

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
