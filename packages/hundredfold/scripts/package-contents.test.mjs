import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { collectClosure, generate, isNotShipped, isPermissive } from "./third-party-notices.mjs";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(packageRoot, "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));

const LEGAL_FILES = ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"];

test("the published files list names the licence, notice and third-party notices", () => {
  for (const file of LEGAL_FILES) assert.ok(manifest.files.includes(file), `package.json files is missing ${file}`);
});

test("the packaged LICENSE and NOTICE are the repository's own", () => {
  for (const file of ["LICENSE", "NOTICE"]) {
    assert.equal(
      fs.readFileSync(path.join(packageRoot, file), "utf8"),
      fs.readFileSync(path.join(repoRoot, file), "utf8"),
      `packages/hundredfold/${file} differs from the root ${file}; copy the root file over it`,
    );
  }
});

test("THIRD-PARTY-NOTICES.md matches a fresh scan of the web build's dependencies", () => {
  assert.equal(
    fs.readFileSync(path.join(packageRoot, "THIRD-PARTY-NOTICES.md"), "utf8"),
    generate(repoRoot),
    "THIRD-PARTY-NOTICES.md is out of date; run `pnpm notices:generate` in packages/hundredfold",
  );
});

test("the notices carry the fonts' OFL texts and the bundled UI libraries' licences", () => {
  const notices = fs.readFileSync(path.join(packageRoot, "THIRD-PARTY-NOTICES.md"), "utf8");
  assert.match(notices, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(notices, /^- react@/m);
  assert.match(notices, /^- workbox-core@/m);
});

test("npm pack would publish the licence, the notices and the software team", () => {
  const result = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: packageRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  assert.equal(result.status, 0, result.stderr);
  const [{ files }] = JSON.parse(result.stdout);
  const packed = new Set(files.map((entry) => entry.path));
  for (const file of [...LEGAL_FILES, "package.json"]) assert.ok(packed.has(file), `npm pack omits ${file}`);
  for (const team of fs.readdirSync(path.join(packageRoot, "teams"))) assert.ok(packed.has(`teams/${team}/team.json`), `npm pack omits the starter team ${team}`);
});

test("a copyleft licence is not on the permissive list", () => {
  assert.equal(isPermissive("MIT"), true);
  assert.equal(isPermissive("(MIT OR GPL-3.0)"), true);
  assert.equal(isPermissive("GPL-3.0"), false);
  assert.equal(isPermissive("MIT AND LGPL-2.1"), false);
  assert.equal(isPermissive("UNKNOWN"), false);
});

/** An installed package tree on disk: `{ name: manifest }`, each under `<root>/node_modules/<name>`. */
function install(root, packages) {
  for (const [name, manifest] of Object.entries(packages)) {
    const dir = path.join(root, "node_modules", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", license: "MIT", ...manifest }));
  }
}

test("the scan leaves out the native canvas family, and any package that declares an os or a cpu", () => {
  for (const name of ["@napi-rs/canvas", "@napi-rs/canvas-linux-x64-gnu", "@napi-rs/canvas-win32-x64-msvc", "@napi-rs/canvas-darwin-arm64"]) {
    assert.equal(isNotShipped({ name }), true, name);
  }
  assert.equal(isNotShipped({ name: "some-binary", os: ["linux"] }), true);
  assert.equal(isNotShipped({ name: "some-binary", cpu: ["arm64"] }), true);
  assert.equal(isNotShipped({ name: "@napi-rs/other" }), false);
  assert.equal(isNotShipped({ name: "canvas-confetti", os: [], cpu: [] }), false);
  assert.equal(isNotShipped({ name: "pdfjs-dist" }), false);
});

test("the closure is the same with the platform packages absent as with them present", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notices-closure-"));
  try {
    const shared = {
      "lib-a": { dependencies: { "lib-b": "1.0.0" } },
      "lib-b": {},
      "pdf-like": { dependencies: { "lib-a": "1.0.0" }, optionalDependencies: { "@napi-rs/canvas": "1.0.0", "native-only-here": "1.0.0" } },
    };
    const platform = {
      "@napi-rs/canvas": { optionalDependencies: { "@napi-rs/canvas-linux-x64-gnu": "1.0.0", "@napi-rs/canvas-win32-x64-msvc": "1.0.0" } },
      "@napi-rs/canvas-linux-x64-gnu": { os: ["linux"], cpu: ["x64"] },
      "@napi-rs/canvas-win32-x64-msvc": { os: ["win32"], cpu: ["x64"] },
      "native-only-here": { os: ["linux"] },
    };
    const names = (dir) => collectClosure([{ dir: path.join(dir, "node_modules", "pdf-like") }]).map(({ manifest }) => manifest.name).sort();
    const present = path.join(root, "present");
    install(present, { ...shared, ...platform });
    const absent = path.join(root, "absent");
    install(absent, shared);
    assert.deepEqual(names(present), ["lib-a", "lib-b", "pdf-like"]);
    assert.deepEqual(names(absent), names(present));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a dependency linked to a directory of this repository is our own code", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notices-linked-"));
  try {
    install(root, { app: { dependencies: { theme: "1.0.0" } } });
    const ours = path.join(root, "src", "theme");
    fs.mkdirSync(ours, { recursive: true });
    fs.writeFileSync(path.join(ours, "package.json"), JSON.stringify({ name: "ours", version: "1.0.0" }));
    fs.symlinkSync(ours, path.join(root, "node_modules", "theme"), "junction");
    const names = collectClosure([{ dir: path.join(root, "node_modules", "app") }]).map(({ manifest }) => manifest.name);
    assert.deepEqual(names, ["app"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
