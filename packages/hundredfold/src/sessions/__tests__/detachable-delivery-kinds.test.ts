import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DETACHABLE_SESSION_DELIVERY_KINDS } from "../detachments.js";
import { LATERAL_STALL_DELIVERY_KIND } from "../lateral-notice-staleness.js";

/**
 * The kinds a detachment silences (G1) are listed by hand, so a kind the callback
 * module starts claiming must be decided on: silenced, or named here as one that
 * never is. Every kind the module claims is read from its source.
 */

/** What a detachment never silences, with why. */
const NEVER_SILENCED = [
  // About a delegation, sent to a manager, not to the parent that detached.
  "manager-visibility",
  // A session's own resume, restart and background-task deliveries, and the heartbeat tick, are not updates from a child.
  "self-compaction-resume",
  "gateway-restart-resume",
  "lost-background-tasks",
  "heartbeat",
];

const callbacksSource = fs.readFileSync(path.join(import.meta.dirname, "..", "callbacks.ts"), "utf8");
const claimedByCallbacks = new Set([
  ...[...callbacksSource.matchAll(/(?:callbackKind|deliveryKind):\s*"([^"]+)"/g)].map((match) => match[1]!),
  // The kind `claimParentCompletion` defaults to when no callbackKind is passed.
  ...(/options\?\.callbackKind \?\? "([^"]+)"/.exec(callbacksSource) ? [/options\?\.callbackKind \?\? "([^"]+)"/.exec(callbacksSource)![1]!] : []),
]);

describe("which delivery kinds a detachment silences", () => {
  it("reads the kinds the callback module claims", () => {
    expect([...claimedByCallbacks].sort()).toEqual([
      "delegation-completion-nudge", "delegation-completion-recovery", "manager-visibility", "parent-completion",
      "parent-external-turn", "rate-limit-resumed", "rate-limited",
    ]);
  });

  it("decides every kind the callback module claims: silenced, or deliberately not", () => {
    const undecided = [...claimedByCallbacks].filter((kind) => !DETACHABLE_SESSION_DELIVERY_KINDS.has(kind) && !NEVER_SILENCED.includes(kind));
    expect(undecided).toEqual([]);
  });

  it("silences the lateral stall notice and never the deliveries that are not updates from a child", () => {
    expect(DETACHABLE_SESSION_DELIVERY_KINDS.has(LATERAL_STALL_DELIVERY_KIND)).toBe(true);
    for (const kind of NEVER_SILENCED) expect(DETACHABLE_SESSION_DELIVERY_KINDS.has(kind)).toBe(false);
  });
});
