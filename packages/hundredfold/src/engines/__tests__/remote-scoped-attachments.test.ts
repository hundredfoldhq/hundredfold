import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A department-scoped session's attachments, sent for real: `ssh` is replaced by a local
 * `sh` that runs the remote command as the remote shell would, so the scoped home's own
 * rebuild script and the copy script run against a temporary directory standing in for
 * the host.
 */

const hoisted = vi.hoisted(() => ({ ssh: [] as string[], rewrite: undefined as ((command: string) => string) | undefined }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: ((command: string, args: readonly string[], options: object) => {
      if (command !== "ssh") return actual.spawn(command, args as string[], options);
      const remote = args.slice(args.indexOf("--") + 2).join(" ");
      hoisted.ssh.push(remote);
      return actual.spawn("sh", ["-c", hoisted.rewrite?.(remote) ?? remote], options);
    }) as typeof actual.spawn,
  };
});

const { deliverRemoteAttachments, SCOPED_ATTACHMENT_SCRIPT } = await import("../remote-scoped-attachments.js");
const { rebuildScopedHome } = await import("../remote-department-stage.js");
const { SCOPED_ATTACHMENT_MAX_BYTES } = await import("../../shared/remote-attachments.js");
const { resolveHundredfoldHome } = await import("../../shared/paths.js");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

let tmp: string;
let sessionHome: string;

/** A file under the gateway home as a chat upload for `sessionId` would be. */
function upload(sessionId: string, name: string, content: Buffer | string = "bytes"): string {
  const file = path.join(resolveHundredfoldHome(), "uploads", "2026-10-02", sessionId, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

const facts = () => ({ stageDir: path.join(tmp, "stage") }) as import("../remote-stage.js").RemoteFacts;
const rebuild = () => rebuildScopedHome("box", facts(), sessionHome, 7);

function deliver(attachments: string[], over: { prompt?: string; remoteDepartment?: string | undefined; heldAttachments?: string[] } = {}) {
  return deliverRemoteAttachments(
    { prompt: "look", remoteDepartment: "lab", ...over, attachments },
    { destination: "box", sessionHome, sessionId: "s1" },
  );
}

/** Every file under `dir`, links included, relative to it. */
function walk(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

beforeEach(async () => {
  hoisted.ssh.length = 0;
  hoisted.rewrite = undefined;
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scoped-attach-")));
  sessionHome = path.join(tmp, "stage", "sessions", "s1__claude");
  await rebuild();
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("attachments for a department-scoped remote session", { timeout: 60_000 }, () => {
  it("copies an image and another file into the session's own home, readable at the paths given", async () => {
    const { opts, notices } = await deliver([upload("s1", "pasted-image.png", PNG), upload("s1", "report final.csv", "a,b\n")]);

    expect(notices).toEqual([]);
    expect(opts.prompt).toBe("look");
    const [image, csv] = opts.attachments!;
    expect(path.dirname(image!)).toBe(path.join(sessionHome, "chat-attachments"));
    expect(path.basename(image!)).toMatch(/^[0-9a-f]{16}-pasted-image\.png$/);
    expect(path.basename(csv!)).toMatch(/^[0-9a-f]{16}-report_final\.csv$/);
    expect(fs.readFileSync(image!)).toEqual(PNG);
    expect(fs.readFileSync(csv!, "utf-8")).toBe("a,b\n");
    expect(fs.statSync(image!).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(image!)).mode & 0o777).toBe(0o700);
  });

  it("holds only what was attached: no other session's upload, and no link out of the home", async () => {
    upload("s2", "theirs.txt", "private to another session");
    const { opts } = await deliver([upload("s1", "mine.txt", "mine")]);

    expect(walk(sessionHome).filter((file) => file.startsWith("chat-attachments"))).toEqual([path.relative(sessionHome, opts.attachments![0]!)]);
    expect(walk(sessionHome).some((file) => file.includes("theirs"))).toBe(false);
    expect(fs.existsSync(path.join(sessionHome, "uploads"))).toBe(false);
    for (const file of walk(sessionHome)) expect(fs.lstatSync(path.join(sessionHome, file)).isSymbolicLink(), file).toBe(false);
  });

  it("keeps an earlier turn's file through the home rebuild of a resumed turn", async () => {
    const first = (await deliver([upload("s1", "one.txt", "one")])).opts.attachments![0]!;
    await rebuild();
    const second = (await deliver([upload("s1", "two.txt", "two")])).opts.attachments![0]!;

    expect(fs.readFileSync(first, "utf-8")).toBe("one");
    expect(fs.readFileSync(second, "utf-8")).toBe("two");
  });

  it("files a name too long for the host under its end, extension kept", async () => {
    const { opts } = await deliver([upload("s1", `${"n".repeat(240)}.pdf`)]);
    expect(path.basename(opts.attachments![0]!)).toMatch(/^[0-9a-f]{16}-n+\.pdf$/);
    expect(fs.existsSync(opts.attachments![0]!)).toBe(true);
  });

  it("replaces a link planted where the folder belongs instead of writing through it", async () => {
    const elsewhere = path.join(tmp, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(sessionHome, "chat-attachments"));
    const { opts } = await deliver([upload("s1", "a.txt")]);

    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(fs.lstatSync(path.join(sessionHome, "chat-attachments")).isDirectory()).toBe(true);
    expect(fs.existsSync(opts.attachments![0]!)).toBe(true);
  });

  it("tells the agent and the operator about a copy that failed, and still delivers the rest", async () => {
    const good = upload("s1", "good.txt");
    const bad = upload("s1", "bad.txt");
    hoisted.rewrite = (command) => (command.includes("-bad.txt'") ? "cat >/dev/null; echo 'No space left on device' >&2; exit 1" : command);
    const { opts, notices } = await deliver([good, bad]);

    expect(opts.attachments).toHaveLength(1);
    expect(opts.attachments![0]).toMatch(/-good\.txt$/);
    expect(opts.prompt).toContain('look\n\n[Hundredfold: not every attached file could be delivered to this host. Not readable here: "bad.txt" (No space left on device).');
    expect(notices).toEqual(['Could not deliver to the remote host: "bad.txt" (No space left on device). The agent was told it cannot read what is missing.']);
  });

  // The pipe breaks under a payload this size; unheard, its EPIPE ends the process.
  it("survives a copy that fails without reading a large file", async () => {
    const large = upload("s1", "large.bin", Buffer.alloc(5 * 1024 * 1024, 1));
    fs.rmSync(sessionHome, { recursive: true, force: true });
    const { opts, notices } = await deliver([large]);

    expect(opts.attachments).toEqual([]);
    expect(notices[0]).toContain('"large.bin" (remote attachment: the session\'s stage is gone)');
  });

  it("ends the copy under way when the turn is stopped, starts no other, and reports nothing", async () => {
    const stopped = new AbortController();
    hoisted.rewrite = () => "exec sleep 30";
    const sent = hoisted.ssh.length;
    const delivery = deliverRemoteAttachments(
      { prompt: "look", remoteDepartment: "lab", attachments: [upload("s1", "a.txt"), upload("s1", "b.txt")] },
      { destination: "box", sessionHome, sessionId: "s1", signal: stopped.signal },
    );
    await vi.waitFor(() => expect(hoisted.ssh).toHaveLength(sent + 1));
    stopped.abort();

    await expect(delivery).resolves.toMatchObject({ opts: { prompt: "look", attachments: [] }, notices: [] });
    expect(hoisted.ssh).toHaveLength(sent + 1);
  });

  it("sends nothing more after a copy that did not finish, and reports every file it did not get", async () => {
    const sent = hoisted.ssh.length;
    // Killed, as a copy that outlives its budget is: no exit code.
    hoisted.rewrite = () => "kill -9 $$";
    const { opts, notices } = await deliver([upload("s1", "a.txt"), upload("s1", "b.txt"), upload("s1", "c.txt")]);

    expect(hoisted.ssh).toHaveLength(sent + 1);
    expect(opts.attachments).toEqual([]);
    expect(notices[0]).toContain('"a.txt" (the copy to the host timed out); "b.txt" (not sent: the copy before it did not finish); "c.txt" (not sent: the copy before it did not finish)');
  });

  it("delivers the message's own files though one held from an earlier message never finishes, in the order given", async () => {
    const held = [upload("s1", "early.txt"), upload("s1", "video.mp4")];
    const own = upload("s1", "notes.md");
    hoisted.rewrite = (command) => (command.includes("-video.mp4'") ? "kill -9 $$" : command);
    const { opts, notices } = await deliver([...held, own], { heldAttachments: held });

    expect(opts.attachments!.map((file) => path.basename(file).slice(17))).toEqual(["early.txt", "notes.md"]);
    expect(notices).toEqual([expect.stringContaining('"video.mp4" (the copy to the host timed out). The agent')]);
  });

  it("sends nothing more once the connection to the host fails, and reports every file it did not get", async () => {
    const sent = hoisted.ssh.length;
    // ssh's own exit status for a connection it could not make, or lost.
    hoisted.rewrite = () => "cat >/dev/null; echo 'ssh: connect to host box port 22: No route to host' >&2; exit 255";
    const { opts, notices } = await deliver([upload("s1", "a.txt"), upload("s1", "b.txt"), upload("s1", "c.txt")]);

    expect(hoisted.ssh).toHaveLength(sent + 1);
    expect(opts.attachments).toEqual([]);
    expect(notices[0]).toContain('"a.txt" (ssh: connect to host box port 22: No route to host); "b.txt" (not sent: the copy before it did not finish); "c.txt" (not sent: the copy before it did not finish)');
  });

  it("replaces a link planted under the partial file's name instead of writing through it", async () => {
    const elsewhere = path.join(tmp, "elsewhere.txt");
    fs.writeFileSync(elsewhere, "untouched");
    // `exec` keeps the pid, which the partial file is named after.
    const plant = 'mkdir -p "$1/$2"; ln -s "$5" "$1/$2/$3.$$.part"; exec sh -c "$6" sh "$1" "$2" "$3" "$4"';
    const child = spawn("sh", ["-c", plant, "sh", sessionHome, "chat-attachments", "a.txt", "4", elsewhere, SCOPED_ATTACHMENT_SCRIPT], { stdio: ["pipe", "ignore", "ignore"] });
    child.stdin!.end("data");

    expect(await new Promise((resolve) => child.on("close", resolve))).toBe(0);
    expect(fs.readFileSync(elsewhere, "utf-8")).toBe("untouched");
    const delivered = path.join(sessionHome, "chat-attachments", "a.txt");
    expect(fs.lstatSync(delivered).isFile()).toBe(true);
    expect(fs.readFileSync(delivered, "utf-8")).toBe("data");
  });

  // A stopped copy's command can still be reading on the host when the message is sent again.
  it("a cut-short copy ending during a second copy of the same file leaves that one alone", async () => {
    const dir = path.join(sessionHome, "chat-attachments");
    const start = () => {
      const child = spawn("sh", ["-c", SCOPED_ATTACHMENT_SCRIPT, "sh", sessionHome, "chat-attachments", "same.txt", "8"], { stdio: ["pipe", "ignore", "pipe"] });
      child.stdin!.write("half");
      return { child, exit: new Promise<number | null>((resolve) => child.on("close", resolve)) };
    };
    const arrived = (count: number) => vi.waitFor(() => {
      const parts = fs.readdirSync(dir).filter((name) => fs.statSync(path.join(dir, name)).size === 4);
      expect(parts).toHaveLength(count);
    }, 10_000);
    const first = start();
    await arrived(1);
    const second = start();
    await arrived(2);

    // The client is gone, so saying what went wrong breaks a pipe; the partial file goes all the same.
    first.child.stderr!.destroy();
    first.child.stdin!.end();
    expect(await first.exit).toBe(1);
    second.child.stdin!.end("full");
    expect(await second.exit).toBe(0);
    expect(fs.readdirSync(dir)).toEqual(["same.txt"]);
    expect(fs.readFileSync(path.join(dir, "same.txt"), "utf-8")).toBe("halffull");
  });

  it("does not keep a file that arrived cut short", async () => {
    hoisted.rewrite = (command) => (command.includes("remote attachment") ? `head -c 2 | ${command}` : command);
    const { opts, notices } = await deliver([upload("s1", "cut.txt", "longer than two bytes")]);

    expect(opts.attachments).toEqual([]);
    expect(notices[0]).toContain("the file arrived incomplete");
    expect(walk(sessionHome).some((file) => file.includes("cut.txt"))).toBe(false);
  });

  it("refuses what the file-read policy refuses, or is missing or too big, naming no gateway path", async () => {
    const home = resolveHundredfoldHome();
    const secret = path.join(home, "secrets", "key.txt");
    fs.mkdirSync(path.dirname(secret), { recursive: true });
    fs.writeFileSync(secret, "s3cret");
    const huge = upload("s1", "huge.bin", "");
    fs.truncateSync(huge, SCOPED_ATTACHMENT_MAX_BYTES + 1);
    const sent = hoisted.ssh.length;
    const { opts, notices } = await deliver([secret, path.join(home, "uploads", "gone.png"), huge]);

    expect(opts.attachments).toEqual([]);
    expect(hoisted.ssh).toHaveLength(sent);
    expect(notices[0]).toContain('"key.txt" (Refusing to read Hundredfold secrets)');
    expect(notices[0]).toContain('"gone.png" (it does not exist on the gateway)');
    expect(notices[0]).toContain('"huge.bin" (attachment exceeds the 50 MB per-file limit)');
    expect(`${notices[0]}${opts.prompt}`).not.toContain(home);
  });

  it("leaves an unscoped session to the farm: renamed, nothing sent", async () => {
    const sent = hoisted.ssh.length;
    const { opts } = await deliver([upload("s1", "a.png")], { remoteDepartment: undefined });

    expect(opts.attachments).toEqual([path.join(sessionHome, "uploads", "2026-10-02", "s1", "a.png")]);
    expect(hoisted.ssh).toHaveLength(sent);
  });
});
