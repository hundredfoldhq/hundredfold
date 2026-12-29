import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { assessFileRead, readLocalFileForIngestion, vetLocalFileForIngestion } from "../file-read-policy.js";
import { workName } from "../../backup/work-folders.js";
import { CREDENTIAL_DIR_MARKER, holdsAHome, markCredentialDir } from "../credential-dir.js";
import { protectedEntryCandidates } from "../protected-home-entries.js";
import { backupRootFor, legacyBackupRootFor } from "../../instances/backup-rename.js";

/**
 * the file-read policy, lifted out of the gateway so the MCP server
 * applies the same check to a file it reads on a remote host. The remote case
 * it must add: a session home that is a symlink farm over the gateway mount,
 * where `secrets/` is reachable by the mount's own path as well as by name.
 */
describe("shared file-read policy", () => {
  it("refuses a Hundredfold secret by the home's name for it AND by the directory it resolves to", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gen140-policy-"));
    const mount = path.join(root, "mnt-hundredfold-home");
    fs.mkdirSync(path.join(mount, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(mount, "secrets", "api-keys.json"), "{}");
    const stage = path.join(root, "stage-home");
    fs.mkdirSync(stage);
    fs.symlinkSync(path.join(mount, "secrets"), path.join(stage, "secrets"));

    expect(assessFileRead(path.join(stage, "secrets", "api-keys.json"), { hundredfoldHome: stage }).allowed).toBe(false);
    const viaMount = assessFileRead(path.join(mount, "secrets", "api-keys.json"), { hundredfoldHome: stage });
    expect(viaMount).toEqual({ allowed: false, reason: "Refusing to read Hundredfold secrets" });
    expect(readLocalFileForIngestion(path.join(mount, "secrets", "api-keys.json"), 1024, { hundredfoldHome: stage })).toMatchObject({ ok: false, status: 403 });

    const benign = path.join(mount, "notes.md");
    fs.writeFileSync(benign, "ok");
    expect(assessFileRead(benign, { hundredfoldHome: stage }).allowed).toBe(true);
    expect(readLocalFileForIngestion(benign, 1024, { hundredfoldHome: stage })).toMatchObject({ ok: true, realPath: fs.realpathSync.native(benign) });
  });

  it("refuses the instance home's credential and session-config files, on a remote stage and on the gateway (review B2)", () => {
    for (const label of ["stage", "gateway"]) {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), `gen140-${label}-home-`));
      fs.mkdirSync(path.join(home, "tmp", "mcp", "sess"), { recursive: true });
      fs.mkdirSync(path.join(home, "tmp", "codex-homes", "sess"), { recursive: true });
      const refused = [
        "gateway.json", "auth-devices.json", "pairing-codes.json",
        "tmp/session-env.sh", "tmp/mcp.json", "tmp/settings.json", "tmp/opencode.json", "tmp/musecode-usage.json", "tmp/musecode-usage.json.123.tmp",
        "tmp/mcp/sess/config.json", "tmp/codex-homes/sess/config.toml",
      ];
      for (const rel of refused) {
        fs.writeFileSync(path.join(home, rel), "x");
        expect(assessFileRead(path.join(home, rel), { hundredfoldHome: home }), `${label}:${rel}`).toEqual({
          allowed: false,
          reason: "Refusing to read Hundredfold credential or session-config files",
        });
      }
      // Ordinary scratch output in tmp/ stays attachable.
      fs.writeFileSync(path.join(home, "tmp", "evidence.log"), "ok");
      expect(assessFileRead(path.join(home, "tmp", "evidence.log"), { hundredfoldHome: home }).allowed).toBe(true);
    }
  });

  it("refuses the credential copies kept in a migration backup, and leaves the kept skills readable", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-migration-backups-"));
    const judge = (rel: string) => {
      const file = path.join(home, ".migration-backups", rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "x");
      return assessFileRead(file, { hundredfoldHome: home }).allowed;
    };
    for (const rel of ["1.0.0-a/config.yaml", "rename-b/config.yaml", "rename-b/gateway.json~", "rename-b/profiles/_settings.json"]) expect(judge(rel), rel).toBe(false);
    for (const rel of ["1.0.0-a/skills/notes/SKILL.md", "rename-b/org/writer.yaml", "rename-b/files.json"]) expect(judge(rel), rel).toBe(true);
  });

  it("refuses the session database, the files SQLite keeps beside it and every snapshot of it", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-session-db-"));
    const judge = (rel: string) => {
      const file = path.join(home, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "x");
      return assessFileRead(file, { hundredfoldHome: home });
    };
    fs.mkdirSync(path.join(home, "secrets"));
    fs.writeFileSync(path.join(home, "config.yaml"), "{}");
    for (const rel of [
      "sessions/registry.db", "sessions/registry.db-wal", "sessions/registry.db-shm", "sessions/registry.db-journal",
      "sessions/registry.db.pre-todos-v2", "sessions/backups/registry.db.pre-1.0.0-from-0.9.0", "sessions/backups/copy.bin",
    ]) expect(judge(rel), rel).toEqual({ allowed: false, reason: "Refusing to read the Hundredfold session database" });
    // Another database, and the other files a session keeps there, stay readable.
    for (const rel of ["sessions/pi-session/turns.jsonl", "sessions/registry.dbx", "workflows/workflows.db", "files/registry.db"]) {
      expect(judge(rel), rel).toEqual({ allowed: true });
    }
    const link = path.join(home, "files", "innocent.txt");
    fs.symlinkSync(path.join(home, "sessions", "registry.db"), link);
    expect(readLocalFileForIngestion(link, 1024, { hundredfoldHome: home })).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses everything in a marked credential directory, inside the home or outside it", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-credential-dir-"));
    const home = path.join(root, "home");
    fs.mkdirSync(home);
    for (const dir of [path.join(home, "linked-account"), path.join(root, "elsewhere", "linked-account")]) {
      fs.mkdirSync(path.join(dir, "nested"), { recursive: true });
      markCredentialDir(dir);
      for (const rel of ["creds.json", "nested/session-1.json"]) {
        const file = path.join(dir, rel);
        fs.writeFileSync(file, "{}");
        expect(assessFileRead(file, { hundredfoldHome: home }), file).toEqual({
          allowed: false,
          reason: `Refusing to read files in a folder marked ${CREDENTIAL_DIR_MARKER}, or below it: it holds sign-in keys or backups`,
        });
      }
      const link = path.join(home, `${path.basename(path.dirname(dir))}.txt`);
      fs.symlinkSync(path.join(dir, "creds.json"), link);
      expect(readLocalFileForIngestion(link, 1024, { hundredfoldHome: home })).toMatchObject({ ok: false, status: 403 });
    }
    // Marking again is harmless, and a neighbouring directory is unaffected.
    markCredentialDir(path.join(home, "linked-account"));
    const beside = path.join(home, "creds.json");
    fs.writeFileSync(beside, "{}");
    expect(assessFileRead(beside, { hundredfoldHome: home })).toEqual({ allowed: true });
  });

  it("refuses everything under the default backup roots, by either name and through a link", () => {
    const userHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-backup-roots-")));
    const spy = vi.spyOn(os, "homedir").mockReturnValue(userHome);
    try {
      const home = path.join(userHome, ".hundredfold");
      for (const root of [backupRootFor(userHome), legacyBackupRootFor(userHome)]) {
        for (const name of ["registry.db", "home.tar.zst", "manifest.json"]) {
          const file = path.join(root, "alpha", "2026-08-20", name);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, "x");
          expect(assessFileRead(file, { hundredfoldHome: home }), file).toEqual({ allowed: false, reason: "Refusing to read Hundredfold backups" });
        }
      }
      const beside = path.join(userHome, "Backups", "photos.zip");
      fs.writeFileSync(beside, "x");
      expect(assessFileRead(beside, { hundredfoldHome: home })).toEqual({ allowed: true });
    } finally {
      spy.mockRestore();
    }
  });

  it("knows which folders would take a whole home with them if marked", () => {
    const userHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-broad-dir-")));
    const spy = vi.spyOn(os, "homedir").mockReturnValue(path.join(userHome, "me"));
    try {
      fs.mkdirSync(path.join(userHome, "me"));
      const link = path.join(userHome, "link");
      fs.symlinkSync(path.join(userHome, "me"), link);
      for (const dir of [path.join(userHome, "me"), userHome, path.parse(userHome).root, link]) expect(holdsAHome(dir), dir).toBe(true);
      for (const dir of [path.join(userHome, "me", "keys"), path.join(userHome, "other")]) expect(holdsAHome(dir), dir).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("protects every Hundredfold home a remote host can reach: its own stage, the gateway mount, sibling stages (review R1, R2)", () => {
    // The real layout: a mount, and a stage root whose session homes link most
    // entries into the mount but keep gateway.json and tmp/ as real files.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gen140-farm-"));
    const mount = path.join(root, "mnt-hundredfold-home");
    const write = (p: string, body = "x") => {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, body);
    };
    for (const rel of [
      ".hundredfold-mount-sentinel", "secrets/api-keys.json", "gateway.json", "config.yaml", "config.yaml.pre-gen133", "auth-devices.json",
      "tmp/mcp/gw-session/config.json", "tmp/config.yaml.bak-20260901", "tmp/evidence.log", "uploads/shot.png", "notes.md",
    ]) write(path.join(mount, rel));
    const stage = (id: string) => {
      const home = path.join(root, "stage", "sessions", `${id}__claude`);
      fs.mkdirSync(home, { recursive: true });
      for (const linked of [".hundredfold-mount-sentinel", "secrets", "config.yaml", "uploads"]) fs.symlinkSync(path.join(mount, linked), path.join(home, linked));
      for (const real of ["gateway.json", "tmp/session-env.sh", "tmp/mcp.json", "tmp/settings.json"]) write(path.join(home, real));
      return home;
    };
    const mine = stage("mine");
    const sibling = stage("sibling");
    // A partial stage (the smoke tests stage one): only the sentinel linked,
    // gateway.json and tmp/ real — no secrets or config.yaml to recognize it by.
    const smoke = path.join(root, "stage", "sessions", "smoke-first-remote__opencode");
    fs.mkdirSync(smoke, { recursive: true });
    fs.symlinkSync(path.join(mount, ".hundredfold-mount-sentinel"), path.join(smoke, ".hundredfold-mount-sentinel"));
    for (const real of ["gateway.json", "tmp/session-env.sh"]) write(path.join(smoke, real));

    const refused = [
      path.join(mine, "gateway.json"), path.join(mine, "tmp", "session-env.sh"), path.join(mine, "config.yaml"),
      path.join(mount, "gateway.json"), path.join(mount, "tmp", "mcp", "gw-session", "config.json"), path.join(mount, "auth-devices.json"),
      path.join(mount, "config.yaml"), path.join(mount, "config.yaml.pre-gen133"), path.join(mount, "tmp", "config.yaml.bak-20260901"),
      path.join(sibling, "gateway.json"), path.join(sibling, "tmp", "session-env.sh"), path.join(sibling, "tmp", "mcp.json"),
      path.join(sibling, "tmp", "settings.json"), path.join(sibling, "secrets", "api-keys.json"),
      path.join(smoke, "gateway.json"), path.join(smoke, "tmp", "session-env.sh"),
    ];
    for (const p of refused) expect(assessFileRead(p, { hundredfoldHome: mine }).allowed, p).toBe(false);

    const allowed = [
      path.join(mount, "notes.md"), path.join(mount, "tmp", "evidence.log"), path.join(mine, "uploads", "shot.png"),
    ];
    // Outside any Hundredfold home a config.yaml or settings.json is an ordinary file.
    const repo = path.join(root, "repo");
    write(path.join(repo, "config.yaml"));
    write(path.join(repo, "tmp", "settings.json"));
    allowed.push(path.join(repo, "config.yaml"), path.join(repo, "tmp", "settings.json"));
    for (const p of allowed) expect(assessFileRead(p, { hundredfoldHome: mine }).allowed, p).toBe(true);
  });

  it("refuses inside a protected entry that links to a differently named target (review W2)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gen140-alias-"));
    const home = path.join(root, "home");
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(root, "vault", "hundredfold-keys"), { recursive: true });
    fs.mkdirSync(path.join(root, "scratch", "hundredfold-tmp", "mcp", "s1"), { recursive: true });
    fs.writeFileSync(path.join(root, "vault", "hundredfold-keys", "api-keys.json"), "{}");
    fs.writeFileSync(path.join(root, "scratch", "hundredfold-tmp", "mcp", "s1", "config.json"), "{}");
    fs.writeFileSync(path.join(root, "scratch", "hundredfold-tmp", "evidence.log"), "ok");
    fs.symlinkSync(path.join(root, "vault", "hundredfold-keys"), path.join(home, "secrets"));
    fs.symlinkSync(path.join(root, "scratch", "hundredfold-tmp"), path.join(home, "tmp"));

    // readLocalFileForIngestion judges only the real path, so the alias is what catches it.
    for (const rel of ["secrets/api-keys.json", "tmp/mcp/s1/config.json"]) {
      const real = fs.realpathSync.native(path.join(home, rel));
      expect(assessFileRead(real, { hundredfoldHome: home }).allowed, rel).toBe(false);
      expect(readLocalFileForIngestion(path.join(home, rel), 1024, { hundredfoldHome: home }), rel).toMatchObject({ ok: false, status: 403 });
    }
    expect(readLocalFileForIngestion(path.join(home, "tmp", "evidence.log"), 1024, { hundredfoldHome: home })).toMatchObject({ ok: true });
  });

  it("judges a nested protected entry or a config.yaml backup that links out of the home at its home name (review round 4, S1)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gen140-nested-alias-"));
    const home = path.join(root, "home");
    fs.mkdirSync(path.join(home, "tmp"), { recursive: true });
    fs.mkdirSync(path.join(root, "var", "mcp-configs", "s1"), { recursive: true });
    fs.writeFileSync(path.join(root, "var", "mcp-configs", "s1", "config.json"), "{}");
    fs.writeFileSync(path.join(root, "var", "session.env"), "export HUNDREDFOLD_GATEWAY_TOKEN=x");
    fs.writeFileSync(path.join(root, "var", "old-config"), "botToken: x");
    fs.symlinkSync(path.join(root, "var", "mcp-configs"), path.join(home, "tmp", "mcp"));
    fs.symlinkSync(path.join(root, "var", "session.env"), path.join(home, "tmp", "session-env.sh"));
    fs.symlinkSync(path.join(root, "var", "old-config"), path.join(home, "config.yaml.pre-gen133"));
    for (const rel of ["tmp/mcp/s1/config.json", "tmp/session-env.sh", "config.yaml.pre-gen133"]) {
      expect(readLocalFileForIngestion(path.join(home, rel), 1024, { hundredfoldHome: home }), rel).toMatchObject({ ok: false, status: 403 });
    }
    // A link BELOW a protected entry: caught by the name it was asked for by.
    fs.mkdirSync(path.join(root, "outside", "s2"), { recursive: true });
    fs.writeFileSync(path.join(root, "outside", "s2", "config.json"), "{}");
    fs.mkdirSync(path.join(home, "tmp", "codex-homes"), { recursive: true });
    fs.symlinkSync(path.join(root, "outside", "s2"), path.join(home, "tmp", "codex-homes", "s2"));
    expect(readLocalFileForIngestion(path.join(home, "tmp", "codex-homes", "s2", "config.json"), 1024, { hundredfoldHome: home })).toMatchObject({ ok: false, status: 403 });
  });

  it("matches home entries case-insensitively where the filesystem is (win32, darwin)", () => {
    expect(protectedEntryCandidates("C:\\Users\\h\\.hundredfold\\Secrets\\k.json", path.win32)).toEqual([
      { home: "C:\\Users\\h\\.hundredfold", entry: "Secrets" },
    ]);
    expect(protectedEntryCandidates("C:\\Users\\h\\.hundredfold\\Config.YAML", path.win32)).toEqual([
      { home: "C:\\Users\\h\\.hundredfold", entry: "Config.YAML" },
    ]);
  });

  it("splits drive-letter and UNC paths at their own root, so home entries are found on Windows (review W1)", () => {
    expect(protectedEntryCandidates("C:\\Users\\h\\.hundredfold\\gateway.json", path.win32)).toEqual([
      { home: "C:\\Users\\h\\.hundredfold", entry: "gateway.json" },
    ]);
    expect(protectedEntryCandidates("C:\\Users\\h\\.hundredfold\\tmp\\mcp\\s1\\config.json", path.win32)).toEqual([
      { home: "C:\\Users\\h\\.hundredfold", entry: "tmp/mcp" },
    ]);
    // The candidate must be exactly the form a known home resolves to.
    expect(protectedEntryCandidates("C:\\Users\\h\\.hundredfold\\secrets\\k.json", path.win32)[0].home).toBe(path.win32.resolve("C:\\Users\\h\\.hundredfold"));
    expect(protectedEntryCandidates("\\\\server\\share\\hundredfold\\config.yaml", path.win32)).toEqual([
      { home: "\\\\server\\share\\hundredfold", entry: "config.yaml" },
    ]);
    expect(protectedEntryCandidates("/home/h/.hundredfold/gateway.json", path.posix)).toEqual([{ home: "/home/h/.hundredfold", entry: "gateway.json" }]);
    expect(protectedEntryCandidates("/home/h/project/notes.md", path.posix)).toEqual([]);
  });

  it("refuses whatever is in a restore's work folder, wherever the folder is, and leaves look-alikes readable", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "restore-work-"));
    const home = path.join(root, "home");
    const write = (file: string): string => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "dummy");
      return file;
    };
    const work = workName();
    const held = [
      // The home's own, one deeper in it, and one on another disk, which is outside the home.
      ...["registry.db", "incoming-3", "replaced/config.yaml", "replaced/secrets/api-keys.json"].map((file) => path.join(home, work, file)),
      path.join(home, "attachments", workName(), "replaced", "attachments", "a.txt"),
      path.join(root, "disk", workName(), "replaced", "sessions", "registry.db"),
      path.join(root, "upper", work.toUpperCase(), "registry.db"),
    ].map(write);
    const link = path.join(root, "innocent.txt");
    fs.symlinkSync(held[0]!, link);

    for (const file of [...held, link]) {
      expect(assessFileRead(file, { hundredfoldHome: home }), file).toEqual({
        allowed: false,
        reason: "Refusing to read a backup restore's working files",
      });
    }
    for (const file of [".restore-notes.md", ".restore-scripts/x.sh", `restore-${work.slice(9)}/a.txt`, `${work}.md`]) {
      expect(assessFileRead(write(path.join(home, file)), { hundredfoldHome: home }), file).toEqual({ allowed: true });
    }
  });

  it("judges the file it OPENED: a link swapped to a benign target after the open is still refused (review F1 race)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gen140-swap-"));
    const home = path.join(root, "home");
    fs.mkdirSync(path.join(home, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(home, "secrets", "api-keys.json"), "SECRET-KEY");
    const benign = path.join(root, "benign.txt");
    fs.writeFileSync(benign, "hello");
    const link = path.join(root, "link");
    fs.symlinkSync(path.join(home, "secrets", "api-keys.json"), link);

    // The window: right after the reader opens the canonical target, repoint
    // the link the caller named at something harmless.
    const realOpen = fs.openSync.bind(fs);
    const spy = vi.spyOn(fs, "openSync").mockImplementation(((...args: Parameters<typeof fs.openSync>) => {
      const fd = realOpen(...args);
      fs.unlinkSync(link);
      fs.symlinkSync(benign, link);
      return fd;
    }) as typeof fs.openSync);
    try {
      const read = readLocalFileForIngestion(link, 1024, { hundredfoldHome: home });
      expect(read).toMatchObject({ ok: false, status: 403, error: "Refusing to read Hundredfold secrets" });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("caps by size before reading and reports a missing file as 404", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gen140-cap-"));
    const file = path.join(dir, "big.bin");
    fs.writeFileSync(file, Buffer.alloc(11));
    expect(readLocalFileForIngestion(file, 10, { hundredfoldHome: dir })).toMatchObject({ ok: false, status: 413 });
    expect(readLocalFileForIngestion(path.join(dir, "nope"), 10, { hundredfoldHome: dir })).toMatchObject({ ok: false, status: 404 });
  });

  it.skipIf(process.platform === "win32")("refuses a FIFO with no writer as not a file, without blocking", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "file-policy-fifo-"));
    const fifo = path.join(dir, "pipe.log");
    execFileSync("mkfifo", [fifo]);
    // A blocking open would freeze this thread, where no test timeout can reach.
    // A late writer, held open, releases it so a regression fails instead of hanging.
    const rescue = spawn("sh", ["-c", 'sleep 5; exec 3<>"$1"; exec sleep 60', "sh", fifo], { stdio: "ignore" });
    try {
      const started = Date.now();
      const refusal = { ok: false, status: 400, error: `not a file: ${fifo}` };
      expect(vetLocalFileForIngestion(fifo, 1024, { hundredfoldHome: dir })).toEqual(refusal);
      expect(readLocalFileForIngestion(fifo, 1024, { hundredfoldHome: dir })).toEqual(refusal);
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      rescue.kill();
    }
  });
});
