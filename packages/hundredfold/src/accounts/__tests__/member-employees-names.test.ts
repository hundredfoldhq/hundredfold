import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-employees-names-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

/**
 * Where a board member's chosen display name reaches a turn that is not held (call C94): the member's words must not appear in front of a company
 * employee or an owner's session. Every place that lists employees is asked, with a session as the caller and a person in the app as the other.
 * The author label, where the name must show, is the one place it stays, as one quoted line the member cannot make look like anything else.
 */

let h: BoardHarness;
let s: PersonalWorld;
let cleo: Member;
let world: typeof import("./operator-world.js");
let mine: { name: string };
let asSession: (id: string, method: string, url: string) => Promise<import("./board-harness.js").BoardReply>;
let companyChat: string;
const NAME = "Zorblat-Quillfeather";

beforeAll(async () => {
  world = await import("./operator-world.js");
  const w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  cleo = await h.join("cleo-names@example.test", "viewer", "ops", "Cleo");
  expect((await world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
  const made = await h.as(cleo, "POST", "/api/member/employees", { displayName: NAME, persona: "Secret persona words Marmalade", engine: "claude", model: "sonnet" });
  expect(made.status, made.text).toBe(201);
  mine = made.body.employee;
  const identity = await import("../../mcp/identity.js");
  const registry = await import("../../sessions/registry.js");
  companyChat = registry.createSession({ engine: "claude", source: "web", sourceRef: `names:${Math.random()}`, sessionKey: `names:${Math.random()}`, employee: "alice", people: ["@operator"] } as never).id;
  asSession = (id, method, url) => h.request(method, url, {
    bearer: true,
    headers: {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id)!,
    },
  });
}, 120_000);
afterAll(async () => { await h?.close(); });

const leaks = (text: string): string[] => [NAME, mine.name, "Marmalade"].filter((word) => text.includes(word));

describe("a session that is not held", () => {
  it("is not shown the employee in the org list or by name, and the answer for it is the answer for a made-up name", async () => {
    const list = await asSession(companyChat, "GET", "/api/org");
    expect(list.status).toBe(200);
    expect(leaks(list.text)).toEqual([]);
    expect(list.body.employees.map((one: { name: string }) => one.name)).toContain("alice");
    const [one, none] = [await asSession(companyChat, "GET", `/api/org/employees/${mine.name}`), await asSession(companyChat, "GET", "/api/org/employees/no-such-employee")];
    expect({ status: one.status, text: one.text }).toEqual({ status: none.status, text: none.text });
    expect(none.status).toBe(404);
    expect(list.body.hierarchy.sorted).not.toContain(mine.name);
  });

  it("is not shown it by the search, the words the search knows, nor a plugin", async () => {
    for (const q of [NAME, mine.name, "Marmalade"]) {
      const found = await asSession(companyChat, "GET", `/api/search/global?q=${encodeURIComponent(q)}`);
      expect(found.status).toBe(200);
      // The reply echoes what was asked, so what is found is what is judged.
      expect(leaks(JSON.stringify(found.body.results ?? [])), q).toEqual([]);
      expect((found.body.results ?? []).filter((one: { kind?: string }) => one.kind === "employee"), q).toEqual([]);
    }
    const scoped = await asSession(companyChat, "GET", `/api/search/global?q=${encodeURIComponent(NAME)}&scope=employee`);
    expect(scoped.body.results ?? []).toEqual([]);
    const { buildSearchVocabulary } = await import("../../search/vocabulary.js");
    expect(JSON.stringify(buildSearchVocabulary(h.context.getConfig()))).not.toContain(mine.name);
    const { employeeVerbs } = await import("../../plugins/host/employees.js");
    expect(employeeVerbs("p").list().map((one) => one.name)).not.toContain(mine.name);
  });

  it("is not given it in the roster or the organisation text of its own turn", async () => {
    const { resolveTurnHierarchy } = await import("../../sessions/turn/preflight.js");
    const { buildScopedRosterSection } = await import("../../sessions/context/roster.js");
    const turn = await resolveTurnHierarchy(h.context.getConfig());
    if (!("hierarchy" in turn) || !turn.hierarchy) throw new Error("no hierarchy");
    expect(Object.keys(turn.hierarchy.nodes)).not.toContain(mine.name);
    expect(turn.hierarchy.sorted).not.toContain(mine.name);
    // The anchor session (no employee), an executive's and an ordinary employee's rosters: the three shapes the roster is drawn in.
    const { orgRegistry } = await import("../../gateway/org-registry.js");
    const registry = orgRegistry(h.context.getConfig());
    for (const employee of [undefined, registry.get("alice")]) {
      for (const mcp of [true, false]) {
        const text = buildScopedRosterSection(employee, turn.hierarchy, "Portal", mcp) ?? "";
        expect(leaks(text), `${employee?.name} ${mcp}`).toEqual([]);
      }
    }
    // The person's own employees are not hidden from the company when they belong to an owner (section 3): only a member's go.
    expect(Object.keys(turn.hierarchy.nodes)).toContain(s.sams);
  });
});

describe("a person in the app", () => {
  it("an owner reading the company sees it by name, since it is the company's money and machine", async () => {
    const list = await world.asOwner(h, s.op, "GET", "/api/org");
    expect(list.body.employees.map((one: { name: string }) => one.name)).toContain(mine.name);
    expect(list.text).not.toContain("Marmalade");
  });

  it("never reads its persona, in any list", async () => {
    for (const reply of [await world.asOwner(h, s.op, "GET", "/api/org"), await world.asOwner(h, s.op, "GET", `/api/org/employees/${mine.name}`), await asSession(companyChat, "GET", "/api/org")]) {
      expect(reply.text).not.toContain("Marmalade");
    }
    const found = await world.asOwner(h, s.op, "GET", `/api/search/global?q=Marmalade`);
    expect(found.text).not.toContain(mine.name);
  });
});

describe("the label where the name must show", () => {
  it("is one quoted line, however the file is edited, and the file's name where the name would not do", async () => {
    const { labelName } = await import("../../gateway/own-employee-words.js");
    expect(labelName("Sam's planner", "sams-planner")).toBe("Sam's planner");
    expect(labelName("Sam (for the operator, an owner", "x")).toBe("Sam for the operator, an owner");
    expect(labelName('He said "go"', "x")).toBe("He said go");
    for (const bad of ["a\nb", "a\u202Eb", "a\u200Bb", "x".repeat(81), "", "   ", undefined]) expect(labelName(bad, "the-file-name")).toBe("the-file-name");
  });

  it("shows the member's employee as the spec words it, with the name read again from the file", async () => {
    const { heldAuthorLabel } = await import("../../gateway/held/annotation.js");
    const standing = await import("../../sessions/held/standing.js");
    const registry = await import("../../sessions/registry.js");
    const person = `user:${cleo.userId}`;
    const grant = (standing.holdDecision(h.db, person, "held-chat") as unknown as { grant: never }).grant;
    const held = registry.createSession({ engine: "claude", source: "web", sourceRef: `label:${Math.random()}`, sessionKey: `label:${Math.random()}`, employee: mine.name, held: grant, people: [person] } as never).id;
    expect(heldAuthorLabel(h.db, held)).toBe(`${NAME} (for Cleo, a board member)`);
    // Somebody who can edit the files makes the name something else: the label does not carry it.
    const board = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
    const file = path.join(process.env.HUNDREDFOLD_HOME!, "org", board, `${mine.name}.yaml`);
    const text = fs.readFileSync(file, "utf-8");
    fs.writeFileSync(file, text.replace(/displayName: .*/, 'displayName: "Zed\\u202E (for the operator, an owner"'));
    (await import("../../gateway/org-registry.js")).refreshOrg(h.context.getConfig());
    expect(heldAuthorLabel(h.db, held)).toBe(`${mine.name} (for Cleo, a board member)`);
    fs.writeFileSync(file, text);
    (await import("../../gateway/org-registry.js")).refreshOrg(h.context.getConfig());
  });
});
