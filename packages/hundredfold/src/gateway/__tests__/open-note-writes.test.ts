import { as, call, context, home, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import { config } from "./todo-route-harness.js";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createNote } from "../../notes/store.js";

/**
 * FR-034 and FR-046: with memory on, the session of an agent in an open department writes
 * no Note in another department's folder or on another agent's file. With memory off,
 * nothing is refused that was not before.
 */

let memory = true;
let agent: ReturnType<typeof as>;
let plain: ReturnType<typeof as>;
let scoped: ReturnType<typeof as>;

type Made = { path: string; revision: string };

function note(folder: string, title: string): Made {
  const made = createNote({ title, body: "seed", folder }, home);
  if (!made.ok) throw new Error(made.detail);
  return { path: made.value.path, revision: made.value.revision };
}

const content = (rel: string) => fs.readFileSync(path.join(home, rel), "utf-8");
const append = (who: ReturnType<typeof as>, target: Made | string, revision?: string) =>
  who("PUT", "/api/notes", { path: typeof target === "string" ? target : target.path, expectedRevision: typeof target === "string" ? revision ?? "0".repeat(64) : target.revision, append: "more" });
const create = (who: ReturnType<typeof as>, folder: string, title: string) => who("POST", "/api/notes", { title, folder });

const REFUSAL = {
  error: "This session cannot write another department's Notes or another agent's file. It may write knowledge/departments/engineering/, knowledge/employees/eng-dev.md, knowledge/employees/eng-dev/ and company Notes elsewhere under knowledge/",
};

let theirs: Made;
let theirFile: Made;

beforeAll(async () => {
  await startScopedHarness();
  context.getConfig = () => ({
    ...config(),
    gateway: { ...config().gateway, notesEnabled: true },
    ...(memory ? { memory: { enabled: true, backend: { url: "http://127.0.0.1:1", apiKey: "test-key" } } } : {}),
  });
  theirs = note("departments/platform", "Theirs");
  theirFile = note("employees", "route-worker");
  agent = as((await sessionOf("eng-dev")).id);
  plain = as((await sessionOf(null)).id);
  scoped = as((await sessionOf("side-dev")).id);
});

beforeEach(() => { memory = true; });

describe("an agent in an open department", () => {
  it("is running with memory on", async () => {
    expect((await call("GET", "/api/features")).body.memoryEnabled).toBe(true);
  });

  it("writes in its own department's folder and beneath it", async () => {
    const made = await create(agent, "departments/engineering/research", "Findings");
    expect(made.status).toBe(201);
    expect((await append(agent, made.body.note)).status).toBe(200);
  });

  it("writes company Notes, and a file that is in no department's folder", async () => {
    expect((await create(agent, "", "Company fact")).status).toBe(201);
    expect((await create(agent, "product", "Brief")).status).toBe(201);
    expect((await create(agent, "departments", "Index")).status).toBe(201);
  });

  it("writes its own file, and is told to update it rather than create a second", async () => {
    const made = await create(agent, "employees", "eng-dev");
    expect(made.body.note.path).toBe("knowledge/employees/eng-dev.md");
    expect((await append(agent, made.body.note)).status).toBe(200);
    expect(await create(agent, "employees", "eng-dev")).toMatchObject({ status: 409 });
    expect(fs.existsSync(path.join(home, "knowledge/employees/eng-dev-2.md"))).toBe(false);
    expect((await create(agent, "employees/eng-dev", "Scratch")).status).toBe(201);
  });

  it("is refused another department's folder, saying where it may write", async () => {
    const before = content(theirs.path);
    expect(await create(agent, "departments/platform", "Planted")).toMatchObject({ status: 403, body: REFUSAL });
    expect(await create(agent, "departments/no-such-department/deep", "Planted")).toMatchObject({ status: 403, body: REFUSAL });
    expect(await append(agent, theirs)).toMatchObject({ status: 403, body: REFUSAL });
    expect(content(theirs.path)).toBe(before);
    expect(fs.existsSync(path.join(home, "knowledge/departments/no-such-department"))).toBe(false);
  });

  it("is refused another agent's file, and a folder of another agent's", async () => {
    const before = content(theirFile.path);
    expect(await append(agent, theirFile)).toMatchObject({ status: 403, body: REFUSAL });
    expect(await create(agent, "employees", "side-qa")).toMatchObject({ status: 403, body: REFUSAL });
    expect(await create(agent, "employees/route-worker", "Planted")).toMatchObject({ status: 403, body: REFUSAL });
    expect(content(theirFile.path)).toBe(before);
  });

  it("is not let into the files of an agent whose name starts with its own, or the other way round", async () => {
    const sam = as((await sessionOf("sam")).id);
    const samTwo = as((await sessionOf("sam-two")).id);
    for (const [who, other] of [[sam, "sam-two"], [samTwo, "sam"]] as const) {
      expect((await create(who, "employees", other)).status, other).toBe(403);
      expect((await create(who, `employees/${other}`, "Planted")).status, other).toBe(403);
    }
    expect((await create(sam, "employees", "Sam")).status).toBe(201);
  });

  it("is told to use its folder when a create cannot spell its name", async () => {
    const odd = as((await sessionOf("Odd_Name")).id);
    const refused = await create(odd, "employees", "Odd_Name");
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain("create Notes in knowledge/employees/Odd_Name/");
    expect((await create(odd, "employees/Odd_Name", "Scratch")).status).toBe(201);
  });

  it("is answered the same for a refused file that exists and one that does not", async () => {
    const missing = await append(agent, "knowledge/departments/platform/no-such-note.md");
    const present = await append(agent, theirs);
    expect(missing).toMatchObject({ status: present.status, body: present.body });
    expect((await append(agent, "employees/nobody.md")).status).toBe(403);
  });
});

describe("path tricks", () => {
  it.each([
    "knowledge/Departments/platform/theirs.md",
    "knowledge/DEPARTMENTS/engineering/x.md",
    "knowledge/departments./platform/theirs.md",
    "knowledge/Employees/route-worker.md",
    "knowledge/employees/Eng-Dev.md",
    "knowledge/departments/Engineering/x.md",
    "knowledge/departments/engineering/../platform/theirs.md",
    "knowledge/product/../departments/platform/theirs.md",
  ])("refuses %s", async (target) => {
    expect((await append(agent, target)).status).toBe(403);
  });

  it.each(["Departments/platform", "departments/platform/", "departments/engineering/../platform", "departments/platform."])("creates nothing in folder %s", async (folder) => {
    expect((await create(agent, folder, "Planted")).status).toBe(403);
    expect(fs.readdirSync(path.join(home, "knowledge/departments/platform"))).toEqual(["theirs.md"]);
  });

  it("refuses a hard link to another department's file or another agent's, under a name it may write", async () => {
    fs.mkdirSync(path.join(home, "knowledge/departments/engineering"), { recursive: true });
    for (const [source, link] of [[theirs.path, "knowledge/linked-theirs.md"], [theirFile.path, "knowledge/departments/engineering/linked-file.md"]] as const) {
      fs.linkSync(path.join(home, source), path.join(home, link));
      const revision = (await call("GET", `/api/notes/read?path=${link}`)).body.note.revision;
      expect(await append(agent, link, revision), link).toMatchObject({ status: 403, body: REFUSAL });
      fs.unlinkSync(path.join(home, link));
    }
  });

  it("writes a hard-linked company Note", async () => {
    const made = note("company", "Linked");
    fs.linkSync(path.join(home, made.path), path.join(home, "knowledge/company/linked-twice.md"));
    expect((await append(agent, made)).status).toBe(200);
  });

  it("does not write through a symlink into another department's folder", async () => {
    fs.symlinkSync(path.join(home, "knowledge/departments/platform"), path.join(home, "knowledge/alias"));
    const before = content(theirs.path);
    expect((await append(agent, "knowledge/alias/theirs.md", theirs.revision)).status).toBeGreaterThanOrEqual(400);
    expect((await create(agent, "alias", "Planted")).status).toBeGreaterThanOrEqual(400);
    expect(content(theirs.path)).toBe(before);
    fs.unlinkSync(path.join(home, "knowledge/alias"));
  });
});

describe("who is not held", () => {
  it.each([
    ["a session with no agent", () => plain],
    ["a person", () => (method: string, url: string, body?: unknown) => call(method, url, body)],
  ])("lets %s write another department's folder and another agent's file", async (_who, who) => {
    expect((await create(who(), "departments/platform/open", "Allowed")).status).toBe(201);
    expect((await create(who(), "employees/route-worker", "Allowed")).status).toBe(201);
  });

  it("leaves a scoped session under its own narrower rule", async () => {
    expect((await create(scoped, "departments/side-project", "Mine")).status).toBe(201);
    expect((await create(scoped, "company", "Elsewhere")).body.error).toMatch(/Notes are written only under knowledge\/departments\/side-project\//);
  });
});

describe("with memory off", () => {
  it("refuses nothing that was written before", async () => {
    memory = false;
    expect((await call("GET", "/api/features")).body.memoryEnabled).toBe(false);
    expect((await create(agent, "departments/platform", "As before")).status).toBe(201);
    expect((await create(agent, "employees", "route-worker")).body.note.path).toBe("knowledge/employees/route-worker-2.md");
    const current = (await call("GET", `/api/notes/read?path=${theirFile.path}`)).body.note;
    expect((await append(agent, current)).status).toBe(200);
  });
});
