import { linkSession } from "../../work-items/store.js";
import { transition } from "../../work-items/transitions.js";
import type { CaseBuilder, Fx, Req } from "./department-scope-matrix-cases.js";
import { unknownOf } from "./department-scope-matrix-cases.js";

/**
 * The decision routes in the scoped-caller table. Asking is held to the caller's own department like any per-Todo write
 * (a Todo outside it reads as one that does not exist); withdrawing is the asker's own act, so the asker check is the whole
 * gate; answering and reading are people's, and refused outright.
 */

const OPTIONS = [{ label: "Ship it" }, { label: "Hold" }];
const ask = (workItemId?: string): Req => ["POST", "/api/decisions", { question: "Which way?", options: OPTIONS, ...(workItemId ? { workItemId } : {}) }];

/** A Todo in D that `fx.self` is executing: the one standing from which it may ask on it. */
function executedBySelf(fx: Fx) {
  const item = fx.mine();
  linkSession(item.id, fx.self.id);
  transition(item.id, "executing", "operator", { manual: true });
  return item;
}

export const DECISION_CASES: Record<string, CaseBuilder> = {
  "POST /api/decisions": (fx) => {
    const item = executedBySelf(fx);
    const theirs = fx.theirs();
    const unknown = unknownOf(theirs.id);
    return { allow: ask(item.id), allowStatus: 201, refuse: { kind: "unknown", req: ask(theirs.id), like: ask(unknown), ids: [theirs.id, unknown] } };
  },
  "POST /api/decisions/:id/withdraw": () => ({
    allow: ["POST", "/api/decisions/dec_000000000000/withdraw", {}],
    allowStatus: 404,
    refuse: [
      { kind: "forbidden", req: ["POST", "/api/decisions/dec_000000000000/answer", { option: 1, surface: "chat" }], reason: /decisions are answered by people is outside department "side-project"/ },
      { kind: "forbidden", req: ["GET", "/api/decisions/dec_000000000000"], reason: /decisions are answered by people is outside department "side-project"/ },
    ],
  }),
};
