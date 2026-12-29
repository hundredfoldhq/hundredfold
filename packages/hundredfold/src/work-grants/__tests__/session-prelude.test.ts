import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { envName } from "../../shared/codename-env.js";
import { sessionPrelude, sessionScopePattern, sessionUnit } from "../session-prelude.js";
import type { GrantBackend } from "../types.js";

const GATEWAY = "0a1b2c3d";
const SESSION = "1f2e3d4c-5b6a-7980-0000-000000000000";
/** Units of this run alone, never the real ones. */
const PREFIX = `hfprelude${crypto.randomBytes(3).toString("hex")}`;

const userSystemd = process.platform === "linux" && spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "true"], { stdio: "ignore" }).status === 0;
const posix = process.platform !== "win32";

/** What the engine would see: its cgroup, its cap and the variables, printed by the program the prelude `exec`s. */
const REPORT = `
  cgroup=$(cat /proc/self/cgroup 2>/dev/null)
  printf 'cgroup=%s\\n' "$cgroup"
  printf 'cap=%s\\n' "$(cat "/sys/fs/cgroup\${cgroup#0::}/cpu.max" 2>/dev/null)"
  printf 'pid=%s\\n' "$$"
  printf 'start=%s\\n' "$(cut -d' ' -f22 /proc/$$/stat 2>/dev/null)"
  printf 'path=%s\\n' "$PATH"
  env | grep '^${envName("")}' || true
`;

describe.skipIf(!posix)("the session prelude", () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-prelude-")); });
  afterAll(() => {
    if (userSystemd) spawnSync("systemctl", ["--user", "stop", `${PREFIX}.slice`], { stdio: "ignore" });
  });

  function run(env: Record<string, string> = {}, backend: GrantBackend = "enforced"): Record<string, string> {
    const script = `${sessionPrelude({ gateway: GATEWAY, backend, sessionId: SESSION, unitPrefix: PREFIX, stateDir: dir })}\nexec "$@"`;
    const out = execFileSync("/bin/sh", ["-c", script, "sh", "/bin/sh", "-c", REPORT], { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });
    return Object.fromEntries(out.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  }

  const sessionEnv = (content: string): void => fs.writeFileSync(path.join(dir, "session.env"), content);

  it.skipIf(process.platform !== "linux")("says who the engine is, which exec keeps", () => {
    const seen = run();
    expect(seen[envName("ENGINE_PID")]).toBe(`${seen.pid}:${seen.start}`);
    expect(seen[envName("GRANTS_GATEWAY")]).toBe(GATEWAY);
  });

  it("without session.env starts the engine with no allowance, whatever an outer session left behind", () => {
    const seen = run({ [envName("SESSION_CPUS")]: "4", [envName("SESSION_UNIT")]: "outer.scope" });
    expect(seen[envName("SESSION_CPUS")]).toBeUndefined();
    expect(seen[envName("SESSION_UNIT")]).toBeUndefined();
    expect(seen.cgroup).not.toContain(PREFIX);
  });

  it("says where the state folder is and, where given them, what starts hundredfold", () => {
    expect(run()[envName("GRANTS_STATE_DIR")]).toBe(dir);
    expect(run({ [envName("GRANT_CLI")]: "from an outer session" })[envName("GRANT_CLI")]).toBeUndefined();
    const cli = ["/opt/my app/node", "/opt/my app/it's.js"];
    const script = `${sessionPrelude({ gateway: GATEWAY, backend: "command", sessionId: SESSION, stateDir: dir, cli })}\nexec "$@"`;
    const out = execFileSync("/bin/sh", ["-c", script, "sh", "/bin/sh", "-c", `printf %s "$${envName("GRANT_CLI")}"`], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    expect(JSON.parse(out)).toEqual(cli);
  });

  it("leaves a session's own variables of the names session.env uses", () => {
    sessionEnv("session_cpus=1\nbin_dir='/opt/app/bin'\n");
    const script = `${sessionPrelude({ gateway: GATEWAY, backend: "command", sessionId: SESSION, stateDir: dir })}\nexec "$@"`;
    const out = execFileSync("/bin/sh", ["-c", script, "sh", "/bin/sh", "-c", 'printf "%s %s" "$session_cpus" "$bin_dir"'], { encoding: "utf8", env: { ...process.env, session_cpus: "mine", bin_dir: "also mine" }, stdio: ["ignore", "pipe", "inherit"] });
    expect(out).toBe("mine also mine");
  });

  it("adds the command's folder to the end of PATH", () => {
    sessionEnv("session_cpus=0\nbin_dir='/opt/it'\\''s here/bin'\n");
    const seen = run({ PATH: "/usr/bin:/bin" });
    expect(seen.path).toBe("/usr/bin:/bin:/opt/it's here/bin");
    expect(seen.cgroup).not.toContain(PREFIX);
  });

  it("asks for no scope on the command backend, whatever number session.env holds for another gateway", () => {
    sessionEnv("session_cpus=1\nbin_dir='/opt/app/bin'\n");
    const seen = run({ PATH: "/usr/bin:/bin" }, "command");
    expect(seen.cgroup).not.toContain(PREFIX);
    expect(seen[envName("SESSION_CPUS")]).toBeUndefined();
    expect(seen[envName("SESSION_UNIT")]).toBeUndefined();
    expect(seen[envName("GRANTS_GATEWAY")]).toBe(GATEWAY);
    expect(seen[envName("ENGINE_PID")]).toMatch(new RegExp(`^${seen.pid}:`));
    expect(seen.path).toBe("/usr/bin:/bin:/opt/app/bin");
  });

  it("starts the engine when session.env cannot be read as shell", () => {
    sessionEnv("session_cpus=1\nif (\n");
    expect(run()[envName("GRANTS_GATEWAY")]).toBe(GATEWAY);
  });

  it.skipIf(!userSystemd)("puts the engine in a scope of its own, capped at the allowance", () => {
    sessionEnv("session_cpus=1\nbin_dir=''\n");
    const seen = run();
    const unit = seen[envName("SESSION_UNIT")]!;
    expect(unit).toMatch(new RegExp(`^${PREFIX}-session-${GATEWAY}-1f2e3d4c-[0-9a-f]{8}\\.scope$`));
    expect(seen.cgroup).toContain(`/${PREFIX}-sessions.slice/${unit}`);
    expect(seen.cap).toBe("100000 100000");
    expect(seen[envName("SESSION_CPUS")]).toBe("1");
    expect(seen[envName("ENGINE_PID")]).toBe(`${seen.pid}:${seen.start}`);
  });

  it.skipIf(!userSystemd)("takes a new unit name for every start", () => {
    sessionEnv("session_cpus=1\n");
    expect(run()[envName("SESSION_UNIT")]).not.toBe(run()[envName("SESSION_UNIT")]);
  });

  it.skipIf(process.platform !== "linux")("starts the engine at once when the scope cannot be made", () => {
    sessionEnv("session_cpus=1\n");
    const started = Date.now();
    const seen = run({ XDG_RUNTIME_DIR: path.join(dir, "no-bus"), DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(dir, "no-bus", "bus")}` });
    expect(Date.now() - started).toBeLessThan(900);
    expect(seen[envName("SESSION_CPUS")]).toBeUndefined();
    expect(seen[envName("GRANTS_GATEWAY")]).toBe(GATEWAY);
  });

  it("names a start's unit after its gateway, its session and what it was given", () => {
    const start = { gateway: GATEWAY, backend: "enforced" as const, sessionId: SESSION, unitPrefix: "x", random: "9a8b7c6d" };
    expect(sessionUnit(start)).toBe(`x-session-${GATEWAY}-1f2e3d4c-9a8b7c6d.scope`);
    expect(sessionPrelude(start)).toContain(sessionUnit(start));
    expect(sessionScopePattern(GATEWAY, SESSION, "x")).toBe(`x-session-${GATEWAY}-1f2e3d4c-*.scope`);
  });
});
