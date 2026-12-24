import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../build.js";
import { removeApp, writeApp, writeBeside } from "./app-fixtures.js";

/** Which `shared.*` handles load: the ones the gateway can describe, one per key (contract §2). */

const made: Array<{ root: string }> = [];
afterEach(() => {
  for (const app of made.splice(0)) removeApp(app);
});

const SDK = `import { shared } from "@hundredfold/app"\n`;
const PAGE = `export default function Page() { return <div /> }\n`;

async function build(files: Record<string, string>, beside: Record<string, string> = {}) {
  const app = writeApp("probe", files);
  made.push(app);
  for (const [name, text] of Object.entries(beside)) writeBeside(app, name, text);
  return buildApp(app);
}

const errorOf = async (files: Record<string, string>, beside?: Record<string, string>) => {
  const outcome = await build(files, beside);
  if (outcome.ok) throw new Error("expected the build to fail");
  return outcome.error;
};

describe("two handles with one key", () => {
  it("are a load error naming the file, the key and both", async () => {
    await expect(errorOf({ "app.ts": `${SDK}export const steps = shared.list("steps")\nexport const again = shared.list("steps")\n` }))
      .resolves.toBe('app.ts:3:21: the shared data key "steps" is declared twice, as `steps` and `again`');
  });

  it("are not one handle exported under two names", async () => {
    const outcome = await build({ "app.ts": `${SDK}const list = shared.list("steps")\nexport { list as steps, list as again }\n` });
    expect(outcome.ok && outcome.app.description.shared).toEqual([{ export: "again", key: "steps", kind: "list" }]);
  });
});

describe("a handle the description would leave out", () => {
  it.each([
    ["not exported", `const steps = shared.list("steps")\nexport const server = { async a() { return steps.all() } }\n`, 'shared.list("steps")'],
    ["made inside a function", `export const server = { async a() { return shared.value("v", 1).get() } }\n`, 'shared.value("v")'],
    ["inside another value", `export const all = { steps: shared.list("steps") }\n`, 'shared.list("steps")'],
  ])("is a load error when %s", async (_name, body, written) => {
    const error = await errorOf({ "app.ts": `${SDK}${body}` });
    expect(error).toMatch(/^app\.ts:\d+:\d+: /);
    expect(error).toContain(`${written} is not exported`);
  });

  it("is a load error in another file, naming it, whichever half uses it", async () => {
    const data = `${SDK}export const steps = shared.list("steps")\n`;
    for (const entry of [
      `import { steps } from "./data"\nexport const server = { async a() { return steps.all() } }\n${PAGE}`,
      `export { steps } from "./data"\n${PAGE}`,
      `import { steps } from "./data"\nexport default function Page() { return <div>{steps.all().length}</div> }\n`,
    ]) {
      const error = await errorOf({ "app.tsx": entry, "data.ts": data });
      expect(error).toContain('data.ts:2:');
      expect(error).toContain('shared.list("steps") is declared outside the entry file');
      expect(error).toContain("app.tsx");
    }
  });

  it("is a load error in a .server file, a namespace import or a file beside the app", async () => {
    await expect(errorOf({ "app.ts": `import { a } from "./data.server"\nexport const server = { a }\n`, "data.server.ts": `import * as sdk from "@hundredfold/app"\nexport const a = async () => sdk.shared.map("m").entries()\n` }))
      .resolves.toContain('data.server.ts:2:');
    await expect(errorOf({ "app.ts": `import { steps } from "../common"\nexport const server = { async a() { return steps.all() } }\n` }, { "common.ts": `${SDK}export const steps = shared.list("steps")\n` }))
      .resolves.toContain('common.ts:2:');
  });

  it.each(["value", "list", "map"])("is a load error for a %s whose key is a name, in the entry or another file", async (kind) => {
    const made = `const KEY = "k"\nconst x = shared.${kind}(KEY, 1)\n`;
    const inEntry = await errorOf({ "app.ts": `${SDK}${made}export const server = { async a() { return typeof x } }\n` });
    expect(inEntry).toMatch(/^app\.ts:3:\d+: /);
    expect(inEntry).toContain(`shared.${kind}(KEY) is not exported`);
    const elsewhere = await errorOf({ "app.ts": `import { x } from "./other"\nexport const server = { async a() { return typeof x } }\n`, "other.ts": `${SDK}export ${made.replace("\n", "\nexport ")}` });
    expect(elsewhere).toContain("other.ts:3:");
    expect(elsewhere).toContain(`shared.${kind}(KEY) is declared outside the entry file`);
  });

  it("leaves alone what only looks like one", async () => {
    const outcome = await build({
      "app.tsx": `${SDK}import { Rows } from "./rows"\nexport const steps = shared.list("steps")\nexport default function Page() { return <Rows shared={[1]} /> }\n`,
      "rows.tsx": `${SDK}const row = (n: number) => n
export function Rows({ shared }: { shared: number[] }) { return <div>{shared.map(row)}{shared.map((n) => n)}</div> }
export function local() { const shared = [1]; return shared.map(row) }
export function each(all: number[][]) { for (const shared of all) shared.map(row) }
export function caught() { try { return 1 } catch (shared) { return (shared as number[]).map(row) } }
export const uses = typeof shared
`,
    });
    expect(outcome.ok ? "" : outcome.error).toBe("");
  });
});
