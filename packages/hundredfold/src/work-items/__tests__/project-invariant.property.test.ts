import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brokenMemberships, type ProjectStore } from "./project-fixtures.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-project-property-"));

/** SC-003: no write that can change a Todo's department or parent leaves a Todo in another department's project. */

const SEED = 20_261_224;
const STEPS = 1_500;
/** `sealed` is confined, so its sub-Todos move with their root by the department guard's own write. */
const DEPARTMENTS = ["platform", "growth", "design", "sealed"] as const;

let s: ProjectStore;
let projectIds: string[] = [];

beforeAll(async () => {
  s = await (await import("./project-fixtures.js")).loadProjectStore();
  const scope = await import("../department-scope.js");
  scope.setDepartmentScopeResolver((department) => (department === "sealed" ? "scoped" : "open"));
  scope.setEmployeeDepartmentResolver((employee) => employee.split("-")[0]);
  projectIds = DEPARTMENTS.flatMap((department) => [s.project(department, "One").id, s.project(department, "Two").id]);
});

/** mulberry32: a small seeded generator, so a failing run can be run again. */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Step { name: string; args: unknown[]; run(): unknown }

function step(random: () => number, ids: string[]): Step {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const department = () => pick([...DEPARTMENTS, null]);
  const project = () => pick([...projectIds, null, undefined]);
  const version = (id: string) => s.store.getWorkItem(id)!.version;
  const make = (name: string, args: unknown[], run: () => unknown): Step => ({ name, args, run });
  const id = ids.length > 0 ? pick(ids) : undefined;
  if (!id || random() < 0.18) {
    // The depth cap is another rule's refusal, so a sub-Todo is only made where one fits.
    const under = id && random() < 0.4 && s.store.getWorkItem(id)!.depth < s.store.MAX_SUBTASK_DEPTH ? { parentId: id } : {};
    const input = { title: "t", department: department(), projectId: project(), ...under };
    if ("parentId" in input) delete (input as { department?: unknown }).department;
    return make("create", [input], () => ids.push(s.store.createWorkItem(input).id));
  }
  const writes: Array<() => Step> = [
    () => {
      const input = { department: department(), projectId: project() };
      return make("edit", [id, input], () => s.store.updateWorkItemConditional(id, input, { expectedVersion: version(id) }));
    },
    () => {
      const input = { department: department() };
      return make("update", [id, input], () => s.store.updateWorkItem(id, input));
    },
    () => {
      const into = pick(DEPARTMENTS);
      const who = pick([`${into}-agent`, "@operator", null]);
      return make("assign", [id, who, into], () => s.transitions.assignWorkItem(id, who, who === null ? null : into));
    },
    () => {
      const parent = pick(ids);
      return make("reparent", [id, parent], () => s.reparent.reparentWorkItem(id, parent));
    },
    () => make("detach", [id], () => s.reparent.reparentWorkItem(id, null)),
    () => {
      const to = pick([...projectIds, null]);
      return make("set", [id, to], () => s.membership.setWorkItemProject(id, to, "operator"));
    },
  ];
  return pick(writes)();
}

/** A write the rules turn down is part of the run; anything else is a defect. */
const EXPECTED = new Set(["ProjectError", "DepartmentBoundaryError", "ReparentError", "TransitionError"]);

describe("a Todo is never in a project of another department, after any sequence of writes", () => {
  it(`holds over ${STEPS} random writes (seed ${SEED})`, () => {
    const random = generator(SEED);
    const ids: string[] = [];
    const trail: string[] = [];
    const applied = new Map<string, number>();
    for (let n = 0; n < STEPS; n++) {
      const next = step(random, ids);
      trail.push(`${n} ${next.name} ${JSON.stringify(next.args)}`);
      try {
        next.run();
        applied.set(next.name, (applied.get(next.name) ?? 0) + 1);
      } catch (error) {
        const name = (error as Error).constructor.name;
        if (!EXPECTED.has(name) && !name.startsWith("Reparent")) {
          throw new Error(`seed ${SEED}: ${(error as Error).message}\n${trail.join("\n")}`);
        }
        trail.push(`  refused: ${(error as Error).message}`);
      }
      const broken = brokenMemberships(s.db);
      expect(broken, `seed ${SEED}, after:\n${trail.join("\n")}\n${JSON.stringify(broken)}`).toEqual([]);
    }
    // Every kind of write went through often enough for the run to mean something.
    for (const name of ["create", "edit", "update", "assign", "reparent", "detach", "set"]) {
      expect(applied.get(name) ?? 0, `${name} applied`).toBeGreaterThan(20);
    }
    // And projects really were in play: rows come and go for every reason there is.
    const reasons = s.db.prepare("SELECT json_extract(detail, '$.reason') AS reason, COUNT(*) AS n FROM work_item_events WHERE kind = 'project_changed' GROUP BY 1").all() as Array<{ reason: string | null; n: number }>;
    expect(Object.fromEntries(reasons.map((row) => [row.reason ?? "set", row.n > 10]))).toEqual({ set: true, department_moved: true, reparented: true });
    // Every write is followed by a check of every membership, which a busy machine takes seconds over.
  }, 60_000);
});
