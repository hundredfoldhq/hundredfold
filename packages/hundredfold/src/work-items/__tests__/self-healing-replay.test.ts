import { describe, expect, it } from "vitest";
import {
  classifyRecovery,
  GENERIC_OPERATOR_REASON,
  mayReplaceRecoveryLane,
} from "../recovery.js";

/**
 * Replay: the audit's representative incidents, written as classifier
 * contracts before any recovery writes exist. Generic fixture ids only.
 */

describe("historical incident replay — classifier", () => {
  it("transient quota block classifies as recovering, not operator", () => {
    const verdict = classifyRecovery({
      todo: { id: "TSK-1", status: "blocked", assignee: "platform-worker", source: "session" },
      lastRun: {
        id: "run_old",
        outcome: "rate_limited",
        error: "Usage limit exceeded; try again at 2026-08-27T12:00:00.000Z",
        endedAt: "2026-08-20T12:00:00.000Z",
      },
    });
    expect(verdict).toMatchObject({ class: "transient", lane: "recovering" });
  });

  it("a spent prepaid balance reaches the manager: no clock refills it, so it is not recovering", () => {
    const verdict = classifyRecovery({
      todo: { id: "TSK-1b", status: "blocked", assignee: "platform-worker", source: "session" },
      lastRun: {
        id: "run_old",
        outcome: "failed",
        error: "opencode account is out of credit: Error: provider.quota: Insufficient balance. Top up at https://example.com/billing. (HTTP 402)",
        endedAt: "2026-08-20T12:00:00.000Z",
      },
    });
    expect(verdict).toMatchObject({ class: "code", lane: "manager" });
  });

  it("code failure routes to manager, not operator", () => {
    const verdict = classifyRecovery({
      todo: { id: "TSK-2", status: "blocked", assignee: "platform-worker", source: "session" },
      lastRun: {
        id: "run_old",
        outcome: "crashed",
        error: "the build step exited with code 1",
        endedAt: "2026-08-20T12:00:00.000Z",
      },
    });
    expect(verdict).toMatchObject({ class: "code", lane: "manager" });
  });

  it("security/auth-terminal is manager, not a clock retry", () => {
    const verdict = classifyRecovery({
      todo: { id: "TSK-4", status: "blocked", assignee: "platform-worker", source: "session" },
      lastRun: {
        id: "run_old",
        outcome: "crashed",
        error: "401 Unauthorized: invalid api key",
        endedAt: "2026-08-20T12:00:00.000Z",
      },
    });
    expect(verdict).toMatchObject({ class: "security", lane: "manager" });
  });

  it("ordinary backlog never classifies as recovering", () => {
    const verdict = classifyRecovery({
      todo: { id: "TSK-6", status: "backlog", assignee: null, source: "human" },
    });
    expect(verdict.lane).not.toBe("recovering");
    expect(verdict.class).toBe("operator");
  });

  it("execution past the 4h timeout with a dead session is manager, and the same run keeps it there while the session lives", () => {
    const stalled = {
      todo: { id: "TSK-17", status: "executing", assignee: "platform-worker", source: "workflow" },
      openRun: { startedAt: "2026-08-20T12:00:00.000Z", sessionInFlight: false },
      now: new Date("2026-08-20T17:00:00.000Z"),
    };
    expect(classifyRecovery(stalled)).toMatchObject({ class: "code", lane: "manager" });
    expect(classifyRecovery({ ...stalled, openRun: { ...stalled.openRun, sessionInFlight: true } }).lane).toBe("operator");
  });

  // in_review is the operator's desk: an unassigned Todo there waits on the
  // operator, so it is no manager's leftover.
  it("an in_review Todo with no assignee is not put on Manager attention", () => {
    const verdict = classifyRecovery({ todo: { id: "TSK-18", status: "in_review", assignee: null, source: "workflow" } });
    expect(verdict).toMatchObject({ lane: "operator", reason: GENERIC_OPERATOR_REASON });
  });
});

describe("mayReplaceRecoveryLane", () => {
  const generic = { class: "operator" as const, lane: "operator" as const, reason: GENERIC_OPERATOR_REASON };
  const leftover = { class: "code" as const, lane: "manager" as const, reason: "the attempt failed in the work itself" };
  const operatorOnly = { class: "operator" as const, lane: "operator" as const, reason: "a specific decision only the operator can make" };

  it("a generic fallback cannot downgrade an unresolved manager lane", () => {
    expect(mayReplaceRecoveryLane({ lane: "manager" }, generic, "in_review")).toBe(false);
    expect(mayReplaceRecoveryLane({ lane: "recovering" }, generic, "blocked")).toBe(false);
  });

  it("a specific leftover manager verdict may refresh the row", () => {
    expect(mayReplaceRecoveryLane({ lane: "manager" }, leftover, "in_review")).toBe(true);
  });

  it("operator-only authority may replace manager (Needs you)", () => {
    expect(mayReplaceRecoveryLane({ lane: "manager" }, operatorOnly, "in_review")).toBe(true);
  });

  it("a generic fallback may replace a manager row whose verdict is no longer given", () => {
    for (const reason of ["approved landing is still open", "in review with no assignee to answer for it"]) {
      expect(mayReplaceRecoveryLane({ lane: "manager", reason }, generic, "in_review")).toBe(true);
    }
    expect(mayReplaceRecoveryLane({ lane: "manager", reason: "the attempt failed in the work itself" }, generic, "in_review")).toBe(false);
  });

  it("a resolved Todo may drop a stale manager row", () => {
    expect(mayReplaceRecoveryLane({ lane: "manager" }, generic, "done")).toBe(true);
    expect(mayReplaceRecoveryLane({ lane: "manager" }, generic, "cancelled")).toBe(true);
  });
});

describe("an agent-addressed review", () => {
  it("is manager attention naming the addressee, and only while it is in review", () => {
    const todo = { id: "TSK-19", status: "in_review", assignee: "child-worker", source: "workflow" };
    const verdict = classifyRecovery({ todo, reviewAddressee: "parent-owner" });
    expect(verdict).toMatchObject({ lane: "manager", class: "operator" });
    expect(verdict.reason).toContain("parent-owner");
    expect(classifyRecovery({ todo }).lane).toBe("operator");
    expect(classifyRecovery({ todo: { ...todo, status: "backlog" }, reviewAddressee: "parent-owner" }).lane).toBe("operator");
  });

  it("may be replaced by the generic operator verdict once the review goes back to the operator", () => {
    const generic = { class: "operator" as const, lane: "operator" as const, reason: GENERIC_OPERATOR_REASON };
    const addressed = classifyRecovery({ todo: { id: "TSK-19", status: "in_review", assignee: null, source: "workflow" }, reviewAddressee: "parent-owner" });
    expect(mayReplaceRecoveryLane({ lane: addressed.lane, reason: addressed.reason }, generic, "in_review")).toBe(true);
  });
});
