import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSshSpawnArgs, clearRemoteFactsCache, gatherFacts } from "../../engines/remote-stage.js";
import { envName } from "../../shared/codename-env.js";
import { getPackageVersion } from "../../shared/version.js";
import { setSessionGrantsReader } from "../session-launch.js";

const HOST = "agent@build-box";
/** What `fish` reads otherwise than `sh` inside single quotes, and what every shell would act on. */
const ARGS = ["it's", "a\\b", "c\\\\d", "e\\'f", "g\\\\\\'''h", "end\\", "''\\''", '{"a":"\\n\\"\\\\"}', '"$HOME" `id` $(id)', "two\nlines", "", "*"];
const FISH = ["/usr/bin/fish", "/usr/local/bin/fish", "/opt/homebrew/bin/fish"].find((file) => fs.existsSync(file));

/** The line a remote login shell is handed on a host with a backend, run here by one shell or another. */
describe.skipIf(process.platform === "win32")("a remote engine start on a host with a backend", () => {
  let dir = "";

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-remote-launch-"));
    // `command`: the line is run on this machine, which is asked for no unit.
    setSessionGrantsReader(() => ({ gateway: "0a1b2c3d", backend: "command", wrap: null }));
  });
  afterEach(() => {
    setSessionGrantsReader(null);
    clearRemoteFactsCache();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Has the gateway probe a host that answers with these facts, through an `ssh` of ours. */
  async function probed(facts: Record<string, string>): Promise<void> {
    const said = { home: "/home/agent", node: "/usr/bin/node", hundredfoldversion: getPackageVersion(), entrydir: "/opt/app/src/mcp", ...facts };
    const answer = Object.entries(said).map(([key, value]) => `${key}=${value}\n`).join("");
    fs.writeFileSync(path.join(dir, "answer"), answer);
    fs.writeFileSync(path.join(dir, "ssh"), `#!/bin/sh\ncat >/dev/null\ncat '${dir}/answer'\n`, { mode: 0o755 });
    vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env.PATH}`);
    await gatherFacts(HOST);
  }

  const line = (bin: string, args: string[]): string =>
    buildSshSpawnArgs({ destination: HOST, tunnelPort: 40000, gatewayPort: 7000, remoteCwd: "/tmp", remoteEnv: { [envName("SESSION_ID")]: "s1" }, bin, args }).at(-1)!;
  /** What the engine is given, one argument a line, when `login` reads the line. */
  const given = (login: string): string =>
    execFileSync(login, ["-c", line("/usr/bin/printf", ["%s\\0", ...ARGS])], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: dir }, stdio: ["ignore", "pipe", "inherit"] });

  it("is quoted words to the login shell, with nothing in them that fish takes as an escape", () => {
    const [, words] = /^cd '\/tmp' && exec sh -c ([\s\S]+)$/.exec(line("/usr/bin/engine", ARGS))!;
    // Inside single quotes no backslash stands before another, a quote or the end. Outside them each escapes one of those.
    const word = String.raw`(?:'(?:[^'\\]|\\(?![\\']))*'|\\['\\])+`;
    expect(words).toMatch(new RegExp(`^${word} sh(?: ${word})+$`));
  });

  it("is longer than with work grants off by the prelude alone, whatever is in the message", () => {
    const longer = (message: string): number => {
      const length = (): number => line("/usr/bin/engine", ["--", message]).length;
      setSessionGrantsReader(null);
      const off = length();
      setSessionGrantsReader(() => ({ gateway: "0a1b2c3d", backend: "enforced", wrap: null }));
      return length() - off;
    };
    const prelude = longer("");
    expect(prelude).toBeLessThan(4_096);
    for (const message of ["x".repeat(120_000), "it's ".repeat(8_000), "'".repeat(30_000), '{"line":"one\\ntwo \\"three\\""}'.repeat(1_000)]) {
      expect(longer(message), message.slice(0, 20)).toBeLessThanOrEqual(prelude);
    }
  });

  it.each(["/bin/sh", "/bin/bash", "/bin/zsh", FISH].filter((shell) => shell !== undefined && fs.existsSync(shell)))(
    "gives the engine exactly its arguments under %s",
    (login) => {
      expect(given(login!)).toBe(ARGS.map((arg) => `${arg}\0`).join(""));
    },
  );

  it.skipIf(!fs.existsSync("/bin/bash"))("keeps a function the login shell exported, on a host that has bash", async () => {
    await probed({ bash: "/bin/bash" });
    const command = line("/bin/bash", ["-c", "greet"]);
    const login = spawnSync("/bin/bash", ["-c", `greet() { echo hello; }; export -f greet; ${command}`], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: dir }, stdio: ["ignore", "pipe", "pipe"] });
    expect(login.stdout).toBe("hello\n");
  });

  it.skipIf(!fs.existsSync("/bin/bash"))("does not run the user's .bashrc, which bash reads for a command sent over ssh", async () => {
    await probed({ bash: "/bin/bash" });
    fs.writeFileSync(path.join(dir, ".bashrc"), "echo printed\nexport LEAKED=1\n");
    const out = execFileSync("/bin/sh", ["-c", line("/usr/bin/env", [])], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: dir, SSH_CLIENT: "::1 1 22" }, stdio: ["ignore", "pipe", "inherit"] });
    expect(out).toContain(`HOME=${dir}`);
    expect(out).not.toMatch(/printed|LEAKED/);
  });

  it("is read by sh on a host that has no bash", async () => {
    await probed({ bash: "" });
    expect(line("/usr/bin/engine", [])).toContain("exec sh -c ");
  });
});
