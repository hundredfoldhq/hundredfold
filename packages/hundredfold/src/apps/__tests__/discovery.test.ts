import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appIdOfPath, inventoryRow, isUnwatchedAppPath, loadApp, rescanApps, scanApps, validateAppId, watchApps } from "../discovery.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-discovery-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function put(id: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, id, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

describe("scanApps", () => {
  it("reads an app per folder, sorted, with the entry file it found", async () => {
    put("zeta", { "app.ts": "" });
    put("alpha", { "app.tsx": "", "other.ts": "" });
    const apps = await scanApps(root);
    expect(apps.map((app) => [app.id, app.status, path.basename(app.entry ?? "")])).toEqual([
      ["alpha", "ok", "app.tsx"],
      ["zeta", "ok", "app.ts"],
    ]);
  });

  it("prefers app.tsx over app.ts, app.jsx and app.js, in that order", async () => {
    put("multi", { "app.js": "", "app.jsx": "", "app.ts": "", "app.tsx": "" });
    expect(path.basename((await scanApps(root))[0]!.entry!)).toBe("app.tsx");
  });

  it("gives a broken folder a row with the reason, so it can be fixed from the list", async () => {
    put("no-entry", { "readme.md": "" });
    put("Bad_Name", { "app.tsx": "" });
    put("list", { "app.tsx": "" });
    const rows = Object.fromEntries((await scanApps(root)).map((app) => [app.id, app]));
    expect(rows["no-entry"]).toMatchObject({ status: "error", entry: null });
    expect(rows["no-entry"]!.error).toContain("no entry file");
    expect(rows.Bad_Name!.status).toBe("error");
    // `list` is a word the command line reads before an id.
    expect(rows.list).toMatchObject({ status: "error", error: expect.stringContaining("reserved") });
  });

  it("treats a missing apps folder as no apps, and skips files and dot folders", async () => {
    expect(await scanApps(path.join(root, "nowhere"))).toEqual([]);
    fs.writeFileSync(path.join(root, "stray.txt"), "");
    put(".git", { "app.tsx": "" });
    expect(await scanApps(root)).toEqual([]);
  });

  it("refuses an entry that is a symlink out of the app folder", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "evil.tsx"), "export default 1");
      fs.mkdirSync(path.join(root, "linked"));
      fs.symlinkSync(path.join(outside, "evil.tsx"), path.join(root, "linked", "app.tsx"));
      const [app] = await scanApps(root);
      expect(app).toMatchObject({ id: "linked", status: "error", entry: null });
      expect(app!.error).toContain("outside");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("shares one scan between callers that arrive together", async () => {
    put("one", { "app.ts": "" });
    const [a, b] = await Promise.all([scanApps(root), scanApps(root)]);
    expect(a).toBe(b);
  });

  it("answers a rescan asked during a scan with one follow-up that sees the change", async () => {
    put("one", { "app.ts": "" });
    const before = scanApps(root);
    put("two", { "app.ts": "" });
    const [after, again] = [rescanApps(root), rescanApps(root)];
    expect(after).toBe(again);
    expect(after).not.toBe(before);
    await before;
    expect((await after).map((app) => app.id)).toEqual(["one", "two"]);
  });
});

describe("inventoryRow", () => {
  it("applies the operator's lists: ok when enabled, disabled when not, and error whatever they say", async () => {
    put("on", { "app.ts": "" });
    put("off", { "app.ts": "" });
    put("broken", { "readme.md": "" });
    const config = { apps: { enabled: ["on", "broken"] } };
    const rows = Object.fromEntries((await scanApps(root)).map((app) => [app.id, inventoryRow(app, config)]));
    expect(rows.on).toMatchObject({ status: "ok", enabled: true });
    expect(rows.off).toMatchObject({ status: "disabled", enabled: false });
    expect(rows.broken).toMatchObject({ status: "error", enabled: true });
    expect(rows.broken!.error).toContain("no entry file");
  });
});

describe("loadApp", () => {
  it("reads one app, and answers null for a shape of id no folder could have", async () => {
    put("real-app", { "app.ts": "" });
    expect((await loadApp("real-app", root))?.status).toBe("ok");
    expect(await loadApp("missing", root)).toBeNull();
    for (const id of ["../real-app", "Real-App", "a", "real-app/..", ""]) expect(await loadApp(id, root), id).toBeNull();
  });
});

describe("ids", () => {
  it("accepts 2 to 39 lowercase letters, digits and hyphens, and refuses the rest", () => {
    for (const ok of ["ab", "meal-prep", "a1", "0day"]) expect(validateAppId(ok), ok).toBeNull();
    for (const bad of ["a", "-ab", "Ab", "a_b", "a".repeat(40), "hundredfold", "help", "list", "check", "enable", "disable"]) expect(validateAppId(bad), bad).not.toBeNull();
  });
});

describe("what is watched", () => {
  it("ignores node_modules and .git inside an app, and attributes a path to its app", () => {
    expect(isUnwatchedAppPath(root, path.join(root, "a", "node_modules", "x", "i.js"))).toBe(true);
    expect(isUnwatchedAppPath(root, path.join(root, "a", ".git", "HEAD"))).toBe(true);
    expect(isUnwatchedAppPath(root, path.join(root, "a", "ui", "Row.tsx"))).toBe(false);
    expect(appIdOfPath(root, path.join(root, "a", "ui", "Row.tsx"))).toBe("a");
    expect(appIdOfPath(root, root)).toBeNull();
  });

  it("reports the apps that changed, once per quiet period, and no others", async () => {
    put("one", { "app.ts": "1" });
    put("two", { "app.ts": "1" });
    const seen: string[][] = [];
    const watcher = await watchApps((ids) => seen.push(ids.sort()), { root, debounceMs: 100 });
    try {
      fs.writeFileSync(path.join(root, "one", "app.ts"), "2");
      fs.mkdirSync(path.join(root, "one", "ui"));
      fs.writeFileSync(path.join(root, "one", "ui", "Row.tsx"), "x");
      fs.mkdirSync(path.join(root, "one", "node_modules"), { recursive: true });
      fs.writeFileSync(path.join(root, "one", "node_modules", "dep.js"), "x");
      await waitFor(() => seen.length > 0);
      expect(seen).toEqual([["one"]]);

      fs.writeFileSync(path.join(root, "two", "app.ts"), "2");
      await waitFor(() => seen.length > 1);
      expect(seen[1]).toEqual(["two"]);
    } finally {
      await watcher.close();
    }
  });

  it("does not take a file directly under the root for an app, but does take a folder appearing", async () => {
    const seen: string[][] = [];
    const watcher = await watchApps((ids) => seen.push(ids), { root, debounceMs: 50 });
    try {
      fs.writeFileSync(path.join(root, "README.md"), "x");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(seen).toEqual([]);
      fs.mkdirSync(path.join(root, "fresh"));
      await waitFor(() => seen.length > 0);
      expect(seen).toEqual([["fresh"]]);
    } finally {
      await watcher.close();
    }
  });

  it("starts nothing after it is closed", async () => {
    put("one", { "app.ts": "1" });
    const seen: string[][] = [];
    const watcher = await watchApps((ids) => seen.push(ids), { root, debounceMs: 50 });
    fs.writeFileSync(path.join(root, "one", "app.ts"), "2");
    await watcher.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen).toEqual([]);
  });
});

async function waitFor(done: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!done()) {
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
