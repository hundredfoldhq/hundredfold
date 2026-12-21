import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { lintFiles, type LintOptions } from "../../src/apps/check-tools.js";
import plugin from "../lint/index.js";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "app-lint-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/**
 * Each rule has a fixture folder of its own with a `bad/` and a `good/` app. A line that must be reported ends in
 * `// bad`; the rule has to report exactly those lines of the bad app and nothing in the good one.
 */
type Fixture = { bad: Record<string, string>; good: Record<string, string>; options?: LintOptions };

const BAD = "// bad";

const IMPORTS = "import { internal, shared } from '@hundredfold/app'\n";

const FIXTURES: Record<string, Fixture> = {
  "shared-key-literal": {
    bad: {
      "app.tsx": `${IMPORTS}const key = 'steps'
export const a = shared.list(key) ${BAD}
export const b = shared.map(\`freezer-\${key}\`) ${BAD}
export const c = shared.value() ${BAD}
`,
    },
    good: {
      "app.tsx": `${IMPORTS}export const a = shared.list<{ title: string }>('steps')
export const b = shared.map(\`freezer\`)
export const c = shared.value('session', { startedAt: null })
`,
      // Another file's own variable, called `shared`, is not the SDK's.
      "ui/Badges.tsx": `import { Badge } from '@hundredfold/app'
export function Badges({ items }: { items: string[] }) {
  const shared = items.filter(Boolean)
  return <>{shared.map((item) => <Badge key={item}>{item}</Badge>)}</>
}
`,
    },
  },
  "shared-key-unique": {
    bad: {
      "app.tsx": `import { shared as data } from '@hundredfold/app'
export const a = data.list('steps')
export const b = data.map('freezer')
export const c = data.value('steps', 0) ${BAD}
`,
    },
    good: {
      "app.tsx": `${IMPORTS}export const a = shared.list('steps')
export const b = shared.map('freezer')
export const c = shared.value('session', 0)
`,
    },
  },
  "server-shape": {
    bad: {
      "app.tsx": `${IMPORTS}const rest = {}
export const server = {
  one(input: string, ctx: unknown, extra: unknown) {}, ${BAD}
  two: (...args: unknown[]) => 1, ${BAD}
  three: internal((a: 1, b: 2, c: 3) => 1), ${BAD}
  four: 5, ${BAD}
  ...rest, ${BAD}
  get five() { return 1 }, ${BAD}
}
`,
      "other.ts": `export const server = makeServer() ${BAD}
`,
    },
    good: {
      "app.tsx": `${IMPORTS}function named() {}
export const server = {
  none() { return 1 },
  one(input: { id: string }) { return input.id },
  two: async (input: { id: string }, ctx: unknown) => ctx,
  tick: internal(async () => 1),
  named,
  async method({ id }: { id: string }, ctx: unknown) { return [id, ctx] },
}
`,
    },
  },
  "timer-function-exists": {
    bad: {
      "app.tsx": `${IMPORTS}export const server = {
  async start(input: { id: string }, ctx: any) {
    await ctx.timers.at(Date.now(), 'stepDon', input) ${BAD}
    await ctx.timers.after(1000, 'nope', input) ${BAD}
    await ctx.sessions.start({ prompt: 'x', callback: 'swapReday' }) ${BAD}
  },
  stepDone: internal(async () => 1),
}
`,
    },
    good: {
      "app.tsx": `${IMPORTS}export const server = {
  async start(input: { id: string }, ctx: any, name = 'dynamic') {
    await ctx.timers.at(Date.now(), 'stepDone', input)
    await ctx.timers.after(1000, name, input)
    await ctx.timers.cancel('key')
    await ctx.sessions.start({ prompt: 'x', callback: 'stepDone' })
    await ctx.sessions.start({ prompt: 'x' })
  },
  stepDone: internal(async () => 1),
}
`,
      // A file with no `server` of its own is judged by the names `check` gives every rule.
      "helper.ts": "export async function arm(ctx: any) { await ctx.timers.after(1, 'stepDone') }\n",
    },
    options: { functions: ["start", "stepDone"] },
  },
  "no-server-import": {
    bad: {
      "app.tsx": `import { reachable } from './printer.server' ${BAD}
export default function Page() { return <div>{String(reachable)}</div> }
`,
      "ui/Row.tsx": `import { reachable } from '../printer.server' ${BAD}
export const unused = 1
`,
      "ui/Lazy.tsx": `export const load = () => import('../printer.server.ts') ${BAD}
`,
      "ui/Again.ts": `export { reachable } from '../printer.server' ${BAD}
`,
      "printer.server.ts": "export const reachable = () => true\n",
    },
    good: {
      "app.tsx": `import { reachable } from './printer.server'
import type { State } from './printer.server'
import { label } from './ui/label'
export const background = { async start() { return reachable() } }
export default function Page(props: { state: State }) { return <div>{label(props.state)}</div> }
`,
      "ui/label.ts": `import type { State } from '../printer.server'
import { type State as Again } from '../printer.server'
export const again = (state: Again) => state
export const label = (state: State) => String(state)
`,
      "printer.server.ts": `import { other } from './other.server'
export type State = boolean
export const reachable = () => other
`,
      "other.server.ts": "export const other = true\n",
    },
  },
  "no-gateway-fetch": {
    options: { gatewayPort: 4321 },
    bad: {
      "app.tsx": `export async function load(id: string) {
  await fetch('/api/apps') ${BAD}
  await fetch('/api/apps/labels/call/startStep') ${BAD}
  await fetch('/api/apps/labels/assets/../call/startStep') ${BAD}
  await fetch('/api/apps/labels/assets/%2e%2e/call/startStep') ${BAD}
  await fetch('/api/apps/labels/assets/a%2f..%2fb') ${BAD}
  await fetch(\`/api/apps/\${id}/assets/x.json\`) ${BAD}
  await fetch(\`/api/apps/\${id}/call/x\`) ${BAD}
  await fetch('/api/' + id) ${BAD}
  await fetch('http://localhost:4321/api/sessions') ${BAD}
  await window.fetch('/api/config') ${BAD}
  await fetch(\`\${location.origin}/api/todos\`) ${BAD}
  new WebSocket('/api/apps/x/shared') ${BAD}
  new EventSource('/api/events') ${BAD}
}
`,
    },
    good: {
      "app.tsx": `export async function load(printer: string, id: string) {
  await fetch(printer)
  await fetch(\`\${printer}/api/status\`)
  await fetch('https://example.com/api/v1/recipes')
  await fetch('http://localhost:8123/api/states')
  await fetch('http://127.0.0.1:9000/api/x')
  await fetch('/assets/list.json')
  await fetch('/api/apps/labels/assets/labels.json')
  await fetch(\`/api/apps/labels/assets/\${id}.json\`)
  await fetch('/api/apps/labels/assets/dir/a..b.json')
  await fetch(\`/files/\${id}\`)
  new WebSocket('wss://example.com/api/feed')
}
`,
    },
  },
  "no-internal-in-browser": {
    bad: {
      "app.tsx": `${IMPORTS}export const server = {
  async run(_input: {}, ctx: any) { return server.stepDone({ id: 'a' }, ctx) },
  stepDone: internal(async (_input: { id: string }, _ctx: any) => 1),
}
export const commands = [{ id: 'x', title: 'X', run: () => server.stepDone({ id: 'a' }) }] ${BAD}
export default function Page() {
  return <button onClick={() => server.stepDone({ id: 'a' })}>x</button> ${BAD}
}
export function Panel() {
  return <button onClick={() => server.stepDone({ id: 'a' })}>x</button> ${BAD}
}
`,
      "ui/Row.tsx": `import { server } from '../app'
export const run = () => server.stepDone({ id: 'a' }) ${BAD}
`,
    },
    good: {
      "app.tsx": `${IMPORTS}export const server = {
  async run(_input: {}, ctx: any) { return ctx.server.stepDone({ id: 'a' }) },
  async start(input: { id: string }) { return input },
  stepDone: internal(async (_input: { id: string }, _ctx: any) => 1),
}
export const commands = [{ id: 'x', title: 'X', run: () => server.start({ id: 'a' }) }]
export default function Page() { return <button onClick={() => server.start({ id: 'a' })}>x</button> }
`,
    },
    options: { functions: ["run", "start", "stepDone"], internal: ["stepDone"] },
  },
  "server-call-needs-ctx": {
    options: { functions: ["one", "two", "three"] },
    bad: {
      "app.tsx": `export const server = {
  async one(input: { id: string }) { return input.id },
  async two(input: { id: string }) { return server.one(input) }, ${BAD}
}
export async function search() { return server.one({ id: 'a' }) } ${BAD}
export const webhooks = { async hook() { return server.one({ id: 'a' }) } } ${BAD}
export default function Page() { return <div /> }
`,
      "gateway.server.ts": `import { server } from './app'
export const again = () => server.one({ id: 'a' }) ${BAD}
`,
    },
    good: {
      "app.tsx": `export const server = {
  async one(input: { id: string }) { return input.id },
  async two(input: { id: string }, ctx: any) { return server.one(input, ctx) },
  async three(input: { id: string }, ctx: any) { return ctx.server.one(input) },
}
export const commands = [{ id: 'x', title: 'X', run: () => server.one({ id: 'a' }) }]
export default function Page() { return <button onClick={() => server.one({ id: 'a' })}>x</button> }
`,
      // A Node server is called `server` too, and so is a variable of a server function's own.
      "printer.server.ts": `import { createServer } from 'node:http'
const server = createServer()
server.listen(8080)
export const stop = () => server.close()
`,
      "local.server.ts": `export async function again(input: { id: string }) {
  const server = { one: (value: { id: string }) => value }
  return server.one(input)
}
`,
    },
  },
  "no-top-level-effects": {
    bad: {
      "app.tsx": `${IMPORTS}console.log('loaded') ${BAD}
const config = JSON.parse('{}') ${BAD}
export const a = shared.list('steps')
export default function Page() { return <div>{String(config)}</div> }
export const later = [1, 2].map((n) => n * 2) ${BAD}
`,
      "ui/Row.tsx": `const table = Object.fromEntries([]) ${BAD}
export const Row = () => <div>{String(table)}</div>
`,
      // Not React's: an author's own \`memo\`, a factory from another package, a React call that does run something, and a
      // call nested in the arguments of an allowed factory.
      "ui/Own.tsx": `import React, { createContext } from 'react'
import { memo as other } from 'lodash'
function memo<T>(value: T) { return value }
declare function loadConfig(): string
export const One = memo(() => <i />) ${BAD}
export const Two = other(() => <i />) ${BAD}
export const Three = createContext(loadConfig()) ${BAD}
export const Four = React.createElement('i') ${BAD}
`,
    },
    good: {
      "app.tsx": `import { internal, shared as data } from '@hundredfold/app'
export const a = data.list('steps')
export const b = data.value('session', { startedAt: null })
import * as sdk from '@hundredfold/app'
export const viaNamespace = sdk.shared.list('more')
export const server = {
  async run() { console.log('called'); return JSON.parse('{}') },
  tick: internal(async () => { setTimeout(() => {}, 1) }),
}
export const commands = [{ id: 'x', title: 'X', run: () => console.log('palette') }]
export default function Page() { return <div>{[1, 2].map((n) => <i key={n} />)}</div> }
`,
      // React's pure factories, by name, by alias and through a default, a namespace or the SDK's own `React`.
      "ui/Badge.tsx": `import React, { createContext, forwardRef, lazy as lazily, memo } from 'react'
import * as R from 'react'
import { React as SdkReact } from '@hundredfold/app'
export const Units = createContext('minutes')
export const Badge = memo(function Badge({ label }: { label: string }) { return <i>{label}</i> })
export const Field = forwardRef<HTMLInputElement>((_props, ref) => <input ref={ref} />)
export const Chart = lazily(() => import('./Chart'))
export const A = React.memo(() => <i />)
export const B = R.forwardRef(() => <i />)
export const C = SdkReact.lazy(() => import('./Chart'))
`,
      "printer.server.ts": `import { connect } from 'node:net'
const client = connect({ port: 9100 })
client.on('error', () => {})
export const open = () => client
`,
    },
  },
};

async function problemsOf(rule: string, files: Record<string, string>, options: LintOptions | ((dir: string) => LintOptions) = {}) {
  const dir = fs.mkdtempSync(path.join(scratch, "case-"));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const result = await lintFiles(dir, typeof options === "function" ? options(dir) : options);
  if ("skipped" in result) throw new Error(`lint was skipped: ${result.skipped}`);
  return result.problems.filter((problem) => problem.rule === `hundredfold-app/${rule}`);
}

const marked = (files: Record<string, string>) =>
  Object.entries(files)
    .flatMap(([name, text]) => text.split("\n").flatMap((line, index) => (line.trimEnd().endsWith(BAD) ? [`${name}:${index + 1}`] : [])))
    .sort();

describe("hundredfold-app lint rules", { timeout: 60_000 }, () => {
  it("has a fixture for every rule the plugin ships, and ships a rule for every fixture", () => {
    expect(Object.keys(FIXTURES).sort()).toEqual(Object.keys(plugin.rules).sort());
  });

  for (const [rule, { bad, good, options }] of Object.entries(FIXTURES)) {
    it(`${rule} fires on a bad app, on the marked lines only`, async () => {
      const found = await problemsOf(rule, bad, options);
      expect(marked(bad).length).toBeGreaterThan(0);
      expect(found.map((problem) => `${problem.file}:${problem.line}`).sort()).toEqual(marked(bad));
      expect(found.every((problem) => problem.message.length > 0)).toBe(true);
    });

    it(`${rule} stays quiet on a good app`, async () => {
      expect(await problemsOf(rule, good, options)).toEqual([]);
    });
  }

  it("judges a file by the names `check` passes, and by its own `server` when none are passed", async () => {
    const source = "export async function arm(ctx: any) { await ctx.timers.after(1, 'stepDone') }\n";
    expect(await problemsOf("timer-function-exists", { "helper.ts": source })).toEqual([]);
    expect(await problemsOf("timer-function-exists", { "helper.ts": source }, { functions: ["other"] })).toHaveLength(1);
  });

  it("judges a snippet with no SDK import by the SDK's own names, and a file that imports others by what it imports", async () => {
    const snippet = "const key = 'a'\nexport const a = shared.list(key)\n";
    expect(await problemsOf("shared-key-literal", { "app.tsx": snippet })).toHaveLength(1);
    expect(await problemsOf("shared-key-literal", { "app.tsx": `import { Badge } from '@hundredfold/app'\nexport const B = Badge\n${snippet}` })).toEqual([]);
  });

  it("reports a shared data key used in two files of the app, once, in the later file", async () => {
    const files = {
      "app.tsx": "import { shared } from '@hundredfold/app'\nexport const a = shared.list('steps')\nexport const b = shared.value('own', 0)\n",
      "data.ts": "import { shared } from '@hundredfold/app'\nexport const c = shared.map('steps')\n",
      "z-late.ts": "import * as sdk from '@hundredfold/app'\nexport const d = sdk.shared.value('steps', 0)\nexport const e = sdk.shared.list('only-here')\n",
      "ui/View.tsx": "import { shared as data } from '@hundredfold/app'\nconst unexported = data.list('only-here')\nexport const View = () => <i />\n",
    };
    const entry = (dir: string) => ({ entry: path.join(dir, "app.tsx") });
    const found = await problemsOf("shared-key-unique", files, entry);
    expect(found.map((problem) => `${problem.file}:${problem.line} ${problem.message}`).sort()).toEqual([
      'data.ts:2 shared data key "steps" is already used in app.tsx',
      'z-late.ts:2 shared data key "steps" is already used in app.tsx',
      'z-late.ts:3 shared data key "only-here" is already used in ui/View.tsx',
    ]);
    // Without the entry, one file is all it can see.
    expect(await problemsOf("shared-key-unique", files)).toEqual([]);
  });

  it("takes the entry from its option, so a nested app.tsx is a browser file", async () => {
    const files = { "app.tsx": "export const server = {}\n", "ui/app.tsx": "import { x } from '../a.server'\nexport const y = x\n", "a.server.ts": "export const x = 1\n" };
    // Told by the basename alone, the nested file is a second entry, where only the page's own exports count.
    expect(await problemsOf("no-server-import", files)).toEqual([]);
    expect(await problemsOf("no-server-import", files, (dir) => ({ entry: path.join(dir, "app.tsx") }))).toEqual([
      expect.objectContaining({ file: "ui/app.tsx", line: 1 }),
    ]);
  });
});
