import { describe, expect, it } from "vitest";
import { checkHeldAgentPermissions } from "../opencode-check.js";

const TOOLS = ["hundredfold_held_check"];
const rule = (action: string, effect: string, resource = "*") => ({ action, resource, effect });
const engineDefaults = [rule("*", "allow"), rule("read", "ask", "*.env")];
const agent = [...engineDefaults, rule("*", "deny"), rule("hundredfold_held_check", "allow"), rule("browser", "deny")];

describe("the read-back of a held opencode session's permissions", () => {
  it("passes the agent's list alone, and with the session's own denials", () => {
    expect(checkHeldAgentPermissions(agent, [], TOOLS)).toEqual({ ok: true });
    expect(checkHeldAgentPermissions(agent, [rule("question", "deny")], TOOLS)).toEqual({ ok: true });
  });

  it("counts an ask for a listed tool as an allow of it", () => {
    expect(checkHeldAgentPermissions([...engineDefaults, rule("*", "deny"), rule("hundredfold_held_check", "ask")], [], TOOLS)).toEqual({ ok: true });
  });

  it("is loose when a session's own rule, read after the agent's, allows more", () => {
    expect(checkHeldAgentPermissions(agent, [rule("*", "allow")], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldAgentPermissions(agent, [rule("another_tool", "allow")], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldAgentPermissions(agent, [rule("another_tool", "ask")], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
  });

  it("is loose when an allow is by pattern and not by the tool's exact name", () => {
    expect(checkHeldAgentPermissions([...engineDefaults, rule("*", "deny"), rule("hundredfold_*", "allow")], [], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
  });

  it("is loose when no rule denies every action, and when something is allowed after the last deny of everything", () => {
    expect(checkHeldAgentPermissions(engineDefaults, [], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldAgentPermissions(agent, [rule("*", "deny"), rule("*", "allow")], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
  });

  it("is only slow when there is no agent yet, or an answer with nothing in it", () => {
    expect(checkHeldAgentPermissions(undefined, undefined, TOOLS)).toMatchObject({ ok: false, kind: "slow" });
    expect(checkHeldAgentPermissions([], undefined, TOOLS)).toMatchObject({ ok: false, kind: "slow" });
  });

  it("is loose when the session's permissions cannot be read, or the answer has none", () => {
    expect(checkHeldAgentPermissions(agent, "none", TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldAgentPermissions(agent, undefined, TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldAgentPermissions(agent, null, TOOLS)).toMatchObject({ ok: false, kind: "loose" });
  });

  it("is loose when an answer holds anything that is not a rule, and does not drop it unseen", () => {
    expect(checkHeldAgentPermissions(agent, [rule("question", "deny"), "allow everything"], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldAgentPermissions(agent, [rule("question", "deny"), null], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldAgentPermissions([...agent, 3], [rule("question", "deny")], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldAgentPermissions("rules", [rule("question", "deny")], TOOLS)).toMatchObject({ ok: false, kind: "loose" });
  });
});
