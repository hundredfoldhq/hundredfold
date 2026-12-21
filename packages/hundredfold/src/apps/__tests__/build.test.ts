import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildApp, type BuiltApp } from "../build.js";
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

  it("refuses export * from a file it cannot find", async () => {
    expect(await builtError({ "app.tsx": `export * from "./missing"\n${PAGE}` })).toContain("cannot find");
  });
});
