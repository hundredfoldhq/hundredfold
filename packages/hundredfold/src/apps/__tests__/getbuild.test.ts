import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropBuild, FAILED_BUILD_TTL_MS, getBuild } from "../build.js";
import { noteRead, pathsStamp, recordedStamp, type Reads } from "../stamp.js";
import { removeApp, writeApp, writeBeside } from "./app-fixtures.js";

const made: Array<{ root: string; id: string }> = [];
afterEach(() => {
  for (const app of made.splice(0)) {
    dropBuild(app.id);
    removeApp(app);
  }
});

const PAGE = `export default function Page() { return <div>page</div> }`;

function app(files: Record<string, string>) {
  const made1 = writeApp(`probe-${made.length}`, files);
  made.push(made1);
  return made1;
}

function gatewayOf(outcome: Awaited<ReturnType<typeof getBuild>>): string {
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.app.gateway;
}

describe("getBuild", () => {
  it("answers from the cache until a file changes", async () => {
    const target = app({ "app.tsx": `export const server = { async a() { return "one" } }\n${PAGE}` });
    const first = await getBuild(target);
    expect(await getBuild(target)).toBe(first);
    fs.writeFileSync(target.entry, `export const server = { async a() { return "two-two" } }\n${PAGE}`);
    expect(gatewayOf(await getBuild(target))).toContain("two-two");
  });

  it("rebuilds when a file the gateway half imports from outside the folder changes", async () => {
    const target = app({ "app.tsx": `import { out } from "../shared"\nexport const server = { async a() { return out } }\n${PAGE}` });
    const shared = writeBeside(target, "shared.ts", `export const out = "before"`);
    expect(gatewayOf(await getBuild(target))).toContain("before");
    fs.writeFileSync(shared, `export const out = "after-edit"`);
    expect(gatewayOf(await getBuild(target))).toContain("after-edit");
  });

  it("rebuilds when a file of the app's own node_modules changes", async () => {
    const target = app({
      "app.tsx": `import { tool } from "tool"\nexport const server = { async a() { return tool() } }\n${PAGE}`,
      "node_modules/tool/package.json": `{"name":"tool","main":"index.js"}`,
      "node_modules/tool/index.js": `exports.tool = () => "v1"`,
    });
    expect(gatewayOf(await getBuild(target))).toContain("v1");
    fs.writeFileSync(path.join(target.dir, "node_modules/tool/index.js"), `exports.tool = () => "v2-changed"`);
    expect(gatewayOf(await getBuild(target))).toContain("v2-changed");
  });

  it("rebuilds when a new file changes what an import resolves to", async () => {
    const target = app({
      "app.tsx": `import { v } from "./thing"\nexport const server = { async a() { return v } }\n${PAGE}`,
      "thing/index.ts": `export const v = "from-index"`,
    });
    expect(gatewayOf(await getBuild(target))).toContain("from-index");
    fs.writeFileSync(path.join(target.dir, "thing.ts"), `export const v = "from-file"`);
    expect(gatewayOf(await getBuild(target))).toContain("from-file");
  });

  it("keeps a failed build too, and rebuilds once the author fixes the file", async () => {
    const target = app({ "app.tsx": `export const server = make()\n${PAGE}` });
    const failed = await getBuild(target);
    expect(failed.ok).toBe(false);
    expect(await getBuild(target)).toBe(failed);
    fs.writeFileSync(target.entry, `export const server = { async a() { return 1 } }\n${PAGE}`);
    expect((await getBuild(target)).ok).toBe(true);
  });

  it("tries a failed build again once a broken file outside the folder is fixed", async () => {
    const target = app({ "app.tsx": `import { out } from "../lib/out"\nexport const server = { async a() { return out } }\n${PAGE}` });
    const out = writeBeside(target, "lib/out.ts", `export const out = (`);
    const failed = await getBuild(target);
    expect(failed.ok).toBe(false);
    expect(await getBuild(target)).toBe(failed);
    fs.writeFileSync(out, `export const out = "fixed-now"`);
    expect(gatewayOf(await getBuild(target))).toContain("fixed-now");
  });

  it("tries a failed build again once a missing file outside the folder appears", async () => {
    const target = app({ "app.tsx": `import { out } from "../lib/out"\nexport const server = { async a() { return out } }\n${PAGE}` });
    expect((await getBuild(target)).ok).toBe(false);
    writeBeside(target, "lib/out.ts", `export const out = "here-now"`);
    expect(gatewayOf(await getBuild(target))).toContain("here-now");
  });

  it("tries a failed build again once a broken server function outside the folder is fixed", async () => {
    const target = app({ "app.tsx": `import { out } from "../lib/out.server"\nexport const server = { out }\n${PAGE}` });
    const out = writeBeside(target, "lib/out.server.ts", `export const out = 1`);
    expect((await getBuild(target)).ok).toBe(false);
    fs.writeFileSync(out, `export const out = async () => "fixed-now"`);
    expect(gatewayOf(await getBuild(target))).toContain("fixed-now");
  });

  it("tries a failed build again a few seconds later, so a package installed above the app is found", async () => {
    const target = app({ "app.tsx": `import { tool } from "tool"\nexport const server = { async a() { return tool() } }\n${PAGE}` });
    const failed = await getBuild(target);
    expect(failed.ok).toBe(false);
    writeBeside(target, "node_modules/tool/package.json", `{"name":"tool","main":"index.js"}`);
    writeBeside(target, "node_modules/tool/index.js", `exports.tool = () => "installed-later"`);
    expect(await getBuild(target)).toBe(failed);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + FAILED_BUILD_TTL_MS);
    expect(gatewayOf(await getBuild(target))).toContain("installed-later");
    vi.restoreAllMocks();
  });
});

describe("the stamp of a file read from outside the app", () => {
  it("is the one from before the read, so an edit made during the build reads as a change", async () => {
    const target = app({ "app.ts": "" });
    const shared = writeBeside(target, "shared.ts", "before");
    const reads: Reads = new Map();
    await noteRead(reads, shared);
    fs.writeFileSync(shared, "edited while building");
    await noteRead(reads, shared);
    expect(await recordedStamp(reads)).not.toBe(await pathsStamp([shared]));
  });
});
