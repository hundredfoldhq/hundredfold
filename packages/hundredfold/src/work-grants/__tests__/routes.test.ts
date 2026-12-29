import { call, config, context, startRouteHarness, stopRouteHarness } from "../../gateway/__tests__/todo-route-harness.js";
import type { ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";
import type { WorkGrantsSource } from "../api.js";

/** The work grant routes: what they answer from the config and the source, and who may call them. */

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let identity: typeof import("../../mcp/identity.js");
let handle: typeof import("../api.js").handleWorkGrantsApi;

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  identity = await import("../../mcp/identity.js");
  ({ handleWorkGrantsApi: handle } = await import("../api.js"));
}, 60_000);
afterAll(stopRouteHarness);

const ROUTES = [
  ["GET", "/api/work-grants"],
  ["GET", "/api/work-grants/history"],
  ["POST", "/api/work-grants/local/0000000000000001/cancel"],
  ["POST", "/api/work-grants/hosts/local/check"],
] as const;

const source: WorkGrantsSource = {
  report: () => undefined,
  history: (_window, hosts) => hosts.map((host) => ({ host, load: [], counts: [], grants: [] })),
  cancel: vi.fn(async () => ({ ok: false as const, status: 409, error: "That grant has ended" })),
  check: vi.fn(async () => ({ ok: true as const, check: { ok: true, backend: "enforced" as const, cpus: 8, items: [] } })),
};

const remote = { name: "far", remoteHost: "box", remoteUser: "agent" } as Employee;

async function api(
  method: string, path: string, workGrants?: HundredfoldConfig["workGrants"], claude?: { autoApproveSafetyPrompts: boolean },
): Promise<{ status: number; body: any }> {
  let status = 200;
  let body = "";
  const res = {
    writeHead(next: number) { status = next; return this; },
    setHeader() { return this; },
    end(chunk?: Buffer) { body += chunk?.toString("utf-8") ?? ""; },
  } as unknown as ServerResponse;
  const url = new URL(path, "http://gateway.test");
  const handled = await handle({} as never, res, { method, pathname: url.pathname, url }, {
    config: () => ({ ...config(), workGrants }), employees: () => [remote, { name: "near" } as Employee], source, now: () => 3_600_000, claude,
  });
  return handled ? { status, body: JSON.parse(body) } : { status: 0, body: undefined };
}

const hostWireKeys = [
  "backend", "configured", "containersLimited", "cpus", "effective", "gateways", "host", "label", "now", "reason",
  "running", "sampledAt", "state", "uncovered", "waiting",
];

describe("GET /api/work-grants", () => {
  it("answers the contract's keys, every host off while the feature is off", async () => {
    const { status, body } = await api("GET", "/api/work-grants");
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(["enabled", "heavy", "hosts", "wrap", "wrapsOn"]);
    expect(Object.keys(body.heavy).sort()).toEqual(["add", "defaults", "remove"]);
    expect(body).toMatchObject({ enabled: false, wrap: true });
    expect(body.hosts.map((host: any) => [host.host, host.state, host.backend])).toEqual([["local", "off", "off"], ["agent@box", "off", "off"]]);
    for (const host of body.hosts) expect(Object.keys(host).sort()).toEqual(hostWireKeys);
  });

  it("names the engines that are wrapped with the settings as they are", async () => {
    const wraps = async (workGrants: HundredfoldConfig["workGrants"], autoApproveSafetyPrompts?: boolean) =>
      (await api("GET", "/api/work-grants", workGrants, autoApproveSafetyPrompts === undefined ? undefined : { autoApproveSafetyPrompts })).body.wrapsOn;
    expect(await wraps({ enabled: true })).toEqual(["claude", "opencode"]);
    expect(await wraps({ enabled: true }, true)).toEqual(["claude", "opencode"]);
    expect(await wraps({ enabled: true }, false)).toEqual(["opencode"]);
    expect(await wraps({ enabled: true, wrap: false })).toEqual([]);
    expect(await wraps({ enabled: false })).toEqual([]);
  });

  it("reports what the config says of each host, unset as null, and hosts only the config names", async () => {
    const { body } = await api("GET", "/api/work-grants", { enabled: true, hosts: { local: { backend: "enforced", grantCpus: 8 }, spare: { backend: "off" } } });
    expect(body.hosts.map((host: any) => [host.host, host.state])).toEqual([["local", "unchecked"], ["agent@box", "off"], ["spare", "off"]]);
    expect(body.hosts[0].configured).toEqual({
      backend: "enforced", grantCpus: 8, grantSize: null, sessionCpus: null, sessionsCpus: null, containerCpus: null,
      atOnce: null, waitMinutes: null, runMinutes: null, command: null,
    });
    expect(body.hosts[0].effective).toBeNull();
  });
});

describe("the other work grant routes", () => {
  it("answer history for a range and a host", async () => {
    const all = await api("GET", "/api/work-grants/history");
    expect(all.body).toMatchObject({ from: 0, to: 3_600_000, stepMs: 60_000 });
    expect(all.body.hosts.map((host: any) => host.host)).toEqual(["local", "agent@box"]);
    const one = await api("GET", "/api/work-grants/history?range=7d&host=agent%40box");
    expect(one.body.hosts.map((host: any) => host.host)).toEqual(["agent@box"]);
    expect((await api("GET", "/api/work-grants/history?range=2h")).status).toBe(400);
    expect((await api("GET", "/api/work-grants/history?host=other")).status).toBe(404);
  });

  it("cancel and check on a known host only", async () => {
    expect(await api("POST", "/api/work-grants/agent%40box/g1/cancel")).toEqual({ status: 409, body: { error: "That grant has ended" } });
    expect(source.cancel).toHaveBeenLastCalledWith("agent@box", "g1");
    expect((await api("POST", "/api/work-grants/hosts/local/check")).body).toEqual({ ok: true, backend: "enforced", cpus: 8, items: [] });
    expect((await api("POST", "/api/work-grants/hosts/-oProxyCommand/check")).status).toBe(404);
    expect((await api("POST", "/api/work-grants/other/g1/cancel")).status).toBe(404);
    expect((await api("DELETE", "/api/work-grants")).status).toBe(0);
  });
});

describe("who may call them", () => {
  const session = (scopeDepartment?: string): Record<string, string> => {
    const id = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never).id;
    if (scopeDepartment) registry.updateSession(id, { scopeDepartment } as never);
    return {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    };
  };

  it.each(ROUTES)("refuses an agent session %s %s", async (method, path) => {
    expect((await call(method, path, undefined, session())).status).toBe(403);
  });

  // With no loop started there is no host to reach: the two actions say so rather than pretend.
  it.each(ROUTES)("lets the operator through to %s %s", async (method, path) => {
    expect((await call(method, path)).status).toBe(method === "GET" ? 200 : 503);
  });

  it("tells every caller of /api/features whether the feature is on", async () => {
    const original = context.getConfig;
    try {
      expect((await call("GET", "/api/features")).body.workGrantsEnabled).toBe(false);
      context.getConfig = () => ({ ...config(), workGrants: { enabled: true } });
      expect((await call("GET", "/api/features")).body.workGrantsEnabled).toBe(true);
    } finally {
      context.getConfig = original;
    }
  });
});
