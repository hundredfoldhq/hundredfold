import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSshSpawnArgs } from "../../engines/remote-stage.js";
import { envName } from "../../shared/codename-env.js";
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
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const line = (bin: string, args: string[]): string =>
    buildSshSpawnArgs({ destination: HOST, tunnelPort: 40000, gatewayPort: 7000, remoteCwd: "/tmp", remoteEnv: { [envName("SESSION_ID")]: "s1" }, bin, args }).at(-1)!;
  /** What the engine is given, one argument a line, when `login` reads the line. */
  const given = (login: string): string =>
    execFileSync(login, ["-c", line("/usr/bin/printf", ["%s\\0", ...ARGS])], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: dir }, stdio: ["ignore", "pipe", "inherit"] });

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
});
