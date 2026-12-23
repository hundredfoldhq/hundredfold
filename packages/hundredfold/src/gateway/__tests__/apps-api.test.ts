import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { appsDir, configPath, events, home, install, savedConfig, startGateway, TOKEN, writeConfig, type Reply } from "./apps-api-harness.js";

/** The app routes of contract §9 and who may use each (research R10), through the gateway's own request handler. */

interface SpawnedChild {
  on: () => SpawnedChild;
  unref: () => void;
}

const spawned = vi.hoisted(() => vi.fn<(bin: string, args: string[]) => SpawnedChild>());

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: spawned };
});

const SECRET_BODY = "SERVER_ONLY_BODY_91c4";

const APP = `
import { internal } from "@hundredfold/app"
export const meta = { name: "Pantry", version: "1.2.0", icon: "clock" }
export const settings = {
  printerPin: { type: "secret", label: "Printer pin" },
  copies: { type: "number", label: "Copies", default: 1, min: 1, max: 9 },
  printerUrl: { type: "url", label: "Printer" },
  loud: { type: "boolean", label: "Loud" },
}
export const skill = "Keeps the pantry."
export const commands = [{ id: "list", title: "List", run: () => 1 }]
export const server = {
  /** Who is asking. */
  async whoami(_input: {}, ctx) { return { caller: ctx.caller, pin: ctx.settings.printerPin ?? null, note: "${SECRET_BODY}" } },
  async echo(input: { title: string }) { return input },
  async boom() { throw new Error("shelf is empty") },
  async keep(_input: {}, ctx) { await ctx.storage.set("k", 1); return ctx.app.dataDir },
  sweep: internal(async () => 1),
  async chosen(_input: {}, ctx) { const { printerPin, ...rest } = ctx.settings; return rest },
}
export default function Page() { return <button onClick={() => server.whoami({})}>who</button> }
`;

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24"/></svg>`;

let gateway: Awaited<ReturnType<typeof startGateway>>;
let session: Record<string, string>;
const unidentified = { authorization: `Bearer ${TOKEN}`, "x-hundredfold-tool-call": "hundredfold-mcp" };
const anonymous = {};

const get = (url: string, headers?: Record<string, string>) => gateway.request("GET", url, { headers });
const post = (url: string, body: unknown = {}, headers?: Record<string, string>) => gateway.request("POST", url, { headers, body });
const put = (url: string, body: unknown, headers?: Record<string, string>) => gateway.request("PUT", url, { headers, body });
const remove = (url: string, headers?: Record<string, string>) => gateway.request("DELETE", url, { headers });
const enable = (id: string, enabled = true) => post(`/api/apps/${id}/enabled`, { enabled });

beforeAll(async () => {
  gateway = await startGateway();
  const registry = await import("../../sessions/registry.js");
  const { ensureSessionCapability } = await import("../../mcp/identity.js");
  const id = registry.createSession({ engine: "codex", source: "web", sourceRef: "apps-api" }).id;
  session = { authorization: `Bearer ${TOKEN}`, "x-hundredfold-tool-call": "hundredfold-mcp", "x-hundredfold-caller-session": id, "x-hundredfold-session-capability": ensureSessionCapability(id)! };
});

afterAll(async () => {
  await gateway.close();
});

beforeEach(async () => {
  writeConfig();
  gateway.reload();
  await gateway.runtime.reconcile();
  spawned.mockReset();
  spawned.mockImplementation(() => ({ on: () => spawned.mock.results[0]!.value as SpawnedChild, unref: () => {} }));
  events.length = 0;
  install("pantry", { "app.tsx": APP, "icon.svg": ICON, "assets/label.png": "png-bytes", "assets/.env": "KEY=1", "assets/server.pem": "key" });
});

describe("the list and one app", () => {
  it("describes an app as the contract's rows, without internal functions", async () => {
    await enable("pantry");
    const { body } = await get("/api/apps");
    expect(body).toEqual([
      {
        id: "pantry",
        name: "Pantry",
        version: "1.2.0",
        enabled: true,
        status: "ok",
        warnings: [],
        build: expect.any(String),
        icon: { svg: true, name: "clock" },
        hasPage: true,
        hasPanel: false,
        commands: [{ id: "list", title: "List" }],
        functions: [{ name: "whoami", help: "Who is asking.", input: "{}" }, { name: "echo", input: "{ title: string }" }, { name: "boom" }, { name: "keep", input: "{}" }, { name: "chosen", input: "{}" }],
        webhooks: [],
        background: null,
        hasSettings: true,
      },
    ]);
    const detail = (await get("/api/apps/pantry")).body;
    expect(Object.keys(detail).filter((key) => !(key in body[0]))).toEqual(["skill", "exports", "shared"]);
    expect(detail).toMatchObject({ skill: "Keeps the pantry.", shared: [] });
    expect(detail.exports).toContain("server");
  });

  it("shows a disabled app and a broken one with its reason", async () => {
    install("broken", { "app.ts": "export const server = { help: async () => 1 }" });
    const rows = (await get("/api/apps")).body;
    expect(rows.map((row: any) => [row.id, row.status])).toEqual([["broken", "error"], ["pantry", "disabled"]]);
    expect(rows[0].error).toContain('a function called "help"');
    fs.rmSync(path.join(appsDir, "broken"), { recursive: true });
  });
});

describe("calling", () => {
  beforeEach(async () => {
    await enable("pantry");
  });

  it("passes the declared caller and session to the function", async () => {
    const cli = await post("/api/apps/pantry/call/whoami", {}, { authorization: `Bearer ${TOKEN}`, "x-hundredfold-caller-kind": "cli", "x-hundredfold-session-id": "s-42" });
    expect(cli.body.result.caller).toEqual({ kind: "cli", sessionId: "s-42" });
    const page = await post("/api/apps/pantry/call/whoami", {}, { authorization: `Bearer ${TOKEN}`, "x-hundredfold-caller-kind": "page" });
    expect(page.body.result.caller).toEqual({ kind: "page" });
    const other = await post("/api/apps/pantry/call/whoami", {}, { authorization: `Bearer ${TOKEN}`, "x-hundredfold-caller-kind": "timer" });
    expect(other.body.result.caller).toEqual({ kind: "http" });
  });

  it("names the app, the function and the reason when it throws", async () => {
    const reply = await post("/api/apps/pantry/call/boom");
    expect([reply.status, reply.body]).toEqual([500, { error: { app: "pantry", fn: "boom", code: "failed", message: "shelf is empty" } }]);
  });

  it("answers an internal function as it does an unknown one", async () => {
    const [internal, unknown] = [await post("/api/apps/pantry/call/sweep"), await post("/api/apps/pantry/call/nothing")];
    expect([internal.status, unknown.status]).toEqual([404, 404]);
    expect(internal.text.replaceAll("sweep", "x")).toBe(unknown.text.replaceAll("nothing", "x"));
  });

  it("answers a disabled app as it does one that is not installed", async () => {
    await enable("pantry", false);
    for (const url of ["call/echo", "client.js"]) {
      const method = url === "client.js" ? get : (target: string) => post(target);
      const [disabled, unknown] = [await method(`/api/apps/pantry/${url}`), await method(`/api/apps/ghost/${url}`)];
      expect([disabled.status, unknown.status]).toEqual([404, 404]);
      expect(disabled.text.replaceAll("pantry", "x")).toBe(unknown.text.replaceAll("ghost", "x"));
    }
  });
});

describe("the files of an app", () => {
  beforeEach(async () => {
    await enable("pantry");
  });

  it("serves the browser half without any server body, cacheable by its build", async () => {
    const { build } = (await get("/api/apps/pantry")).body;
    const reply = await get(`/api/apps/pantry/client.js?build=${build}`);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")).toContain("text/javascript");
    expect(reply.headers.get("cache-control")).toContain("immutable");
    expect(reply.text).not.toContain(SECRET_BODY);
    expect(reply.text).toContain("whoami");
    expect((await get("/api/apps/pantry/client.js?build=old")).headers.get("cache-control")).toBe("no-store");
  });

  it("serves the icon inert, and not one past 16 KB, which the row warns of", async () => {
    const reply = await get("/api/apps/pantry/icon.svg");
    expect([reply.status, reply.text]).toEqual([200, ICON]);
    expect(reply.headers.get("content-type")).toBe("image/svg+xml");
    expect(reply.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
    install("pantry", { "icon.svg": `<svg>${" ".repeat(17 * 1024)}</svg>` });
    expect((await get("/api/apps/pantry/icon.svg")).status).toBe(404);
    expect((await get("/api/apps/pantry")).body.warnings).toEqual(["icon.svg is larger than 16 KB and is not shown"]);
  });

  const TOO_COMPLEX = 'icon.svg is not shown: it has a DOCTYPE or entity, more than 8 <use> elements or more than 16 url() references';
  const drawing = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${inner}</svg>`;

  it.each([
    ["a DOCTYPE", `<!DOCTYPE svg>${drawing("")}`],
    ["an entity", `<!entity a "b">${drawing("")}`],
    ["9 use elements", drawing('<use href="#a"/>'.repeat(9))],
    ["9 prefixed use elements", drawing('<s:use\nhref="#a"/>'.repeat(9))],
    ["17 url() references", drawing('<rect fill="url(#a)"/>'.repeat(16) + '<rect mask="URL (#a)"/>')],
  ])("serves no icon that could be slow to draw (%s), and the row says why", async (_what, icon) => {
    install("pantry", { "icon.svg": icon });
    expect((await get("/api/apps/pantry/icon.svg")).status).toBe(404);
    const { body } = await get("/api/apps/pantry");
    expect([body.icon.svg, body.warnings]).toEqual([false, [TOO_COMPLEX]]);
  });

  it("serves an icon at the limits", async () => {
    const icon = drawing('<use href="#a"/>'.repeat(8) + '<rect fill="url(#a)"/>'.repeat(16) + "<user/>");
    install("pantry", { "icon.svg": icon });
    expect((await get("/api/apps/pantry/icon.svg")).text).toBe(icon);
    expect((await get("/api/apps/pantry")).body.warnings).toEqual([]);
  });

  it("serves the assets of an app that is itself called assets", async () => {
    install("assets", { "app.tsx": APP, "assets/label.png": "png-bytes" });
    await enable("assets");
    expect((await get("/api/apps/assets/assets/label.png")).text).toBe("png-bytes");
  });

  it("serves assets of known kinds and nothing else of the app", async () => {
    const asset = await get("/api/apps/pantry/assets/label.png");
    expect([asset.status, asset.headers.get("content-type"), asset.text]).toEqual([200, "image/png", "png-bytes"]);
    for (const url of ["assets/.env", "assets/server.pem", "assets/..%2Fapp.tsx", "assets/%2e%2e/app.tsx", "assets/missing.png", "app.tsx"]) {
      expect([url, (await get(`/api/apps/pantry/${url}`)).status]).toEqual([url, 404]);
    }
  });
});

describe("settings", () => {
  beforeEach(async () => {
    writeConfig({ enabled: ["pantry"], settings: { pantry: { printerPin: "4417", copies: 2 } } });
    gateway.reload();
    await gateway.runtime.reconcile();
  });

  it("never returns a secret, from the settings route or from the config document", async () => {
    const settings = await get("/api/apps/pantry/settings");
    expect(settings.body.values).toEqual({ printerPin: { set: true }, copies: 2 });
    expect(Object.keys(settings.body.schema)).toEqual(["printerPin", "copies", "printerUrl", "loud"]);
    const document = await get("/api/config");
    expect(document.body.apps).toEqual({ enabled: ["pantry"] });
    for (const reply of [settings, document]) expect(reply.text).not.toContain("4417");
  });

  it("keeps apps.settings as stored when the config document is saved back whole", async () => {
    const before = savedConfig().apps.settings;
    const document = (await get("/api/config")).body;
    expect((await put("/api/config", document)).status).toBe(200);
    expect(savedConfig().apps.settings).toEqual(before);
  });

  it("saves what is given, keeps a secret left out, and hands the code the stored value", async () => {
    const saved = await put("/api/apps/pantry/settings", { values: { copies: 3, loud: true } });
    expect([saved.status, saved.body.values]).toEqual([200, { printerPin: { set: true }, copies: 3, loud: true }]);
    expect(savedConfig().apps.settings).toEqual({ pantry: { printerPin: "4417", copies: 3, loud: true } });
    expect((await post("/api/apps/pantry/call/whoami")).body.result.pin).toBe("4417");
  });

  it("never shows any part of a secret that only looks like a reference", async () => {
    for (const pin of ["$ecretPassw0rd", "${a}b}", "$PANTRY_PIN"]) {
      expect((await put("/api/apps/pantry/settings", { values: { printerPin: pin } })).status).toBe(200);
      expect((await get("/api/apps/pantry/settings")).body.values.printerPin).toEqual({ set: true });
      expect((await post("/api/apps/pantry/call/whoami", {})).body.result.pin).toBe(pin);
    }
  });

  it("reads a secret written as an environment reference", async () => {
    process.env.PANTRY_PIN = "8802";
    const saved = await put("/api/apps/pantry/settings", { values: { printerPin: "${PANTRY_PIN}" } });
    expect(saved.body.values.printerPin).toEqual({ set: true, envRef: "PANTRY_PIN" });
    expect((await post("/api/apps/pantry/call/whoami")).body.result.pin).toBe("8802");
    delete process.env.PANTRY_PIN;
  });

  describe("written as environment references", () => {
    const references = { copies: "${PANTRY_COPIES}", printerUrl: "${PANTRY_URL}", loud: "${PANTRY_LOUD}" };
    const chosen = async () => (await post("/api/apps/pantry/call/chosen")).body.result;
    afterEach(() => vi.unstubAllEnvs());

    it("saves them for every type, shows them as written, and hands the code values of the declared type", async () => {
      vi.stubEnv("PANTRY_COPIES", "4");
      vi.stubEnv("PANTRY_URL", "http://printer.test/");
      vi.stubEnv("PANTRY_LOUD", "false");
      const saved = await put("/api/apps/pantry/settings", { values: references });
      expect([saved.status, saved.body.values]).toEqual([200, { printerPin: { set: true }, ...references }]);
      expect(savedConfig().apps.settings).toEqual({ pantry: { printerPin: "4417", ...references } });
      expect(await chosen()).toEqual({ copies: 4, printerUrl: "http://printer.test/", loud: false });
    });

    it("leaves out a variable that is unset or does not fit its setting", async () => {
      vi.stubEnv("PANTRY_COPIES", "12");
      vi.stubEnv("PANTRY_LOUD", "constructor");
      expect((await put("/api/apps/pantry/settings", { values: references })).status).toBe(200);
      expect(await chosen()).toEqual({});
    });
  });

  describe("with an unquoted date in config.yaml", () => {
    beforeEach(() => {
      fs.writeFileSync(configPath, fs.readFileSync(configPath, "utf-8").replace(/portalName: .*/, "$&\n  opened: 2023-06-01").replace("copies: 2", "copies: 2\n      printerUrl: 2026-01-05"));
      gateway.reload();
    });

    it.each([
      ["a switch", () => enable("pantry", false)],
      ["a settings save", () => put("/api/apps/pantry/settings", { values: { copies: 3 } })],
      ["a save of the config document", () => put("/api/config", { portal: { portalName: "Pantry COO" } })],
    ])("leaves it as its text after %s", async (_, save) => {
      expect((await save()).status).toBeLessThan(300);
      expect(fs.readFileSync(configPath, "utf-8")).toMatch(/opened: '?2023-06-01'?\n/);
    });

    it("serves the same document after a switch as before it, but for the apps", async () => {
      const { apps: _before, ...before } = (await get("/api/config")).body;
      expect((await enable("pantry", false)).status).toBe(200);
      const { apps, ...after } = (await get("/api/config")).body;
      expect(apps).toEqual({ disabled: ["pantry"], enabled: [] });
      expect(before.portal.opened).toBe("2023-06-01");
      expect(after).toEqual(before);
    });

    it("shows the form and the app's code the same text", async () => {
      expect((await get("/api/apps/pantry/settings")).body.values.printerUrl).toBe("2026-01-05");
      expect((await post("/api/apps/pantry/call/chosen")).body.result.printerUrl).toBe("2026-01-05");
    });
  });

  it("refuses a save that would leave a config the gateway cannot load, and writes nothing", async () => {
    const document = (await import("js-yaml")).default;
    const config = document.load(fs.readFileSync(configPath, "utf-8")) as { engines: Record<string, unknown> };
    config.engines.opencode = { accounts: { work: { provider: "work", base: "opencode-go", keyEnv: "OC_WORK_KEY" } } };
    fs.writeFileSync(configPath, document.dump(config));
    gateway.reload();
    const before = fs.readFileSync(configPath, "utf-8");
    const reply = await put("/api/apps/pantry/settings", { values: { copies: "${OC_WORK_KEY}" } });
    expect([reply.status, reply.body.error]).toEqual([400, expect.stringContaining("OC_WORK_KEY is expanded elsewhere in config.yaml")]);
    expect(fs.readFileSync(configPath, "utf-8")).toBe(before);
    expect((await put("/api/apps/pantry/settings", { values: { copies: 3 } })).status).toBe(200);
  });

  it.each([
    ["copies", "three"],
    ["copies", 12],
    ["printerUrl", "not a url"],
    ["loud", "yes"],
    ["colour", "red"],
  ])("refuses %s = %j with its key, and stores nothing", async (key, value) => {
    const reply = await put("/api/apps/pantry/settings", { values: { [key]: value } });
    expect([reply.status, reply.body.key]).toEqual([400, key]);
    expect(savedConfig().apps.settings).toEqual({ pantry: { printerPin: "4417", copies: 2 } });
  });
});

/** The headers of a session bound to a scoped department. */
async function scopedSession(): Promise<Record<string, string>> {
  const fixtures = await import("./department-fixtures.js");
  fixtures.writeDepartmentFile("side-project", "name: side-project\nscope: scoped\n");
  fixtures.writeEmployeeFile("side-project", "side-dev");
  const { refreshOrg } = await import("../org-registry.js");
  const { loadConfig } = await import("../../shared/config.js");
  refreshOrg(loadConfig());
  const { createSession } = await import("../../sessions/registry.js");
  const { ensureSessionCapability } = await import("../../mcp/identity.js");
  const { id } = createSession({ engine: "codex", source: "web", sourceRef: "apps-api-scoped", employee: "side-dev" });
  return { ...session, "x-hundredfold-caller-session": id, "x-hundredfold-session-capability": ensureSessionCapability(id)! };
}

describe("who may use a route", () => {
  const reads = ["/api/apps", "/api/apps/pantry", "/api/apps/pantry/settings", "/api/apps/pantry/client.js", "/api/apps/pantry/icon.svg", "/api/apps/pantry/assets/label.png"];

  beforeEach(async () => {
    await enable("pantry");
  });

  it("opens the reads, a call and enable to a capability-bound session", async () => {
    for (const url of reads) expect([url, (await get(url, session)).status]).toEqual([url, 200]);
    expect((await post("/api/apps/pantry/call/echo", { title: "rice" }, session)).status).toBe(200);
    expect((await post("/api/apps/pantry/enabled", { enabled: false }, session)).status).toBe(200);
    expect((await post("/api/apps/pantry/enabled", { enabled: true }, session)).body.enabled).toBe(true);
  });

  const operatorOnly: Array<[string, (headers?: Record<string, string>) => Promise<Reply>]> = [
    ["settings save", (headers) => put("/api/apps/pantry/settings", { values: {} }, headers)],
    ["webhook rotate", (headers) => post("/api/apps/pantry/webhooks/printed/rotate", {}, headers)],
    ["data deletion", (headers) => remove("/api/apps/pantry/data", headers)],
    ["folder reveal", (headers) => post("/api/apps/pantry/reveal", {}, headers)],
  ];

  it.each(operatorOnly)("refuses %s to a capability-bound session, an unidentified tool and a stranger", async (_name, run) => {
    for (const headers of [session, unidentified, anonymous]) expect((await run(headers)).status).toBe(403);
    expect(spawned).not.toHaveBeenCalled();
    expect((await run()).status).not.toBe(403);
  });

  it("refuses a department-scoped session every route, and not an unscoped one", async () => {
    const scoped = await scopedSession();
    const routes: Array<[string, Promise<Reply>]> = [
      ...reads.map((url): [string, Promise<Reply>] => [url, get(url, scoped)]),
      ["call", post("/api/apps/pantry/call/echo", { title: "rice" }, scoped)],
      ["enable or disable", post("/api/apps/pantry/enabled", { enabled: false }, scoped)],
      ...operatorOnly.map(([name, run]): [string, Promise<Reply>] => [name, run(scoped)]),
    ];
    for (const [name, pending] of routes) {
      const reply = await pending;
      expect([name, reply.status, reply.body?.error]).toEqual([name, 403, expect.stringContaining('apps is outside department "side-project"')]);
    }
    expect(savedConfig().apps.enabled).toEqual(["pantry"]);
    expect(spawned).not.toHaveBeenCalled();

    expect((await get("/api/apps", session)).status).toBe(200);
    expect((await post("/api/apps/pantry/call/echo", { title: "rice" }, session)).status).toBe(200);
  });

  it("refuses an unidentified tool every route", async () => {
    for (const url of reads) expect([url, (await get(url, unidentified)).status]).toEqual([url, 403]);
    expect((await post("/api/apps/pantry/call/echo", {}, unidentified)).status).toBe(403);
    expect((await post("/api/apps/pantry/enabled", { enabled: false }, unidentified)).status).toBe(403);
    expect(savedConfig().apps.enabled).toEqual(["pantry"]);
  });

  it("refuses an unauthenticated caller a call, a change and the described reads", async () => {
    expect((await post("/api/apps/pantry/call/echo", {}, anonymous)).status).toBe(403);
    expect((await post("/api/apps/pantry/enabled", { enabled: false }, anonymous)).status).toBe(403);
  });

  it("serves an asset to a caller with no identity, and no other read", async () => {
    const asset = await get("/api/apps/pantry/assets/label.png", anonymous);
    expect([asset.status, asset.headers.get("cross-origin-resource-policy")]).toEqual([200, "same-origin"]);
    for (const url of reads.filter((read) => !read.includes("/assets/"))) expect([url, (await get(url, anonymous)).status]).toEqual([url, 403]);
  });

  it("opens the reads to the dashboard's own fetch on a gateway with no sign-in", async () => {
    const fetched = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };
    for (const url of reads) expect([url, (await get(url, fetched)).status]).toEqual([url, 200]);
  });
});

describe("the operator's actions", () => {
  beforeEach(async () => {
    await enable("pantry");
  });

  it("deletes an app's stored data and its data folder, not its files", async () => {
    const dataDir = (await post("/api/apps/pantry/call/keep")).body.result;
    expect(dataDir).toBe(path.join(home, "app-data", "pantry"));
    fs.writeFileSync(path.join(dataDir, "note.txt"), "x");
    const { appStorage } = await import("../../apps/storage.js");
    expect(appStorage("pantry").keys()).toEqual(["k"]);
    expect((await remove("/api/apps/pantry/data")).status).toBe(204);
    expect(appStorage("pantry").keys()).toEqual([]);
    expect(fs.existsSync(dataDir)).toBe(false);
    expect(fs.existsSync(path.join(appsDir, "pantry", "app.tsx"))).toBe(true);
  });

  it("opens the app's folder", async () => {
    expect((await post("/api/apps/pantry/reveal")).status).toBe(204);
    expect(spawned.mock.calls[0]![1]).toEqual([fs.realpathSync(path.join(appsDir, "pantry"))]);
  });

  it("says apps changed when one is enabled or disabled", async () => {
    events.length = 0;
    await enable("pantry", false);
    expect(events).toContainEqual({ event: "apps:changed", payload: { id: "pantry" } });
    expect((await enable("ghost")).status).toBe(404);
    expect(savedConfig().apps.enabled).toEqual([]);
  });
});
