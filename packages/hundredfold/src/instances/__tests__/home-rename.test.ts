import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A build whose one codename constant says "acme": every name derived from it follows.
vi.mock("../../shared/codename-constant.js", () => ({ CODENAME: "acme" }));

import { claudeProjectSlug } from "../../shared/claude-project-slug.js";
import { findTranscriptForSession } from "../../engines/claude-transcript-path.js";
import { loadInstances, saveInstances } from "../directory.js";
import { HOME_MOVE_RECEIPT, readHomeMoveReceipt, renameHomeIfNeeded, type HomeRenameDeps } from "../home-rename.js";
import { inspectHome } from "../home-state.js";
import { HOME_MOVE_PENDING, writePendingMove } from "../home-pending.js";
import { settleInstanceEnv } from "../canonical-env.js";
import { OLD } from "../../shared/legacy/names.js";
import { startStandInGateway, startStandInOlderDaemon, startStranger, stopStandIns } from "../../gateway/__tests__/helpers/stand-in-gateway.js";

/** A real-shaped host: an older build's home with a sessions database, an attachment, a department stage
 *  directory beside it, Claude conversations filed under both working directories, a registry entry and
 *  a snapshot directory. Nothing outside the scratch root is touched. */
let root: string;
let claudeDir: string;
let registryPath: string;
let deps: HomeRenameDeps;
const backups: Array<{ name: string; home: string }> = [];

const legacyHome = (name = `${OLD.codename}-john`) => path.join(root, `.${name}`);
const currentHome = (name = "acme-john") => path.join(root, `.${name}`);
const projectDir = (cwd: string) => path.join(claudeDir, "projects", claudeProjectSlug(cwd));

function seedHome(home: string): void {
  fs.mkdirSync(path.join(home, "sessions"), { recursive: true });
  const db = new Database(path.join(home, "sessions", "registry.db"));
  db.exec("create table sessions (id text primary key, title text); insert into sessions values ('s1', 'a real session')");
  db.close();
  fs.mkdirSync(path.join(home, "attachments"), { recursive: true });
  fs.writeFileSync(path.join(home, "attachments", "note.txt"), "attached");
  fs.writeFileSync(path.join(home, "config.yaml"), `${OLD.codename}:\n  version: "0.33.3"\ngateway:\n  port: 8099\n`);
  fs.mkdirSync(path.join(home, "org"), { recursive: true });
  fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ port: 8099, secret: "s", pid: 999999, home: fs.realpathSync(home) }));
}

function seedStage(instance: string): { stageDir: string } {
  const stageDir = path.join(root, `.${OLD.codename}-departments`, ".instances", instance, "ops");
  fs.mkdirSync(stageDir, { recursive: true });
  fs.writeFileSync(path.join(stageDir, "CLAUDE.md"), "stage");
  return { stageDir };
}

function seedConversation(cwd: string, id: string): string {
  const file = path.join(projectDir(fs.realpathSync(cwd)), `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"type":"user"}\n');
  return file;
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "home-rename-")));
  claudeDir = path.join(root, "claude");
  registryPath = path.join(root, "registry", "instances.json");
  backups.length = 0;
  deps = {
    homeDir: root,
    claudeConfigDirs: () => [claudeDir],
    registry: { registryPath, legacyRegistryPath: path.join(root, "none.json"), previousRegistryPath: null },
    gatewayRunning: () => false,
    backup: async (name, home) => { backups.push({ name, home }); return path.join(root, "Backups", `${name}-snapshot`); },
    lockTimeoutMs: 2_000,
  };
  saveInstances([{ id: "i1", name: `${OLD.codename}-john`, port: 8099, home: legacyHome(), createdAt: "2026-01-01T00:00:00.000Z" }], { registryPath });
});
afterEach(async () => {
  await stopStandIns();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("moving an older build's home", () => {
  it("moves a real-shaped home, leaves a link, and carries every conversation, the stage root, the registry and the snapshots with it", async () => {
    seedHome(legacyHome());
    const { stageDir } = seedStage(`.${OLD.codename}-john`);
    const homeConversation = seedConversation(legacyHome(), "home-session");
    const stageConversation = seedConversation(stageDir, "stage-session");
    fs.mkdirSync(path.join(root, "Backups", `${OLD.codename}-homes`, `${OLD.codename}-john`, "2026-10-01"), { recursive: true });

    const outcome = await renameHomeIfNeeded(legacyHome(), deps);

    expect(outcome).toMatchObject({ kind: "moved", home: currentHome() });
    expect(backups).toEqual([{ name: `${OLD.codename}-john`, home: legacyHome() }]);
    // The home is the same directory under its new name; the old path is a link to it.
    expect(fs.lstatSync(legacyHome()).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(legacyHome())).toBe(currentHome());
    const db = new Database(path.join(currentHome(), "sessions", "registry.db"), { readonly: true });
    expect(db.prepare("select title from sessions where id = 's1'").get()).toEqual({ title: "a real session" });
    db.close();
    expect(fs.readFileSync(path.join(currentHome(), "attachments", "note.txt"), "utf-8")).toBe("attached");
    expect(JSON.parse(fs.readFileSync(path.join(currentHome(), "gateway.json"), "utf-8")).home).toBe(currentHome());
    // Conversations are filed by the physical working directory: both project keys moved.
    const newStage = path.join(root, ".acme-departments", ".instances", ".acme-john", "ops");
    expect(fs.existsSync(homeConversation)).toBe(false);
    expect(fs.existsSync(path.join(projectDir(currentHome()), "home-session.jsonl"))).toBe(true);
    expect(fs.existsSync(stageConversation)).toBe(false);
    expect(fs.existsSync(path.join(projectDir(newStage), "stage-session.jsonl"))).toBe(true);
    expect(fs.readFileSync(path.join(newStage, "CLAUDE.md"), "utf-8")).toBe("stage");
    expect(fs.existsSync(path.join(root, `.${OLD.codename}-departments`))).toBe(false);
    // The registry says the new name and path, once.
    expect(loadInstances(deps.registry)).toEqual([expect.objectContaining({ id: "i1", name: "acme-john", home: currentHome(), port: 8099 })]);
    // Snapshots follow under the new root and name.
    expect(fs.existsSync(path.join(root, "Backups", "acme-homes", "acme-john", "2026-10-01"))).toBe(true);
    expect(fs.existsSync(path.join(root, "Backups", `${OLD.codename}-homes`))).toBe(false);
    // And it says so afterwards.
    expect(readHomeMoveReceipt(currentHome())).toMatchObject({ from: legacyHome(), to: currentHome(), transcripts: 2, backup: path.join(root, "Backups", "acme-homes", "acme-john", `${OLD.codename}-john-snapshot`) });
    expect(fs.existsSync(path.join(currentHome(), HOME_MOVE_RECEIPT))).toBe(true);
  });

  it("lets a session be resumed from where the new home says its conversation is", async () => {
    seedHome(legacyHome());
    seedConversation(legacyHome(), "resume-me");
    await renameHomeIfNeeded(legacyHome(), deps);
    expect(findTranscriptForSession("resume-me", currentHome(), path.join(claudeDir, "projects"))).toBe(path.join(projectDir(currentHome()), "resume-me.jsonl"));
  });

  it("is idempotent, and names one identity whichever spelling it is asked for", async () => {
    seedHome(legacyHome());
    seedConversation(legacyHome(), "once");
    await renameHomeIfNeeded(legacyHome(), deps);
    const again = [await renameHomeIfNeeded(legacyHome(), deps), await renameHomeIfNeeded(currentHome(), deps)];
    for (const outcome of again) expect(outcome).toEqual({ kind: "nothing", home: currentHome() });
    expect(backups).toHaveLength(1);
    expect(fs.readdirSync(path.join(claudeDir, "projects"))).toHaveLength(1);
    expect(loadInstances(deps.registry)).toHaveLength(1);
    expect(inspectHome(legacyHome()).state).toBe("moved");
  });

  it("finishes a move whose process died right after the rename", async () => {
    seedHome(legacyHome());
    const { stageDir } = seedStage(`.${OLD.codename}-john`);
    const homeConversation = seedConversation(legacyHome(), "home-session");
    const stageConversation = seedConversation(stageDir, "stage-session");
    // What a kill between the rename and the follow-up steps leaves: the note, the moved home, no link, nothing else.
    writePendingMove(legacyHome(), { legacy: legacyHome(), current: currentHome(), instance: `${OLD.codename}-john`, physicalLegacy: legacyHome(), configDirs: [claudeDir], at: "2026-10-01T00:00:00.000Z" });
    fs.renameSync(legacyHome(), currentHome());
    expect(fs.existsSync(legacyHome())).toBe(false);

    expect(await renameHomeIfNeeded(legacyHome(), deps)).toMatchObject({ kind: "moved", home: currentHome() });

    expect(fs.lstatSync(legacyHome()).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(currentHome(), HOME_MOVE_PENDING))).toBe(false);
    expect(fs.existsSync(homeConversation)).toBe(false);
    expect(fs.existsSync(path.join(projectDir(currentHome()), "home-session.jsonl"))).toBe(true);
    expect(fs.existsSync(stageConversation)).toBe(false);
    expect(loadInstances(deps.registry)).toEqual([expect.objectContaining({ name: "acme-john", home: currentHome() })]);
    expect(readHomeMoveReceipt(currentHome())).toMatchObject({ from: legacyHome(), to: currentHome() });
    expect(await renameHomeIfNeeded(legacyHome(), deps)).toEqual({ kind: "nothing", home: currentHome() });
  });

  it("leaves no note behind after a complete move", async () => {
    seedHome(legacyHome());
    await renameHomeIfNeeded(legacyHome(), deps);
    expect(fs.existsSync(path.join(currentHome(), HOME_MOVE_PENDING))).toBe(false);
  });

  it("merges a home moved from two processes at once into one move", async () => {
    seedHome(legacyHome());
    const outcomes = await Promise.all([renameHomeIfNeeded(legacyHome(), deps), renameHomeIfNeeded(legacyHome(), deps)]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(["moved", "nothing"]);
    expect(backups).toHaveLength(1);
    expect(outcomes.every((outcome) => outcome.home === currentHome())).toBe(true);
  });

  it("moves the default home, whose name is the codename alone", async () => {
    seedHome(legacyHome(OLD.codename));
    saveInstances([{ id: "d", name: OLD.codename, port: 7000, home: legacyHome(OLD.codename), createdAt: "2026-01-01T00:00:00.000Z" }], { registryPath });
    expect(await renameHomeIfNeeded(legacyHome(OLD.codename), deps)).toMatchObject({ kind: "moved", home: currentHome("acme") });
    expect(loadInstances(deps.registry)).toEqual([expect.objectContaining({ name: "acme", home: currentHome("acme") })]);
  });
});

describe("leaving a home where it is", () => {
  it("does not move a home a gateway is running at", async () => {
    seedHome(legacyHome());
    const outcome = await renameHomeIfNeeded(legacyHome(), { ...deps, gatewayRunning: () => true });
    expect(outcome).toMatchObject({ kind: "kept", home: legacyHome(), reason: expect.stringContaining("is running") });
    expect(fs.lstatSync(legacyHome()).isDirectory()).toBe(true);
    expect(backups).toHaveLength(0);
  });

  it("reads whether one is running from the home's own pid files", async () => {
    seedHome(legacyHome());
    const pidFile = path.join(legacyHome(), "gateway.pid");
    const { gatewayRunning: _injected, ...probing } = deps;

    fs.writeFileSync(pidFile, String(await startStandInGateway(legacyHome())));
    expect(await renameHomeIfNeeded(legacyHome(), probing)).toMatchObject({ kind: "kept", reason: expect.stringContaining("is running") });

    // The record of an older build, whose daemon started from inside another instance's session.
    fs.rmSync(pidFile);
    const older = await startStandInOlderDaemon(legacyHome(), path.join(root, "session-home"));
    fs.writeFileSync(path.join(legacyHome(), "gateway.json"), JSON.stringify({ port: 8099, secret: "s", pid: older }));
    expect(await renameHomeIfNeeded(legacyHome(), probing)).toMatchObject({ kind: "kept", reason: expect.stringContaining("is running") });

    // What a crash leaves, once another process holds the number.
    const stranger = await startStranger();
    fs.writeFileSync(pidFile, String(stranger));
    fs.writeFileSync(path.join(legacyHome(), "gateway.json"), JSON.stringify({ port: 8099, secret: "s", pid: stranger, identities: { [stranger]: "an earlier boot:1" } }));
    expect(await renameHomeIfNeeded(legacyHome(), probing)).toMatchObject({ kind: "moved" });
  });

  it("does not move a home it could not take a snapshot of", async () => {
    seedHome(legacyHome());
    const outcome = await renameHomeIfNeeded(legacyHome(), { ...deps, backup: async () => { throw new Error("disk full"); } });
    expect(outcome).toMatchObject({ kind: "kept", home: legacyHome(), reason: expect.stringContaining("disk full") });
    expect(fs.lstatSync(legacyHome()).isDirectory()).toBe(true);
    expect(fs.existsSync(currentHome())).toBe(false);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("moves a home whose snapshot could not hold every file", async () => {
    seedHome(legacyHome());
    const unreadable = path.join("knowledge", "private.md");
    fs.mkdirSync(path.join(legacyHome(), "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(legacyHome(), unreadable), "kept\n", { mode: 0o000 });
    const log = vi.fn();
    const outcome = await renameHomeIfNeeded(legacyHome(), { ...deps, backup: undefined, log });
    expect(outcome).toMatchObject({ kind: "moved", home: currentHome() });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("could not be saved: knowledge/private.md (permission denied)"));
    fs.chmodSync(path.join(currentHome(), unreadable), 0o600);
    expect(fs.readFileSync(path.join(currentHome(), unreadable), "utf8")).toBe("kept\n");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("does not move a home whose credentials could not be saved", async () => {
    seedHome(legacyHome());
    fs.mkdirSync(path.join(legacyHome(), "secrets"), { recursive: true });
    fs.writeFileSync(path.join(legacyHome(), "secrets", "key"), "x", { mode: 0o000 });
    const outcome = await renameHomeIfNeeded(legacyHome(), { ...deps, backup: undefined });
    expect(outcome).toMatchObject({ kind: "kept", reason: expect.stringContaining("secrets/key (permission denied)") });
  });

  it("does not start a snapshot that could fill the disk, and moves the home once there is room", async () => {
    seedHome(legacyHome());
    const GB = 1024 ** 3;
    // Sparse, so it takes no room here; removed before the snapshot that is really written.
    const large = path.join(legacyHome(), "attachments", "video.mp4");
    fs.writeFileSync(large, "");
    fs.truncateSync(large, 3 * GB);
    const roomy = { ...deps, backup: undefined, freeBytes: () => 2 * GB };
    const outcome = await renameHomeIfNeeded(legacyHome(), roomy);
    expect(outcome).toMatchObject({ kind: "kept", home: legacyHome(), reason: expect.stringMatching(/may need up to 4\.0 GB free .* 2\.0 GB is free/) });
    expect(fs.lstatSync(legacyHome()).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(root, "Backups"))).toBe(false);

    fs.rmSync(large);
    expect(await renameHomeIfNeeded(legacyHome(), roomy)).toMatchObject({ kind: "moved", home: currentHome() });
  });

  it("re-keys the conversations of a home that arrives at its new path already, such as a container's copied volume", async () => {
    // The old home's directory is gone (a volume copied to the new path), but the Claude profile still holds
    // what ran under the old path and under the old stage root.
    seedHome(currentHome());
    const filed = (cwd: string, id: string) => {
      const file = path.join(projectDir(cwd), `${id}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '{"type":"user"}\n');
      return file;
    };
    const oldHomeFile = filed(legacyHome(), "home-session");
    fs.mkdirSync(path.join(currentHome(), "org", "ops"), { recursive: true });
    const oldStageFile = filed(path.join(root, `.${OLD.codename}-departments`, ".instances", `.${OLD.codename}-john`, "ops"), "stage-session");
    // Another instance of the old name, beside this one: its department conversations are not this home's.
    const siblingFile = filed(path.join(root, `.${OLD.codename}-departments`, ".instances", `.${OLD.codename}-john-staging`, "ops"), "sibling-session");

    const outcome = await renameHomeIfNeeded(currentHome(), deps);

    expect(outcome).toEqual({ kind: "nothing", home: currentHome() });
    expect(fs.existsSync(oldHomeFile)).toBe(false);
    expect(fs.existsSync(oldStageFile)).toBe(false);
    expect(fs.existsSync(path.join(projectDir(currentHome()), "home-session.jsonl"))).toBe(true);
    expect(fs.existsSync(path.join(projectDir(path.join(root, ".acme-departments", ".instances", ".acme-john", "ops")), "stage-session.jsonl"))).toBe(true);
    expect(fs.existsSync(siblingFile)).toBe(true);
    // Once: a conversation filed under the old key later is left alone.
    const later = filed(legacyHome(), "later-session");
    await renameHomeIfNeeded(currentHome(), deps);
    expect(fs.existsSync(later)).toBe(true);
  });

  it("never moves a mount point, such as a container's volume", async () => {
    seedHome(legacyHome(OLD.codename));
    const outcome = await renameHomeIfNeeded(legacyHome(OLD.codename), { ...deps, isMountPoint: () => true });
    expect(outcome).toMatchObject({ kind: "kept", home: legacyHome(OLD.codename), reason: expect.stringContaining("mount point") });
  });

  it("uses a home under its old name, without a backup, when its parent directory cannot be written to", async () => {
    seedHome(legacyHome());
    const parent = path.dirname(legacyHome());
    const backup = vi.fn(async () => undefined);
    fs.chmodSync(parent, 0o555);
    try {
      if (process.getuid?.() === 0) return; // root writes anywhere: nothing to show
      const outcome = await renameHomeIfNeeded(legacyHome(), { ...deps, backup });
      expect(outcome).toMatchObject({ kind: "kept", home: legacyHome(), reason: expect.stringContaining("not writable") });
      expect(backup).not.toHaveBeenCalled();
    } finally {
      fs.chmodSync(parent, 0o755);
    }
  });

  it("refuses to choose between two homes that both exist", async () => {
    seedHome(legacyHome());
    seedHome(currentHome());
    const outcome = await renameHomeIfNeeded(legacyHome(), deps);
    expect(outcome).toMatchObject({ kind: "conflict", legacyHome: legacyHome(), currentHome: currentHome() });
    expect(fs.lstatSync(legacyHome()).isDirectory()).toBe(true);
    expect(inspectHome(legacyHome()).state).toBe("conflict");
  });

  it("leaves a home whose path never carried the codename", async () => {
    const custom = path.join(root, "company-home");
    seedHome(custom);
    expect(await renameHomeIfNeeded(custom, deps)).toEqual({ kind: "nothing", home: custom });
    expect(inspectHome(custom).state).toBe("not-named-for-codename");
  });

  it("starts a fresh instance where this build would create one", async () => {
    expect(await renameHomeIfNeeded(legacyHome(`${OLD.codename}-new`), deps)).toEqual({ kind: "nothing", home: currentHome("acme-new") });
    expect(inspectHome(legacyHome(`${OLD.codename}-new`)).state).toBe("absent");
  });
});

describe("settling the environment", () => {
  it("rewrites an old home and instance name to the moved home, under every spelling", async () => {
    seedHome(legacyHome());
    const env: NodeJS.ProcessEnv = { [`${OLD.upper}_HOME`]: legacyHome(), [`${OLD.upper}_INSTANCE`]: `${OLD.codename}-john` };
    const outcome = await settleInstanceEnv(env, deps);
    expect(outcome.kind).toBe("moved");
    expect(env).toMatchObject({ ACME_HOME: currentHome(), [`${OLD.upper}_HOME`]: currentHome(), ACME_INSTANCE: "acme-john", [`${OLD.upper}_INSTANCE`]: "acme-john" });
  });

  it("reads an old home reached through the link a move left as the one directory it is", async () => {
    seedHome(legacyHome());
    await renameHomeIfNeeded(legacyHome(), deps);
    const env: NodeJS.ProcessEnv = { [`${OLD.upper}_HOME`]: legacyHome() };
    expect((await settleInstanceEnv(env, deps)).kind).toBe("nothing");
    expect(env.ACME_HOME).toBe(currentHome());
  });

  it("points the environment at the old path when the home had to stay there", async () => {
    seedHome(legacyHome());
    const env: NodeJS.ProcessEnv = { [`${OLD.upper}_INSTANCE`]: `${OLD.codename}-john` };
    const home = vi.spyOn(os, "homedir").mockReturnValue(root);
    try {
      const outcome = await settleInstanceEnv(env, { ...deps, gatewayRunning: () => true });
      expect(outcome.kind).toBe("kept");
      expect(env.ACME_HOME).toBe(legacyHome());
      expect(env.ACME_INSTANCE).toBe("acme-john");
    } finally {
      home.mockRestore();
    }
  });
});
