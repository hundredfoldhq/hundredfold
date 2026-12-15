import { notFound, json } from "../gateway/route-helpers.js";
import { createBoard, listEmployeesOn, memberActor, personalBoard, setBoardPrivacy, setEmployeeOn, type BoardHost } from "../gateway/private-boards.js";
import type { BoardAnswer } from "../calendar/privacy/boards.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { accountContext, type MemberRoute, type MemberRouteContext } from "./member-context.js";
import { readObjectBody } from "./routes-common.js";

/**
 * A member's own boards (FR-075, FR-076): their personal board, boards they make, and, on a board they own, whether it
 * is private and which employees are on it. The same changes the operator's routes make, asked by the member.
 */

const host = (ctx: MemberRouteContext): BoardHost => ({ getConfig: () => ctx.deps.getConfig() as HundredfoldConfig, emit: ctx.deps.emit });
const answer = (ctx: MemberRouteContext, result: BoardAnswer): void => json(ctx.res, result.body, result.status);

type OwnerRun = (ctx: MemberRouteContext, department: string) => void | Promise<void>;

export function privateBoardRoutes(ownerOnBoard: (run: OwnerRun) => MemberRoute["run"]): MemberRoute[] {
  return [
    { method: "GET", pattern: "/api/member/boards/personal", run: (ctx) => answer(ctx, personalBoard(host(ctx), memberActor(ctx.principal.userId))) },
    {
      method: "POST", pattern: "/api/member/boards", run: async (ctx) => {
        const body = await readObjectBody(accountContext(ctx));
        if (body) answer(ctx, createBoard(host(ctx), memberActor(ctx.principal.userId), body.name));
      },
    },
    {
      method: "PATCH", pattern: "/api/member/boards/:department/privacy", run: ownerOnBoard(async (ctx, department) => {
        const body = await readObjectBody(accountContext(ctx));
        if (body) answer(ctx, setBoardPrivacy(host(ctx), memberActor(ctx.principal.userId), department, body));
      }),
    },
    {
      method: "GET", pattern: "/api/member/boards/:department/employees",
      run: ownerOnBoard((ctx, department) => answer(ctx, listEmployeesOn(memberActor(ctx.principal.userId), department))),
    },
    ...(["PUT", "DELETE"] as const).map((method): MemberRoute => ({
      method, pattern: "/api/member/boards/:department/employees/:employee",
      run: ownerOnBoard((ctx, department) => (ctx.params.employee
        ? answer(ctx, setEmployeeOn(host(ctx), memberActor(ctx.principal.userId), department, ctx.params.employee, method === "PUT"))
        : notFound(ctx.res))),
    })),
  ];
}
