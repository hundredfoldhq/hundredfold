import { describe, expect, it } from "vitest";
import { buildTools } from "../../../mcp/server.js";
import type { HundredfoldMcpContext, HundredfoldMcpTool } from "../../../mcp/toolkit.js";
import {
  buildRemoteMcpTools, REMOTE_MCP_CALENDAR_TOOLS, REMOTE_MCP_LEDGER_TOOLS, REMOTE_MCP_LIFECYCLE_TOOLS, REMOTE_MCP_READ_TOOLS, REMOTE_MCP_SESSION_TOOLS,
} from "../profile.js";
import { remoteMcpRouteAllowed } from "../rules.js";

/**
 * The profile and the gateway's route allow-list are two halves of one rule
 * (D4). If a profile tool calls a route the allow-list omits, the tool
 * is dead on the remote door; if the allow-list admits more than the profile
 * uses, the gateway guard is looser than the profile claims. This drives every
 * profile tool against a recording fetch and checks the routes it really calls.
 */

/** Tools the spec excludes from every option (FR-010, FR-011, Q2 classes T/X/D/A/C/P), less
 *  the session-control tools and the two lifecycle tools admitted later. */
const NEVER = [
  "read_knowledge", "attach_to_work_item", "create_label", "decide_work_item_approval",
  "get_message_context", "search_messages", "spawn_session",
  "dispatch_work_item",
  "set_work_item_dispatch",
  "stop_session",
  "send_connector_message", "request_work_item_approval",
  "escalate_work_item_approval", "arm_heartbeat", "stop_heartbeat", "end_voice_call", "publish_attachment",
];

/** Realistic values for keys whose handlers validate format before calling the gateway. */
const BY_KEY: Record<string, unknown> = {
  id: "TST-1", srcId: "TST-1", dstId: "TST-2", parentId: "TST-1", rootId: "TST-1",
  path: "knowledge/remote-mcp/note.md", expectedRevision: "a".repeat(64),
  parentCommentId: "wic_0a1b2c3d4e5f", since: "2026-01-01T00:00:00Z", activeSince: "2026-01-01T00:00:00Z",
};

function sample(schema: Record<string, unknown>, key: string): unknown {
  if (key in BY_KEY) return BY_KEY[key];
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (schema.type === "number" || schema.type === "integer") return 1;
  if (schema.type === "boolean") return false;
  if (schema.type === "array") return ["x"];
  if (schema.type === "object") return {};
  return "x";
}

/** Required fields only: optional ones add format checks without adding routes. */
function sampleArgs(tool: HundredfoldMcpTool): Record<string, unknown> {
  const props = (tool.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = (tool.inputSchema.required ?? []) as string[];
  const args: Record<string, unknown> = {};
  for (const key of required) args[key] = sample(props[key] ?? {}, key);
  if (tool.name === "label_work_item") args.labels = ["x"];
  if (tool.name === "read_file") args.path = "files/x.txt";
  // Tools that insist on at least one optional filter or field.
  if (tool.name === "find_employees") args.department = "x";
  if (tool.name === "search_sessions" || tool.name === "search_work_items") args.text = "x";
  if (tool.name === "update_note") args.body = "x";
  if (tool.name === "edit_work_item") args.title = "x";
  if (tool.name === "delegate_task") args.employee = "x";
  // `message` is not required (a scheduled send is edited or cancelled by id), but a plain send needs it.
  if (tool.name === "send_to_session") args.message = "x";
  return args;
}

describe("remote MCP tool profile", () => {
  const all = new Set(buildTools({ notesEnabled: true, calendarEnabled: true }).map((tool) => tool.name));

  it("names only tools that exist", () => {
    for (const name of [...REMOTE_MCP_READ_TOOLS, ...REMOTE_MCP_LEDGER_TOOLS, ...REMOTE_MCP_SESSION_TOOLS, ...REMOTE_MCP_LIFECYCLE_TOOLS, ...REMOTE_MCP_CALENDAR_TOOLS]) expect(all.has(name), name).toBe(true);
  });

  it("carries the instance's knowledge wording on search_knowledge", () => {
    const search = (wording?: { guidance?: string }) =>
      buildRemoteMcpTools(false, wording).find((tool) => tool.name === "search_knowledge")!.description;
    expect(search({ guidance: "Use the state files." })).toBe("Search knowledge/ and docs/ markdown; snippets only. Use the state files.");
    expect(search()).toBe("Search knowledge/ and docs/ markdown; snippets only.");
  });

  it("serves the session-control tools", () => {
    const served = new Set(buildRemoteMcpTools(false).map((tool) => tool.name));
    for (const name of REMOTE_MCP_SESSION_TOOLS) expect(served.has(name), name).toBe(true);
  });

  it("serves the lifecycle tools under the operator-lane schema", () => {
    const byName = new Map(buildRemoteMcpTools(false).map((tool) => [tool.name, tool]));
    for (const name of REMOTE_MCP_LIFECYCLE_TOOLS) expect(byName.has(name), name).toBe(true);

    const update = (byName.get("update_work_item")!.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
    expect([...(update.status.enum as string[])].sort()).toEqual(
      ["backlog", "blocked", "cancelled", "done", "executing", "in_review"],
    );
    expect(update).not.toHaveProperty("asOperator");

    const archive = (byName.get("archive_work_item")!.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
    expect(archive.cascade).toMatchObject({ type: "boolean" });
    // The cascade has no dialog on this door; the override field is what the refusal tells the caller to send.
    expect(archive.acceptOverride).toMatchObject({ type: "boolean" });
    expect(update.acceptOverride).toMatchObject({ type: "boolean" });
  });

  it("tells the connector where to read an answer, not to wait for a wake", async () => {
    const byName = new Map(buildRemoteMcpTools(false).map((tool) => [tool.name, tool]));
    const fetchFn = (async () => new Response(JSON.stringify({ workItemId: "TST-9", sessionId: "s-2" }), {
      status: 201, headers: { "content-type": "application/json" },
    })) as typeof fetch;
    const ctx: HundredfoldMcpContext = { gatewayUrl: "http://127.0.0.1:1", token: "t", callerSessionId: "s-1", sessionCapability: "cap", fetchFn };
    const sent = await byName.get("send_to_session")!.handler({ sessionId: "s-2", message: "status?" }, ctx) as { hint: string };
    expect(sent.hint).toContain('read_session { sessionId: "s-2" }');
    const delegated = await byName.get("delegate_task")!.handler({ task: "do it", employee: "qa-emp" }, ctx) as { hint: string; workItemId: string };
    expect(delegated.workItemId).toBe("TST-9");
    for (const hint of [sent.hint, delegated.hint]) expect(hint).not.toMatch(/END YOUR TURN|wakes you/);
    for (const name of ["send_to_session", "delegate_task"]) expect(byName.get(name)!.description).not.toMatch(/END YOUR TURN|never poll/);
  });

  it("does not say a session is working a delegation that started nothing", async () => {
    const delegate = buildRemoteMcpTools(false).find((tool) => tool.name === "delegate_task")!;
    const fetchFn = (async () => new Response(JSON.stringify({ workItemId: "TST-9", sessionId: null, employee: "qa-emp", status: null, todoStatus: "done", replayed: true }), {
      status: 200, headers: { "content-type": "application/json" },
    })) as typeof fetch;
    const ctx: HundredfoldMcpContext = { gatewayUrl: "http://127.0.0.1:1", token: "t", callerSessionId: "s-1", sessionCapability: "cap", fetchFn };
    const out = await delegate.handler({ task: "do it", employee: "qa-emp", idempotencyKey: "k" }, ctx) as { hint: string };
    expect(out).toMatchObject({ workItemId: "TST-9", sessionId: null, todoStatus: "done" });
    expect(out.hint).toMatch(/^Nothing was started: Todo TST-9 /);
    expect(out.hint).not.toMatch(/is working it/);
  });

  it("lists attachment metadata only: no gateway disk path, no this-host read locations", async () => {
    const listTool = buildRemoteMcpTools(false).find((tool) => tool.name === "list_work_item_attachments")!;
    const row = { id: "wia_0a1b2c3d4e5f", sha256: "a".repeat(64), bytes: 3, storagePath: "/gw/attachments/aa/x" };
    const fetchFn = (async () => new Response(JSON.stringify({ attachments: [row] }), {
      status: 200, headers: { "content-type": "application/json" },
    })) as typeof fetch;
    const ctx: HundredfoldMcpContext = { gatewayUrl: "http://127.0.0.1:1", token: "t", callerSessionId: "s-1", sessionCapability: "cap", fetchFn };
    const out = await listTool.handler({ id: "TST-9" }, ctx) as { attachments: Array<Record<string, unknown>>; hint: string };
    const { storagePath: _storagePath, ...metadata } = row;
    expect(out.attachments).toEqual([metadata]);
    expect(out.hint).toMatch(/not readable over this connector/);
    expect(out.hint).not.toMatch(/HUNDREDFOLD_GATEWAY_TOKEN/);
  });

  it("refuses comment attachments before posting: this door cannot reach the attachment route (review C1)", async () => {
    const commentTool = buildRemoteMcpTools(false).find((tool) => tool.name === "comment_work_item")!;
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response("{}", { status: 201, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const ctx: HundredfoldMcpContext = { gatewayUrl: "http://127.0.0.1:1", token: "t", callerSessionId: "s-1", sessionCapability: "cap", fetchFn };
    await expect(commentTool.handler({ id: "TST-9", body: "see file", attachments: ["/etc/hostname"] }, ctx)).rejects.toThrow(
      /cannot be uploaded over this connector/,
    );
    // The upload itself is guarded too, for any caller on this door.
    const { uploadWorkItemAttachment } = await import("../../../mcp/work-item-attachments.js");
    await expect(uploadWorkItemAttachment({ ...ctx, hostLocations: false }, "TST-9", "/etc/hostname")).rejects.toThrow(
      /cannot be uploaded over this connector/,
    );
    expect(calls).toBe(0);
  });

  it("serves none of the excluded tools", () => {
    const served = new Set(buildRemoteMcpTools(true).map((tool) => tool.name));
    for (const name of NEVER) expect(served.has(name), name).toBe(false);
  });

  it("drops the note tools when Notes are disabled", () => {
    const served = buildRemoteMcpTools(false).map((tool) => tool.name);
    expect(served).not.toContain("create_note");
    expect(served).toContain("list_work_items");
  });

  it("serves the calendar only while calendars are on", () => {
    expect(buildRemoteMcpTools(true).map((tool) => tool.name)).not.toContain("calendar");
    expect(buildRemoteMcpTools(true, undefined, true).map((tool) => tool.name)).toContain("calendar");
  });

  it("admits the route of every calendar op, and no other calendar route", async () => {
    const calendar = buildRemoteMcpTools(false, undefined, true).find((tool) => tool.name === "calendar")!;
    const event = { calendarId: "team@group.example.com", eventId: "evt" };
    const ops: Array<Record<string, unknown>> = [
      { op: "read" }, { op: "set_todo", todoId: "TST-1", args: { noChunks: true } }, { op: "busy", args: {} }, { op: "busy", args: { id: "b" } },
      { op: "busy", args: { id: "b", remove: true } }, { op: "time_off" }, { op: "override", args: { day: "2027-01-05", kind: "off" } },
      { op: "override", args: { day: "2027-01-05", kind: "reset" } }, { op: "override", args: { day: "2027-01-05", kind: "lighten" } }, { op: "work_block" }, { op: "work_block", args: { id: "w" } },
      { op: "work_block", args: { id: "w", remove: true } }, { op: "link_event", args: event }, { op: "link_event", args: { ...event, unlink: true } },
      { op: "link_event", args: { ...event, ignore: true } }, { op: "skip", todoId: "TST-2" }, { op: "run" }, { op: "replan_from_now" },
      { op: "settings" }, { op: "settings", args: { set: { horizonDays: 9 } } }, { op: "settings", args: { limits: { monthlyUsd: null } } },
      { op: "settings", args: { timeZone: "Europe/London" } }, { op: "settings", args: { schedule: { id: "s", name: "S", weekly: {} } } },
      { op: "settings", args: { schedule: { id: "s", remove: true } } },
      { op: "repeat" }, { op: "repeat", args: { board: "b", rule: {} } }, { op: "repeat", args: { id: "r", paused: true } },
      { op: "repeat", args: { id: "r", remove: true, closeOpen: true } },
      { op: "changes" }, { op: "changes", args: { runId: "run_1" } },
    ];
    expect(new Set(ops.map(({ op }) => op))).toEqual(new Set((calendar.inputSchema.properties.op as { enum: string[] }).enum));
    const called = new Set<string>();
    const fetchFn = (async (input: string | URL, init?: RequestInit) => {
      called.add(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const ctx: HundredfoldMcpContext = { gatewayUrl: "http://127.0.0.1:1", token: "t", callerSessionId: "s-1", sessionCapability: "cap", fetchFn };
    // What an op makes of an empty answer is not the point here: only where it asked.
    for (const args of ops) await calendar.handler(args, ctx).catch(() => {});
    expect(called.size).toBe(32);
    for (const route of called) expect([route, remoteMcpRouteAllowed(...route.split(" ") as [string, string])]).toEqual([route, true]);
    for (const [method, path] of [["PUT", "/api/calendar/config"], ["POST", "/api/calendar/google/sync"],
      ["POST", "/api/calendar/run-turn/submit"], ["GET", "/api/calendar/runs"], ["POST", "/api/calendar/occurrences/x/unskip"]] as const) {
      expect(remoteMcpRouteAllowed(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it("every profile tool calls only routes the gateway admits for the connector", async () => {
    const offList: string[] = [];
    const silent: string[] = [];
    for (const tool of buildRemoteMcpTools(true)) {
      const calls: string[] = [];
      const fetchFn = (async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      const ctx: HundredfoldMcpContext = {
        gatewayUrl: "http://127.0.0.1:1", token: "t", callerSessionId: "s-1", sessionCapability: "cap", fetchFn,
        activityOperation: { id: "op", toolName: tool.name },
      };
      let failure = "";
      try { await tool.handler(sampleArgs(tool), ctx); } catch (e) { failure = String(e).slice(0, 120); }
      if (calls.length === 0) silent.push(`${tool.name}: ${failure}`);
      for (const call of calls) {
        const [method, pathname] = call.split(" ") as [string, string];
        if (!remoteMcpRouteAllowed(method, pathname)) offList.push(`${tool.name}: ${call}`);
      }
    }
    expect(offList).toEqual([]);
    expect(silent).toEqual([]);
  });

  it("admits the routes the send-later fields of send_to_session and read_session call", () => {
    expect(remoteMcpRouteAllowed("POST", "/api/sessions/s-1/scheduled-messages")).toBe(true);
    expect(remoteMcpRouteAllowed("GET", "/api/sessions/s-1/scheduled-messages")).toBe(true);
    expect(remoteMcpRouteAllowed("PATCH", "/api/scheduled-messages/smsg_1")).toBe(true);
    expect(remoteMcpRouteAllowed("DELETE", "/api/scheduled-messages/smsg_1")).toBe(true);
    expect(remoteMcpRouteAllowed("POST", "/api/scheduled-messages/smsg_1/send")).toBe(true);
  });

  // edit_work_item { sprint } moves through its own route, after any content
  // edit; the sweep above stops at the content edit, so the move is pinned here.
  it("admits the sprint move edit_work_item makes", () => {
    expect(remoteMcpRouteAllowed("PUT", "/api/work-items/TST-1/sprint")).toBe(true);
    expect(remoteMcpRouteAllowed("POST", "/api/sprints")).toBe(false);
  });

  // edit_work_item { parentId } re-parents through its own route, after which any content edit follows.
  it("admits the re-parent edit_work_item makes", () => {
    expect(remoteMcpRouteAllowed("PUT", "/api/work-items/TST-1/parent")).toBe(true);
  });

  it("refuses the routes behind excluded tools", () => {
    for (const [method, path] of [
      ["GET", "/api/sessions/abc/transcript"], ["GET", "/api/knowledge/read"],
      ["POST", "/api/sessions/abc/stop"], ["POST", "/api/work-items/TST-1/attachments"], ["POST", "/api/sessions"],
      ["POST", "/api/work-items/TST-1/approval/decide"], ["GET", "/api/experiments"], ["POST", "/api/experiments"],
      ["POST", "/api/labels"], ["POST", "/api/cron"], ["PUT", "/api/config"],
      // Dispatching a Todo, now or at a time, and cancelling a scheduled dispatch: the connector has neither.
      ["POST", "/api/work-items/TST-1/dispatch"], ["DELETE", "/api/work-items/TST-1/dispatch-schedule"],
    ] as const) {
      expect(remoteMcpRouteAllowed(method, path), `${method} ${path}`).toBe(false);
    }
  });
});
