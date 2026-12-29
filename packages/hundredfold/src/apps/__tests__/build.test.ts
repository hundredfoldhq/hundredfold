import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { EOL } from "node:os";
import path from "node:path";
import * as acorn from "acorn";
import { buildApp, type BuiltApp } from "../build.js";
import { applyEdits } from "../cut.js";
import { readModule } from "../module-table.js";
import { AppLoadError } from "../load-error.js";
import { strip } from "../strip.js";
import { removeApp, writeApp, writeBeside } from "./app-fixtures.js";

const made: Array<{ root: string }> = [];
afterEach(() => {
  for (const app of made.splice(0)) removeApp(app);
});

async function build(files: Record<string, string>, beside: Record<string, string> = {}) {
  const app = writeApp("probe", files);
  made.push(app);
  for (const [name, text] of Object.entries(beside)) writeBeside(app, name, text);
  return buildApp(app);
}

async function builtOk(files: Record<string, string>, beside: Record<string, string> = {}): Promise<BuiltApp> {
  const outcome = await build(files, beside);
  if (!outcome.ok) throw new Error(`build failed: ${outcome.error}`);
  return outcome.app;
}

async function builtError(files: Record<string, string>, beside: Record<string, string> = {}): Promise<string> {
  const outcome = await build(files, beside);
  if (outcome.ok) throw new Error("expected the build to fail");
  return outcome.error;
}

/** A string no page may ever contain. */
const SECRET = "SERVER_ONLY_BODY_7f3a";
const PAGE = `export default function Page() { return <div>page</div> }`;

describe("the page keeps no server code", () => {
  it("replaces server functions with stubs that name them, and keeps the real bodies in the gateway half", async () => {
    const app = await builtOk({
      "app.tsx": `
        export const server = {
          async addStep(input: { title: string }) { return "${SECRET}" + input.title },
        }
        export default function Page() { return <button onClick={() => server.addStep({ title: "x" })}>go</button> }
      `,
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.browser).toContain("addStep");
    expect(app.browser).toContain("/api/apps/");
    expect(app.gateway).toContain(SECRET);
  });

  it("holds when the page itself calls a server function through the server object", async () => {
    const app = await builtOk({
      "app.tsx": `
        export const server = { async secret() { return "${SECRET}" } }
        export default function Page() { server.secret(); return <div /> }
      `,
    });
    expect(app.browser).not.toContain(SECRET);
  });

  it("gives an internal function no stub and no body, even when the page names the marked binding", async () => {
    const app = await builtOk({
      "app.tsx": `
        import { internal } from "@hundredfold/app"
        const done = internal(async () => "${SECRET}")
        export const server = { done, async open() { return 1 } }
        export default function Page() { return <button onClick={() => (server as any).done()}>x</button> }
      `,
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.browser).toContain('serverStubs(["open"])');
    expect(app.description.functions).toEqual([
      expect.objectContaining({ name: "done", internal: true }),
      expect.objectContaining({ name: "open", internal: false }),
    ]);
  });

  it("recognises internal through an alias and through a namespace import", async () => {
    const app = await builtOk({
      "app.tsx": `
        import { internal as mark } from "@hundredfold/app"
        import * as sdk from "@hundredfold/app"
        const a = mark(async () => "${SECRET}")
        const b = sdk.internal(async () => "${SECRET}")
        export const server = { a, b, async c() { return 1 } }
        ${PAGE}
      `,
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.description.functions.map((fn) => [fn.name, fn.internal])).toEqual([["a", true], ["b", true], ["c", false]]);
  });

  it("drops a top-level helper only server code used, and keeps the gateway's copy", async () => {
    const app = await builtOk({
      "app.tsx": `
        const helper = () => "${SECRET}"
        export const server = { async a() { return helper() } }
        ${PAGE}
      `,
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.gateway).toContain(SECRET);
  });

  it("keeps a server-only top-level call in both halves, which is the author's to place in a .server file", async () => {
    const app = await builtOk({
      "app.tsx": `
        const config = JSON.parse('{"marker":"${SECRET}"}')
        export const server = { async a() { return config } }
        ${PAGE}
      `,
    });
    // Esbuild cannot know the call is server-only. The documented rule is that such setup lives in a .server file.
    expect(app.browser).toContain(SECRET);
    expect(app.gateway).toContain(SECRET);
  });

  it("does not ship what only search, webhooks and background used", async () => {
    const app = await builtOk({
      "app.tsx": `
        const helper = () => "${SECRET}"
        export async function search() { return [helper()] }
        export const webhooks = { async hit() { return helper() } }
        export const background = { async start() { helper() } }
        ${PAGE}
      `,
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.gateway).toContain(SECRET);
  });

  it("strips TypeScript-only syntax before it reads anything", async () => {
    const app = await builtOk({
      "app.tsx": `
        interface Step { title: string }
        enum Kind { A, B }
        export const server = {
          async add(input: Step): Promise<Step[]> { return [input as Step] },
        } satisfies Record<string, (input: any) => unknown>
        export default function Page(): JSX.Element { return <div>{Kind.A}</div> }
      `,
    });
    expect(app.description.functions.map((fn) => fn.name)).toEqual(["add"]);
  });

  it("builds `export { x as default }` as the page, the same as `export default function`", async () => {
    const app = await builtOk({ "app.tsx": `function View() { return <div>view-marker</div> }\nexport { View as default }` });
    expect(app.browser).toContain("view-marker");
    expect(app.exports).toContain("default");
  });

  it("gives the gateway half no page, panel or commands", async () => {
    const app = await builtOk({
      "app.tsx": `
        export const server = { async a() { return 1 } }
        export const commands = [{ id: "x", title: "X", run: () => "COMMAND_BODY" }]
        export function Panel() { return <div>PANEL_BODY</div> }
        export default function Page() { return <div>PAGE_BODY</div> }
      `,
    });
    for (const body of ["COMMAND_BODY", "PANEL_BODY", "PAGE_BODY"]) {
      expect(app.gateway, body).not.toContain(body);
      expect(app.browser, body).toContain(body);
    }
  });
});

describe("removed exports", () => {
  const WITH_SETTINGS = (page: string) => `
    export const settings = { printerUrl: { type: "url", label: "Printer" } }
    export const server = { async a(_i: unknown, ctx: any) { return ctx.settings } }
    ${page}
  `;

  it("refuses a page that reads one: `settings` is the gateway's", async () => {
    const error = await builtError({ "app.tsx": WITH_SETTINGS(`export default function Page() { return <div>{JSON.stringify(settings)}</div> }`) });
    expect(error).toContain("settings");
    expect(error).toContain("gateway");
    expect(error).toContain("app.tsx");
  });

  it("builds when the page never reads it", async () => {
    const app = await builtOk({ "app.tsx": WITH_SETTINGS(PAGE) });
    expect(app.browser).not.toContain("removed:");
    expect(app.browser).not.toContain("printerUrl");
  });

  it("builds when a local of the same name shadows it", async () => {
    const app = await builtOk({ "app.tsx": WITH_SETTINGS(`export default function Page() { const settings = { a: 1 }; return <div>{settings.a}</div> }`) });
    expect(app.browser).not.toContain("removed:");
  });

  it.each(["skill", "search", "webhooks", "background"])("refuses a page that reads %s", async (name) => {
    const declaration = name === "skill" ? `export const skill = "text"` : name === "search" ? `export async function search() { return [] }` : `export const ${name} = { async start() {} }`;
    const error = await builtError({ "app.tsx": `${declaration}\nexport default function Page() { return <div>{String(${name})}</div> }` });
    expect(error).toContain(`\`${name}\``);
  });

  it("removes several from one export clause without breaking the rest", async () => {
    const app = await builtOk({
      "app.tsx": `
        const settings = { a: { type: "text", label: "A" } }
        const skill = "text"
        const search = async () => []
        const kept = 1
        export { settings, skill, kept, search }
        ${PAGE}
      `,
    });
    expect(app.exports).toEqual(expect.arrayContaining(["settings", "skill", "search", "kept"]));
    expect(app.browser).not.toContain("removed:");
    expect(app.browser).toContain("kept");
  });
});

describe("what the page may import", () => {
  it("refuses a .server file reached directly, with the chain", async () => {
    const error = await builtError({
      "app.tsx": `import { print } from "./printer.server"\nexport default function Page() { return <div>{print()}</div> }`,
      "printer.server.ts": `export function print() { return "${SECRET}" }`,
    });
    expect(error).toContain("app.tsx imports printer.server.ts");
    expect(error).toContain("gateway-only file");
    expect(error).not.toContain(SECRET);
  });

  it("refuses a .server file reached through two hops, naming every link", async () => {
    const error = await builtError({
      "app.tsx": `import { Row } from "./ui/Row"\nexport default function Page() { return <Row /> }`,
      "ui/Row.tsx": `import { label } from "../helpers"\nexport function Row() { return <div>{label()}</div> }`,
      "helpers.ts": `import { print } from "./printer.server"\nexport function label() { return print() }`,
      "printer.server.ts": `export function print() { return "${SECRET}" }`,
    });
    expect(error).toBe("app.tsx imports ui/Row.tsx imports helpers.ts imports printer.server.ts, which is a gateway-only file");
  });

  it("names the file that carries a .server file to the page when the entry imports it too, for gateway code", async () => {
    const error = await builtError({
      "app.tsx": `import { print } from "./printer.server"\nimport { Row } from "./ui/Row"\nexport const server = { async label() { return print() } }\nexport default function Page() { return <Row /> }`,
      "ui/Row.tsx": `import { print } from "../printer.server"\nexport function Row() { return <div>{print()}</div> }`,
      "printer.server.ts": `export function print() { return "${SECRET}" }`,
    });
    expect(error).toBe("app.tsx imports ui/Row.tsx imports printer.server.ts, which is a gateway-only file (app.tsx imports it directly too: only its gateway code may use it there)");
  });

  it("names the entry's own import as well when it is the entry that uses the file in the page", async () => {
    const error = await builtError({
      "app.tsx": `import { print } from "./printer.server"\nimport { clean, tidy } from "./helpers"\nexport const server = { async tidy() { return tidy() } }\nexport default function Page() { return <div>{clean(print())}</div> }`,
      "helpers.ts": `import { print } from "./printer.server"\nexport function clean(text: string) { return text.trim() }\nexport function tidy() { return print() }`,
      "printer.server.ts": `export function print() { return "${SECRET}" }`,
    });
    expect(error).toContain("app.tsx imports it directly too");
    expect(error).not.toContain(SECRET);
  });

  it("refuses a .server file reached by dynamic import()", async () => {
    const error = await builtError({
      "app.tsx": `export default function Page() { return <button onClick={() => import("./printer.server")}>x</button> }`,
      "printer.server.ts": `export function print() { return "${SECRET}" }`,
    });
    expect(error).toContain("printer.server.ts");
    expect(error).toContain("gateway-only");
  });

  it("refuses a node module the page uses, and a package that is not one of the three", async () => {
    const node = await builtError({ "app.tsx": `import fs from "node:fs"\nexport default function Page() { return <div>{String(fs.existsSync("/"))}</div> }` });
    expect(node).toContain("node:fs");
    expect(node).toContain("only the gateway");
    const pkg = await builtError({ "app.tsx": `import _ from "lodash"\nexport default function Page() { return <div>{_.identity("x")}</div> }` });
    expect(pkg).toContain("lodash");
    expect(pkg).toContain("@hundredfold/app");
  });

  it("loads an app whose server code imports node:fs and a .server file: neither is in the page", async () => {
    const app = await builtOk({
      "app.tsx": `
        import fs from "node:fs"
        import { print } from "./printer.server"
        export const server = { async has() { return fs.existsSync("/") && print() } }
        ${PAGE}
      `,
      "printer.server.ts": `import os from "node:os"\nexport function print() { return os.EOL + "${SECRET}" }`,
    });
    expect(app.browser).not.toContain("node:fs");
    expect(app.browser).not.toContain("printer.server");
    expect(app.browser).not.toContain(SECRET);
    expect(app.gateway).toContain(SECRET);
  });

  it("refuses a relative import that leaves the app folder", async () => {
    const error = await builtError({ "app.tsx": `import { x } from "../outside"\nexport default function Page() { return <div>{x}</div> }` });
    expect(error).toContain("outside");
  });
});

describe("exports that cannot be cut", () => {
  it("refuses a re-exported server, and one exported under another name or imported", async () => {
    const reexport = await builtError({ "app.tsx": `export { server } from "./impl"\n${PAGE}`, "impl.ts": `export const server = { async a() { return "${SECRET}" } }` });
    expect(reexport).toContain("`server`");
    const alias = await builtError({ "app.tsx": `const impl = { async a() { return 1 } }\nexport { impl as server }\n${PAGE}` });
    expect(alias).toContain("another name");
    const imported = await builtError({ "app.tsx": `import { server } from "./impl"\nexport { server }\n${PAGE}`, "impl.ts": `export const server = { async a() { return 1 } }` });
    expect(imported).toContain("imported");
  });

  it("refuses a gateway-only name that arrives through export *", async () => {
    const error = await builtError({ "app.tsx": `export * from "./impl"\n${PAGE}`, "impl.ts": `export const search = async () => "${SECRET}"` });
    expect(error).toContain("`search`");
    expect(error).toContain("export *");
  });

  it("allows export * of a file with no gateway-only names, and a helper file's own export called search", async () => {
    const app = await builtOk({
      "app.tsx": `export * from "./steps"\nimport { search } from "./finder"\nexport default function Page() { return <div>{search("a")}</div> }`,
      "steps.ts": `export const stepLabel = "label"`,
      "finder.ts": `export function search(q: string) { return "page-search-" + q }`,
    });
    expect(app.browser).toContain("page-search-");
  });

  it("refuses a re-exported page", async () => {
    const error = await builtError({ "app.tsx": `export { default } from "./view"`, "view.tsx": PAGE });
    expect(error).toContain("re-exported");
  });

  it("refuses a server that is not an object literal, and one with a spread", async () => {
    const call = await builtError({ "app.tsx": `const make = () => ({})\nexport const server = make()\n${PAGE}` });
    expect(call).toContain("object literal");
    const spread = await builtError({ "app.tsx": `const more = {}\nexport const server = { ...more, async a() { return 1 } }\n${PAGE}` });
    expect(spread).toContain("spread");
  });

  it("refuses a function name the command line reserves", async () => {
    const error = await builtError({ "app.tsx": `export const server = { async help() { return 1 } }\n${PAGE}` });
    expect(error).toContain("help");
  });

  it("points at the line and column the author wrote, not the stripped output", async () => {
    const error = await builtError({ "app.tsx": `// header\n\nexport const server = make()\n${PAGE}` });
    expect(error).toMatch(/^app\.tsx:\d+:\d+: /);
  });

  it("reports a syntax error with the file and position", async () => {
    expect(await builtError({ "app.tsx": `export default function Page( {` })).toMatch(/^app\.tsx:\d+:\d+: /);
  });

  it("refuses both a skill export and a SKILL.md", async () => {
    const error = await builtError({ "app.tsx": `export const skill = "a"\n${PAGE}`, "SKILL.md": "b" });
    expect(error).toContain("SKILL.md");
  });
});

describe("files the page bundles are judged on the output", () => {
  const DB = { "lib/db.server.ts": `export const db = "${SECRET}"`, "lib/ok.ts": `export const ok = 1` };
  const page = (load: string) => `export default function Page({ n }: { n: string }) { ${load}; return <div /> }`;

  it.each([
    ["a template-literal dynamic import", "import(`./lib/${n}`)"],
    ["a concatenated dynamic import", `import("./lib/" + n + ".ts")`],
    ["a template-literal require", "require(`./lib/${n}`)"],
  ])("refuses %s that would bundle a .server file by pattern", async (_name, load) => {
    const error = await builtError({ "app.tsx": page(load), ...DB });
    expect(error).toContain("db.server.ts");
    expect(error).toContain("gateway-only");
    expect(error).not.toContain(SECRET);
  });

  it("refuses a pattern that reaches a sibling app's folder", async () => {
    const error = await builtError({ "app.tsx": page("import(`../${n}/db.server.ts`)") }, { "other/db.server.ts": `export const db = "${SECRET}"` });
    expect(error).toMatch(/outside the app folder|gateway-only/);
    expect(error).not.toContain(SECRET);
  });

  it("refuses a pattern import even when every file it matches is harmless: the path is built at run time", async () => {
    expect(await builtError({ "app.tsx": page("import(`./lib/${n}`)"), "lib/ok.ts": "export const ok = 1" })).toContain("built at run time");
  });

  it("refuses import(name) and require(name) with a name only the page knows", async () => {
    expect(await builtError({ "app.tsx": page("import(n)") })).toContain("built at run time");
    expect(await builtError({ "app.tsx": page("require(n)") })).toContain("built at run time");
  });

  it("still allows a dynamic import written as a string", async () => {
    const app = await builtOk({ "app.tsx": page(`import("./lib/ok")`), "lib/ok.ts": "export const ok = 'lazy-marker'" });
    expect(app.browser).toContain("lazy-marker");
  });

  it("refuses a .server file of any extension, and a folder named .server", async () => {
    const json = await builtError({ "app.tsx": `import key from "./key.server.json"\nexport default function Page() { return <div>{key.k}</div> }`, "key.server.json": `{"k":"${SECRET}"}` });
    expect(json).toContain("key.server.json");
    expect(json).toContain("gateway-only");
    const folder = await builtError({ "app.tsx": `import { v } from "./lib.server/v"\nexport default function Page() { return <div>{v}</div> }`, "lib.server/v.ts": `export const v = "${SECRET}"` });
    expect(folder).toContain("gateway-only");
  });

  it("names the chain through the files that contributed, not through an import tree shaking dropped", async () => {
    const error = await builtError({
      "app.tsx": `import { dead } from "./dead"\nimport { Row } from "./ui/Row"\nconst unused = dead\nexport default function Page() { return <Row /> }`,
      "dead.ts": `import { print } from "./printer.server"\nexport const dead = () => print()`,
      "ui/Row.tsx": `import { label } from "../helpers"\nexport function Row() { return <div>{label()}</div> }`,
      "helpers.ts": `import { print } from "./printer.server"\nexport function label() { return print() }`,
      "printer.server.ts": `export function print() { return "${SECRET}" }`,
    });
    expect(error).toBe("app.tsx imports ui/Row.tsx imports helpers.ts imports printer.server.ts, which is a gateway-only file");
  });
});

describe("a file outside the app folder", () => {
  it("is refused when the page imports a real one", async () => {
    const error = await builtError({ "app.tsx": `import { x } from "../shared"\nexport default function Page() { return <div>{x}</div> }` }, { "shared.ts": `export const x = "${SECRET}"` });
    expect(error).toContain("shared.ts");
    expect(error).not.toContain(SECRET);
  });

  it("is refused through a symlink inside the folder", async () => {
    const app = writeApp("probe", { "app.tsx": `import { x } from "./link"\nexport default function Page() { return <div>{x}</div> }` });
    made.push(app);
    const outside = writeBeside(app, "elsewhere.ts", `export const x = "${SECRET}"`);
    fs.symlinkSync(outside, path.join(app.dir, "link.ts"));
    const outcome = await buildApp(app);
    expect(outcome.ok).toBe(false);
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
  });

  it("is allowed in the gateway half, which may import shared code, and never reaches the page", async () => {
    const app = await builtOk(
      { "app.tsx": `import { out } from "../shared"\nexport const server = { async a() { return out } }\n${PAGE}` },
      { "shared.ts": `export const out = "${SECRET}"` },
    );
    expect(app.gateway).toContain(SECRET);
    expect(app.browser).not.toContain(SECRET);
  });
});

describe("the declarations a server member names", () => {
  it("cuts an exported internal function the server object names", async () => {
    const app = await builtOk({
      "app.tsx": `
        import { internal } from "@hundredfold/app"
        export const done = internal(async () => "${SECRET}")
        export const server = { done, async open() { return 1 } }
        ${PAGE}
      `,
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.gateway).toContain(SECRET);
    expect(app.exports).toContain("done");
  });

  it("cuts an exported function declaration the server object names", async () => {
    const app = await builtOk({ "app.tsx": `export async function helper() { return "${SECRET}" }\nexport const server = { helper }\n${PAGE}` });
    expect(app.browser).not.toContain(SECRET);
    expect(app.browser).toContain('serverStubs(["helper"])');
  });

  it("refuses a page that calls the member directly instead of through the server object", async () => {
    const marked = await builtError({
      "app.tsx": `import { internal } from "@hundredfold/app"\nconst done = internal(async () => "${SECRET}")\nexport const server = { done }\nexport default function Page() { done(); return <div /> }`,
    });
    expect(marked).toContain("`done`");
    expect(marked).toContain("gateway");
    const plain = await builtError({ "app.tsx": `async function helper() { return "${SECRET}" }\nexport const server = { helper }\nexport default function Page() { helper(); return <div /> }` });
    expect(plain).toContain("`helper`");
  });

  it("refuses an internal function imported from a file the page may bundle", async () => {
    const error = await builtError({
      "app.tsx": `import { sweep } from "./jobs"\nexport const server = { sweep }\n${PAGE}`,
      "jobs.ts": `import { internal } from "@hundredfold/app"\nexport const sweep = internal(async () => "${SECRET}")`,
    });
    expect(error).toContain("server.sweep");
    expect(error).toContain(".server file");
  });

  it("reads an imported function from a .server file: internal stays internal, public gets a stub", async () => {
    const app = await builtOk({
      "app.tsx": `import { sweep, send } from "./jobs.server"\nexport const server = { sweep, send }\n${PAGE}`,
      "jobs.server.ts": `import { internal } from "@hundredfold/app"\nexport const sweep = internal(async () => "${SECRET}")\nexport async function send() { return "${SECRET}" }`,
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.browser).toContain('serverStubs(["send"])');
    expect(app.description.functions.map((fn) => [fn.name, fn.internal])).toEqual([["sweep", true], ["send", false]]);
  });

  it("refuses an imported member it cannot read, such as one from a package", async () => {
    expect(await builtError({ "app.tsx": `import { send } from "some-package"\nexport const server = { send }\n${PAGE}` })).toContain("server.send");
    expect(await builtError({ "app.tsx": `import { send } from "./jobs"\nexport const server = { send }\n${PAGE}`, "jobs.ts": `export const send = wrap(async () => "${SECRET}")` })).toContain("server.send");
  });
});

describe("writes to the server object", () => {
  it.each([
    ["let and a later assignment", `export let server = { async a() { return 1 } }\nserver = { async b() { return "${SECRET}" } }`],
    ["a member assigned later", `export const server = { async a() { return 1 } }\nserver.more = async () => "${SECRET}"`],
    ["a computed member assigned later", `export const server = { async a() { return 1 } }\nserver["more"] = async () => "${SECRET}"`],
    ["Object.assign", `export const server = { async a() { return 1 } }\nObject.assign(server, { async more() { return "${SECRET}" } })`],
    ["Object.defineProperty", `export const server = { async a() { return 1 } }\nObject.defineProperty(server, "more", { value: async () => "${SECRET}" })`],
    ["delete", `export const server = { async a() { return 1 } }\ndelete server.a`],
  ])("refuses %s", async (_name, code) => {
    const error = await builtError({ "app.tsx": `${code}\n${PAGE}` });
    expect(error).toContain("`server`");
  });
});

describe("several gateway-only names in one declaration", () => {
  it("removes both from one `export const a = ..., b = ...` and keeps a neighbour", async () => {
    const app = await builtOk({
      "app.tsx": `
        export const settings = { a: { type: "text", label: "A" } }, search = async () => "${SECRET}", kept = "kept-marker"
        export const skill = "text", webhooks = { async hit() { return "${SECRET}" } }
        ${PAGE}
      `,
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.browser).toContain("kept-marker");
    expect(app.exports).toEqual(expect.arrayContaining(["settings", "search", "kept", "skill", "webhooks"]));
  });

  it("removes the page's names from the gateway half of one declaration, and keeps the other export", async () => {
    const app = await builtOk({
      "app.tsx": `
        export const server = { async a() { return "gateway-marker" } }
        export const Panel = () => <div>PANEL_BODY</div>, commands = [{ id: "x", title: "X", run: () => "COMMAND_BODY" }], other = "other-marker"
        ${PAGE}
      `,
    });
    expect(app.gateway).not.toContain("PANEL_BODY");
    expect(app.gateway).not.toContain("COMMAND_BODY");
    expect(app.gateway).toContain("other-marker");
    expect(app.gateway).toMatch(/export\s*\{[^}]*other/);
  });

  it("refuses a gateway-only name declared inside a destructuring pattern, which would take its neighbour with it", async () => {
    const error = await builtError({ "app.tsx": `const { search, keep } = { search: async () => "${SECRET}", keep: 1 }\nexport { search }\nexport default function Page() { return <div>{keep}</div> }` });
    expect(error).toContain("destructuring");
    expect(error).toContain("`search`");
  });
});

describe("what cannot be written as a literal", () => {
  it("refuses a bigint or a regular expression where a literal is read, and does not throw", async () => {
    for (const value of ["10n", "/re/g"]) {
      const error = await builtError({ "app.tsx": `export const settings = { a: { type: "text", label: "A", default: ${value} } }\n${PAGE}` });
      expect(error).toContain("literal");
    }
  });
});

describe("where an error is reported", () => {
  it("does not point at the spliced text for a failure the bundler finds in the entry", async () => {
    const error = await builtError({ "app.tsx": `import { a } from "./nope"\nexport const server = { async x() { return a } }\n${PAGE}` });
    expect(error).toMatch(/^app\.tsx: /);
    expect(error).not.toMatch(/app\.tsx:\d+:\d+/);
  });
});

describe("exports a name cannot be cut from", () => {
  it("refuses a gateway-only name exported under another name, re-exported, or imported", async () => {
    expect(await builtError({ "app.tsx": `const impl = { async hit() { return "${SECRET}" } }\nexport { impl as webhooks }\n${PAGE}` })).toContain("another name");
    expect(await builtError({ "app.tsx": `export { search } from "./x"\n${PAGE}`, "x.ts": `export const search = async () => "${SECRET}"` })).toContain("imported");
    expect(await builtError({ "app.tsx": `import { background } from "./x"\nexport { background }\n${PAGE}`, "x.ts": `export const background = { async start() { return "${SECRET}" } }` })).toContain("imported");
    expect(await builtError({ "app.tsx": `const impl = async () => "${SECRET}"\nexport { impl as search }\n${PAGE}` })).toContain("another name");
  });

  it("refuses export * from a file written with .js that is a .ts file", async () => {
    const error = await builtError({ "app.tsx": `export * from "./lib.js"\n${PAGE}`, "lib.ts": `export const server = { async a() { return "${SECRET}" } }` });
    expect(error).toContain("`server`");
  });

  it("refuses export * from a file that is not there", async () => {
    expect(await builtError({ "app.tsx": `export * from "./missing"\n${PAGE}` })).toContain("./missing");
  });
});

describe("`server` sharing a declaration with a name that is cut", () => {
  it("replaces it when the two texts are the same length, where a mixed-up edit would still parse", async () => {
    const names = Array.from({ length: 13 }, (_, i) => `f${i}`);
    const app = await builtOk({
      "app.tsx": `import { ${names.join(", ")} } from "./h.server"\nexport const settings = { a: { type: "string" } }, server = { ${names.join(", ")}, async s() { return "${SECRET}" } }\n${PAGE}`,
      "h.server.ts": names.map((name) => `export async function ${name}() { return "${SECRET}" }`).join("\n"),
    });
    expect(app.browser).not.toContain(SECRET);
    expect(app.browser).toContain(`serverStubs([${[...names, "s"].map((name) => `"${name}"`).join(", ")}])`);
    expect(app.gateway).toContain(SECRET);
  });

  it.each([
    ["first", `server = SERVER, settings = SETTINGS, kept = KEPT`],
    ["in the middle", `settings = SETTINGS, server = SERVER, search = SEARCH, kept = KEPT`],
    ["last", `kept = KEPT, settings = SETTINGS, search = SEARCH, server = SERVER`],
    ["before a run that goes", `kept = KEPT, server = SERVER, settings = SETTINGS, search = SEARCH`],
  ])("replaces it when it is written %s, and keeps the neighbour", async (_name, declarators) => {
    const code = declarators
      .replace("SERVER", `{ async a() { return "${SECRET}" } }`)
      .replace("SETTINGS", `{ a: { type: "text", label: "${SECRET}" } }`)
      .replace("SEARCH", `async () => "${SECRET}"`)
      .replace("KEPT", `"kept-marker"`);
    const app = await builtOk({ "app.tsx": `export const ${code}\nexport default function Page() { return <button onClick={() => server.a()}>{kept}</button> }` });
    expect(app.browser).not.toContain(SECRET);
    expect(app.browser).toContain('serverStubs(["a"])');
    expect(app.browser).toContain("kept-marker");
    expect(app.gateway).toContain(SECRET);
  });
});

describe("the body behind internal(name)", () => {
  it.each([
    ["an inline mark", `server = { x: internal(impl) }`],
    ["a marked declaration", `server = { x: done }`],
    ["a second name", `server = { x: again }`],
  ])("is cut for %s: a page that calls it fails the load", async (_name, server) => {
    const source = (page: string) => `
      import { internal } from "@hundredfold/app"
      const impl = async () => "${SECRET}"
      const done = internal(impl)
      const again = done
      export const ${server}
      ${page}
    `;
    const error = await builtError({ "app.tsx": source(`export default function Page() { impl(); return <div /> }`) });
    expect(error).toContain("`impl`");
    expect(error).toContain("gateway");
    const app = await builtOk({ "app.tsx": source(PAGE) });
    expect(app.browser).not.toContain(SECRET);
    expect(app.browser).toContain("serverStubs([])");
    expect(app.gateway).toContain(SECRET);
    expect(app.description.functions).toEqual([expect.objectContaining({ name: "x", internal: true })]);
  });

  it("is refused when internal() is not given a function or the name of one, since its body could be anywhere", async () => {
    const error = await builtError({ "app.tsx": `import { internal } from "@hundredfold/app"\nconst impl = async () => "${SECRET}"\nexport const server = { x: internal(true ? impl : impl) }\n${PAGE}` });
    expect(error).toContain("server.x");
  });

  it("does not follow a name round in a circle", async () => {
    expect(await builtError({ "app.tsx": `const a = b, b = a\nexport const server = { a }\n${PAGE}` })).toContain("server.a");
  });
});

describe("a specifier that several files could answer", () => {
  const MARKED = `import { internal } from "@hundredfold/app"\nexport const sweep = internal(async () => "${SECRET}")`;

  it("reads a member from the file esbuild bundles, so an internal function gets no public stub", async () => {
    const app = await builtOk({
      "app.tsx": `import { sweep } from "./h.server"\nexport const server = { sweep }\n${PAGE}`,
      "h.server.ts": `export const sweep = async () => 1`,
      "h.server.tsx": MARKED,
    });
    expect(app.gateway).toContain(SECRET);
    expect(app.description.functions).toEqual([expect.objectContaining({ name: "sweep", internal: true })]);
    expect(app.browser).toContain("serverStubs([])");
    expect(app.browser).not.toContain(SECRET);
  });

  it("judges export * by the file esbuild bundles", async () => {
    const error = await builtError({ "app.tsx": `export * from "./lib"\n${PAGE}`, "lib.ts": `export const fine = 1`, "lib.tsx": `export const server = { async a() { return "${SECRET}" } }` });
    expect(error).toContain("`server` arrives through `export * from \"./lib\"`");
  });

  it("follows export * through a second file, and through an absolute path", async () => {
    const lib = `export const server = { async a() { return "${SECRET}" } }`;
    expect(await builtError({ "app.tsx": `export * from "./one"\n${PAGE}`, "one.ts": `export * from "./two"`, "two.ts": lib })).toContain("`server` arrives");
    const app = writeApp("probe", { "app.tsx": "", "lib.ts": lib });
    made.push(app);
    fs.writeFileSync(app.entry, `export * from ${JSON.stringify(path.join(app.dir, "lib"))}\n${PAGE}`);
    const outcome = await buildApp(app);
    expect(outcome.ok ? "loaded" : outcome.error).toContain("`server` arrives");
  });

  it("refuses a removed export whose place another file's would take once the entry's own is cut", async () => {
    const error = await builtError({ "app.tsx": `export const settings = { a: { type: "text", label: "A" } }\nexport * from "./lib"\n${PAGE}`, "lib.ts": `export const settings = "${SECRET}"` });
    expect(error).toContain("`settings` arrives");
  });
});

describe("a server function from another file", () => {
  it("is refused from a file the page may import, public or internal", async () => {
    const error = await builtError({
      "app.tsx": `import { sweep } from "./h"\nexport const server = { sweep }\nexport default function Page() { sweep(); return <div /> }`,
      "h.ts": `export async function sweep() { return "${SECRET}" }`,
    });
    expect(error).toContain("server.sweep");
    expect(error).toContain(".server file");
  });

  it("is refused inside internal() too", async () => {
    const error = await builtError({
      "app.tsx": `import { internal } from "@hundredfold/app"\nimport { impl } from "./h"\nexport const server = { x: internal(impl) }\n${PAGE}`,
      "h.ts": `export const impl = async () => "${SECRET}"`,
    });
    expect(error).toContain("server.x");
    expect(error).toContain(".server file");
  });
});

describe("a file that imports the entry back", () => {
  it.each(["../app", "../app.tsx", "../app?again"])("gets the stubs through %s, not the entry as written on disk", async (specifier) => {
    const app = await builtOk({
      "app.tsx": `import { Row } from "./ui/Row"\nexport const server = { async a() { return "${SECRET}" } }\nexport default function Page() { return <Row /> }`,
      "ui/Row.tsx": `import { server } from "${specifier}"\nexport function Row() { return <button onClick={() => server.a()}>row-marker</button> }`,
    });
    expect(app.browser).toContain("row-marker");
    expect(app.browser).toContain('serverStubs(["a"])');
    expect(app.browser).not.toContain(SECRET);
  });

  it("holds when package.json maps the entry to another file for browsers", async () => {
    const app = await builtOk({
      "app.tsx": `export const server = { async a() { return 1 } }\n${PAGE}`,
      "other.tsx": `export const server = { async a() { return "${SECRET}" } }\n${PAGE}`,
      "package.json": `{"browser":{"./app.tsx":"./other.tsx"}}`,
    });
    expect(app.browser).not.toContain(SECRET);
  });
});

describe("an app under a folder named .server", () => {
  it("still loads its own files, and still refuses its .server ones", async () => {
    const app = writeApp("probe", {});
    made.push(app);
    const dir = path.join(app.root, "box.server", "probe");
    const entry = path.join(dir, "app.tsx");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "row.tsx"), `export const Row = () => <div>row-marker</div>`);
    fs.writeFileSync(path.join(dir, "db.server.ts"), `export const db = "${SECRET}"`);
    fs.writeFileSync(entry, `import { Row } from "./row"\nexport default function Page() { return <Row /> }`);
    const good = await buildApp({ id: "probe", dir, entry });
    expect(good.ok ? good.app.browser : good.error).toContain("row-marker");
    fs.writeFileSync(entry, `import { db } from "./db.server"\nexport default function Page() { return <div>{db}</div> }`);
    const bad = await buildApp({ id: "probe", dir, entry });
    expect(bad.ok ? "loaded" : bad.error).toContain("gateway-only");
  });
});

describe("the functions the other gateway exports name", () => {
  const cases: Array<[string, string]> = [
    ["webhooks", `export const webhooks = { impl }`],
    ["background", `export const background = { start: impl, stop() {} }`],
    ["a background declared under another name", `const task = { start: impl, stop() {} }\nexport const background = task`],
    ["search", `export const search = impl`],
  ];

  it.each(cases)("are cut for %s, exported or not", async (_name, code) => {
    const app = await builtOk({ "app.tsx": `export async function impl() { return "${SECRET}" }\n${code}\n${PAGE}` });
    expect(app.browser).not.toContain(SECRET);
    expect(app.gateway).toContain(SECRET);
  });

  it.each(cases)("fail the load when the page calls one of %s", async (_name, code) => {
    const error = await builtError({ "app.tsx": `async function impl() { return "${SECRET}" }\n${code}\nexport default function Page() { impl(); return <div /> }` });
    expect(error).toContain("`impl`");
  });

  it.each(["{ impl: h }", "{ a: [{ impl: h }] = [{}] }"])("are cut when the pattern %s has a key of the same name", async (pattern) => {
    const app = await builtOk({ "app.tsx": `export async function impl() { return "${SECRET}" }\nexport const webhooks = { impl }\nconst ${pattern} = {} as any\n${PAGE}` });
    expect(app.browser).not.toContain(SECRET);
    expect(app.gateway).toContain(SECRET);
  });

  it("fail the load when a pattern in top-level code takes one as a default", async () => {
    const error = await builtError({ "app.tsx": `async function impl() { return "${SECRET}" }\nexport const webhooks = { impl }\nexport const { limit = impl } = {} as any\n${PAGE}` });
    expect(error).toContain("`impl`");
  });

  it("are cut when a bare var repeats the declaration", async () => {
    const outcome = await build({ "app.jsx": `export var impl = async () => "${SECRET}"\nvar impl\nexport const webhooks = { impl }\n${PAGE}` });
    expect(JSON.stringify(outcome.ok ? outcome.app.browser : outcome)).not.toContain(SECRET);
  });

  it("leaves a plain value they share with the page alone", async () => {
    const app = await builtOk({ "app.tsx": `const every = "shared-marker"\nexport const background = { every, async start() {} }\nexport default function Page() { return <div>{every}</div> }` });
    expect(app.browser).toContain("shared-marker");
  });
});

describe("a destructuring pattern beside the gateway exports", () => {
  it.each([
    ["a key named like a settings export", `export const settings = { a: { type: "text", label: "A" } }\nconst { settings: s } = { settings: 1 }`],
    ["a key named like a server function", `async function helper() { return "${SECRET}" }\nexport const server = { helper }\nconst { helper: other } = { helper: 1 }`],
  ])("does not take the name of %s for a declaration", async (_name, code) => {
    const app = await builtOk({ "app.tsx": `${code}\n${PAGE}` });
    expect(app.browser).not.toContain(SECRET);
  });
});

describe("applyEdits", () => {
  it("refuses edits that overlap, and applies ones that only touch", async () => {
    const stripped = await strip("const a = 1, b = 2;", "app.js");
    expect(() => applyEdits(stripped, [{ start: 0, end: 12, text: "x" }, { start: 6, end: 8, text: "y" }])).toThrow(AppLoadError);
    expect(applyEdits(stripped, [{ start: 6, end: 11, text: "z = 3" }, { start: 6, end: 6, text: "/**/" }, { start: 0, end: 6, text: "let " }])).toMatch(/^let \/\*\*\/z = 3, b = 2;/);
  });
});

describe("the gateway half as a module", () => {
  /** What `server.a()` answers in a plain Node process: the test runner's own loader supplies a `require` of its own. The
   *  file is written away from the app, since the worker need not load it from there. */
  function answer(app: BuiltApp): unknown {
    const holder = writeApp("loaded", { "gateway.mjs": app.gateway, "run.mjs": `import { server } from "./gateway.mjs"\nprocess.stdout.write(JSON.stringify(await server.a()))` });
    made.push(holder);
    return JSON.parse(execFileSync(process.execPath, [path.join(holder.dir, "run.mjs")], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }));
  }

  it("runs a CommonJS package that requires a Node module", async () => {
    const app = await builtOk({
      "app.tsx": `import { sep } from "tool"\nexport const server = { async a() { return sep } }\n${PAGE}`,
      "node_modules/tool/index.js": `exports.sep = require("path").sep`,
    });
    expect(answer(app)).toBe(path.sep);
  });

  it("runs a .server file that makes its own require", async () => {
    const app = await builtOk({
      "app.tsx": `import { eol } from "./os.server"\nexport const server = { async a() { return eol() } }\n${PAGE}`,
      "os.server.ts": `import { createRequire } from "node:module"\nconst require = createRequire(import.meta.url)\nexport const eol = () => require("os").EOL`,
    });
    expect(answer(app)).toBe(EOL);
  });
});

describe("a name the other gateway exports cannot follow to a function", () => {
  const assigned = `export var hit; hit = async () => "${SECRET}"`;

  it.each([
    ["webhooks", `${assigned}\nexport const webhooks = { hit }`],
    ["background", `${assigned}\nexport const background = { start: hit }`],
    ["search", `${assigned}\nexport const search = hit`],
    ["webhooks through a second name", `let hit; hit = async () => "${SECRET}"\nconst hooks = { hit }\nexport const webhooks = hooks`],
    ["webhooks from another file", `import { hit } from "./jobs"\nexport const webhooks = { hit }`],
    ["webhooks made by a call", `const make = () => async () => "${SECRET}"\nexport const webhooks = { hit: make() }`],
    ["webhooks from a spread", `const more = { async hit() { return "${SECRET}" } }\nexport const webhooks = { ...more }`],
  ])("fails the load for %s", async (_name, code) => {
    const outcome = await build({ "app.jsx": `${code}\n${PAGE}`, "jobs.js": assigned });
    expect(outcome.ok).toBe(false);
  });

  it("loads a function of another file of the app", async () => {
    const app = await builtOk({ "app.tsx": `import { hit } from "./jobs"\nexport const webhooks = { hit }\n${PAGE}`, "jobs.ts": `export async function hit() { return "${SECRET}" }` });
    expect(app.browser).not.toContain(SECRET);
    expect(app.gateway).toContain(SECRET);
  });
});

describe("a rest element", () => {
  it("declares the names it gathers, in an object and in an array pattern", () => {
    const table = readModule(acorn.parse("const { a, ...b } = x; const [c, ...d] = y", { ecmaVersion: "latest", sourceType: "module" }));
    expect([...table.bindings.keys()]).toEqual(["a", "b", "c", "d"]);
  });
});
