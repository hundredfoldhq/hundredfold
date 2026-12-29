import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { api, ctx, dbModule, makeReq, makeRes, operatorHeaders, store } from "./helpers/work-items-route-harness.js";
import { setDepartmentArchived } from "../../work-items/department-archive.js";
import { handleDepartmentMoveApi } from "../work-item-department-move-api.js";

/**
 * The department move under a closed `gateway.todoDepartments` policy and against
 * archived departments: the pen's refusals, answered from the move route. Then the
 * partial answer: a sub-task the writer refuses is reported, and the rest still move.
 */
beforeAll(() => {
  fs.writeFileSync(
    path.join(process.env.HUNDREDFOLD_HOME!, "config.yaml"),
    "engines:\n  default: claude\n  claude: {}\ngateway:\n  port: 8123\n  host: 127.0.0.1\n  todoDepartments:\n    allowed: [labs, hundredfold, general]\n    default: general\n",
    "utf8",
  );
});

async function move(id: string, body: unknown) {
  const cap = makeRes();
  await api.handleApiRequest(makeReq("POST", `/api/work-items/${id}/department`, body, operatorHeaders), cap.res, ctx);
  return cap;
}

describe("department move: policy and archive", () => {
  it("refuses a department the closed set does not list, with the pen's typed 400, and moves nothing", async () => {
    const root = store.createWorkItem({ title: "Closed set", department: "general" });
    const child = store.createWorkItem({ title: "Closed set child", parentId: root.id });
    const refused = await move(root.id, { department: "marketing", includeSubtasks: true });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("todo_invalid_department");
    expect(String(refused.body.error)).toContain("labs, hundredfold, general");
    expect([store.getWorkItem(root.id)?.department, store.getWorkItem(child.id)?.department]).toEqual(["general", "general"]);
  });

  it("moves into a listed department, tree and all", async () => {
    const root = store.createWorkItem({ title: "Listed", department: "general" });
    const child = store.createWorkItem({ title: "Listed child", parentId: root.id });
    const moved = await move(root.id, { department: "hundredfold", includeSubtasks: true });
    expect(moved.status).toBe(200);
    expect(moved.body.moved.map((entry: { id: string }) => entry.id)).toEqual([root.id, child.id]);
    expect(moved.body.idsChanged).toBe(false);
    expect(store.getWorkItem(child.id)).toMatchObject({ id: child.id, department: "hundredfold" });
  });

  it("refuses an archived department with a 409 and moves nothing", async () => {
    setDepartmentArchived(dbModule.initDb(), "labs", true, "JIN");
    try {
      const root = store.createWorkItem({ title: "Into archive", department: "general" });
      const refused = await move(root.id, { department: "labs" });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: "todo_department_archived", department: "labs" });
      expect(store.getWorkItem(root.id)?.department).toBe("general");
    } finally {
      setDepartmentArchived(dbModule.initDb(), "labs", false, "JIN");
    }
  });
});

describe("department move: a sub-task the writer refuses", () => {
  it("is reported with its reason while the Todo and the other sub-tasks still move", async () => {
    const root = store.createWorkItem({ title: "Partial", department: "general" });
    const fine = store.createWorkItem({ title: "Fine child", parentId: root.id });
    const stuck = store.createWorkItem({ title: "Stuck child", parentId: root.id });
    const cap = makeRes();
    const pen = (item: { id: string; version: number }, patch: { department?: string | null }, opts: { expectedVersion: number; actor: string }) => {
      if (item.id === stuck.id) return { ok: false as const, status: 409, body: { error: `${item.id} is held by someone who may not follow it`, code: "department-boundary", holders: [{ todo: item.id, assignee: "someone" }] } };
      store.updateWorkItemConditional(item.id, patch, opts);
      return { ok: true as const };
    };
    const handled = await handleDepartmentMoveApi(
      makeReq("POST", `/api/work-items/${root.id}/department`, { department: "hundredfold", includeSubtasks: true }, operatorHeaders),
      cap.res,
      { method: "POST", pathname: `/api/work-items/${root.id}/department`, url: new URL(`http://localhost/api/work-items/${root.id}/department`) },
      { resolveCaller: () => ({ kind: "operator" }), commit: pen, refuseDetached: () => false, named: () => null },
    );
    expect(handled).toBe(true);
    expect(cap.status).toBe(200);
    expect(cap.body.moved.map((entry: { id: string }) => entry.id)).toEqual([root.id, fine.id]);
    expect(cap.body.refused).toEqual([{ id: stuck.id, title: "Stuck child", error: `${stuck.id} is held by someone who may not follow it`, code: "department-boundary", holders: [{ todo: stuck.id, assignee: "someone" }] }]);
    expect(cap.body.leftBehind).toEqual([]);
    expect(store.getWorkItem(stuck.id)?.department).toBe("general");
  });
});
