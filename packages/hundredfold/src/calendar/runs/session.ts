import { initDb } from "../../shared/db.js";
import { holdDecision } from "../../sessions/held/standing.js";
import type { HeldGrant } from "../../sessions/held/held-sessions.js";
import fs from "node:fs";
import path from "node:path";
import type { ApiContext } from "../../gateway/api.js";
import { spawnSession, type SpawnSessionInput, type SpawnSessionOutcome } from "../../gateway/spawn-session.js";
import { ownerSlots } from "../google/boards.js";
import { asNoteBehind, NOBODY_BEHIND } from "../privacy/session-people.js";
import { SKILLS_DIR, TEMPLATE_DIR } from "../../shared/paths.js";
import { RUN_SESSION_KEY_PREFIX } from "./confine.js";
import type { Runner } from "./gates.js";
import type { RunTrigger } from "./store.js";

/** A run's session, started through the gateway's one spawn (plan §3): an ordinary session with a confined toolset. */

const SKILL = path.join("calendar-scheduler", "SKILL.md");

/** The shipped skill's body: the instance's synced copy, else the one in the package. */
function skillBody(): string {
  const read = (root: string): string | undefined => {
    try {
      return fs.readFileSync(path.join(root, SKILL), "utf-8");
    } catch {
      return undefined;
    }
  };
  const text = read(SKILLS_DIR) ?? read(path.join(TEMPLATE_DIR, "skills")) ?? "";
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}

export interface RunPrompt {
  runId: string;
  owner: string;
  trigger: RunTrigger;
  /** The owner's rules, from the body of their config file. */
  rules: string;
}

export function runPrompt({ runId, owner, trigger, rules }: RunPrompt): string {
  return [
    skillBody(),
    `## This run\n\n- Run: ${runId}\n- Calendar: ${owner}\n- Why now: ${trigger}`,
    `## The owner's rules\n\n${rules || "None written."}`,
  ].join("\n\n");
}

export type Spawn = (input: SpawnSessionInput) => Promise<SpawnSessionOutcome>;

export const gatewaySpawn = (context: ApiContext): Spawn => (input) => spawnSession(context, input);

/** `onCreated` ties the session to its run's row, which is what decides who may read it (call C38). */
export function spawnInput(prompt: RunPrompt, runner: Runner, onCreated: (sessionId: string) => void): SpawnSessionInput {
  const { runId, owner } = prompt;
  // Neither is made from the prompt, which holds the owner's rules.
  const title = `Calendar run (${prompt.trigger})`;
  return {
    prompt: runPrompt(prompt),
    title,
    promptExcerpt: title,
    onCreated,
    employee: runner.employee?.name ?? null,
    engine: runner.engine,
    ...(runner.model ? { model: runner.model } : {}),
    ...(runner.effort ? { effortLevel: runner.effort } : {}),
    // The gateway starts it by itself, for the owner's own settings.
    behind: NOBODY_BEHIND,
    // For notes, the run works from the owner's own settings and rules.
    noteBehind: asNoteBehind([owner]),
    // Which reaches the owner's own employees, and no other person's, as it starts (call C86).
    starter: runStarter(owner),
    // It acts for the calendar's owner and nobody else (FR-073).
    requester: { person: owner, source: "calendar_run", scopeBoard: null },
    // A limited engine is waited for, never swapped for one the run cannot be confined on.
    fallbackMode: "auto-resume",
    provenance: { source: "calendar", sourceRef: `${RUN_SESSION_KEY_PREFIX}${runId}` },
    userId: "system",
    // A run on a board member's calendar is held, as their chats are, with its own two tools as its list.
    ...heldRun(owner),
  };
}

/**
 * The hold of a run on this calendar: its owner's standing as the run is made decides it. An owner who is no longer an
 * active account, or a standing that cannot be read, makes no run: the error stops the session being made.
 */
/** Which reaches the owner's own employees, and no other person's, as the run starts (call C86): the calendar's own slots, read when it starts. */
export const runStarter = (owner: string): { kind: "run"; slots: string[] } => ({ kind: "run", slots: ownerSlots(initDb(), owner) });

function heldRun(owner: string): { held?: HeldGrant } {
  const decision = holdDecision(initDb(), owner, "calendar-run");
  if (decision.kind === "refuse") throw new Error(`The run is not started: ${decision.reason}`);
  return decision.kind === "held" ? { held: decision.grant } : {};
}
