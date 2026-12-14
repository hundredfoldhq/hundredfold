# Implementation Plan: Session Login Ownership and Handoff

**Branch**: `spec/session-login-ownership` | **Date**: 2026-12-14 | **Spec**: [spec.md](./spec.md)

**Status**: Scope and phased plan for the spec gate. `research.md`, `data-model.md`,
`contracts/` and `tasks.md` follow once the spec and the open decisions are settled.

## Summary

Record the owner login of every engine conversation, check it before every resume, and
replace today's reactive "belongs to another account" recovery with a proactive handoff:
compact under the owner where it is still signed in, then open the new conversation on the
current login with the summary and a history pointer. Add an engine-level refusal so a
forgotten path cannot leak, a watch-pass trigger so login changes are noticed before the
next message, a login label in the chat, and the same check for Codex (OpenCode later).

## Technical Context

**Language/Version**: TypeScript on Node 24 (gateway), React (web).
**Storage**: the sessions table's existing `engine_sessions` JSON (per-slot refs) and
`transport_meta` JSON; no new table, no SQL migration.
**Testing**: Vitest (gateway and web); live runs on an ephemeral gateway with two Claude
profile directories whose credentials files are swapped, and a remote employee over ssh to
localhost.
**Constraints**: no new MCP tool (Constitution IV rung 1); no token is read to learn an
identity; unknown never blocks a turn.

## Existing infrastructure (Constitution VII)

Verified against `main` at 5ae42c4f8.

| Reference | What it is | Used / rejected |
|---|---|---|
| `packages/hundredfold/src/shared/types.ts:486` | `EngineSessionRef` `{id, model, effortLevel, lastSyncedAt, platformContextFingerprint}` | Gains `owner` |
| `packages/hundredfold/src/sessions/session-account.ts:160` | `threadSlot`: Claude's slot is the session's current **account key** (profile path), not the login | Kept; the owner check sits beside it, not in the key |
| `packages/hundredfold/src/sessions/session-account.ts:142` | `sessionClaudeProfile`: the profile the next turn runs as (override substitute or own) | The "current login" is this profile's identity |
| `packages/hundredfold/src/sessions/registry.ts:1259` | `getEngineSessionRef`: slot read, legacy fallback, mirror fallback at `:1262` | The mirror fallback is what the pending slot fix narrows; the owner check runs on its result |
| `packages/hundredfold/src/sessions/registry.ts:1271` | `nextEngineSessionFields`: files a new thread id into its slot | Stamps `owner` here |
| `packages/hundredfold/src/sessions/turn/preflight.ts:144` | Turn plan reads `resumeRef` for the resume id | Check + handoff decision |
| `packages/hundredfold/src/sessions/turn/preflight.ts:336` | Fresh start after a lost conversation: pastes a transcript of the session | Replaced for the other-login case (FR-023) |
| `packages/hundredfold/src/sessions/turn/auto-compact.ts:219` / `:410` | Cold auto-compaction resumes `plan.resumeNativeId`; refusal for another account | Covered by the preflight check (runs before it) |
| `packages/hundredfold/src/sessions/turn/runner.ts:169` | Reactive path: other-account failure → clear, notice, fresh start | Kept as backstop; routes into the new handoff |
| `packages/hundredfold/src/engines/claude-interactive.ts:2732` | Warm PTY on the account dialog is released before a paste | Extended: release a warm PTY whose spawn login is not the profile's login now |
| `packages/hundredfold/src/engines/claude-interactive.ts:2997` / `:3028` | Dialog detection after a resumed spawn → `refuseResume(conversationOnAnotherAccountFailure)` | Kept as the remote backstop; same typed failure for the new pre-spawn refusal |
| `packages/hundredfold/src/engines/claude-interactive.ts:3266` | Local spawns set `ANTHROPIC_BASE_URL` to the stream proxy, so Claude Code skips its own account check | The reason the gateway must check locally |
| `packages/hundredfold/src/gateway/pty-ws.ts:139` / `:152` | Terminal view passes the slot's id and calls `ensureIdleSpawn` | Check before; refuse to resume a mismatched owner |
| `packages/hundredfold/src/sessions/engine-override.ts:163` | Override hop reads the substitute's slot | Check the substitute's owner |
| `packages/hundredfold/src/sessions/engine-override-revert.ts:165` | Revert resolves the parked/own thread | Check |
| `packages/hundredfold/src/sessions/fallback-link-run.ts:115` | Fallback link passes `substitution.resumeSessionId` to `engine.run` | Covered by the hop's check and the engine-level refusal |
| `packages/hundredfold/src/sessions/switch-target.ts:207` | Switch resolver reads the saved thread for a profile | Check (a switch back onto a re-signed profile) |
| `packages/hundredfold/src/sessions/rate-limit-handler.ts:301` | Usage-limit retry resumes `currentSession.engineSessionId`, bypassing slots | Read through `getEngineSessionRef` + check (FR-011) |
| `packages/hundredfold/src/shared/process-start.ts:121` | `conversationOnAnotherAccountFailure` / `isConversationOnAnotherAccount` | Reused as the typed refusal |
| `packages/hundredfold/src/shared/claude-auth.ts:73` | `parseClaudeCredentials`: reads `claudeAiOauth` expiry fields | Extended with `accountUuid`, `organizationUuid` |
| `packages/hundredfold/src/engines/remote-logins.ts:22` / `:31` | Remote login script: reads `claudeAiOauth` on the host, prints facts only | Extended with the two ids (no token printed) |
| `packages/hundredfold/src/shared/engine-logins.ts:166` | `RemoteClaudeFacts` | Gains the identity |
| `packages/hundredfold/src/shared/engine-logins.ts:155` | `readLocalClaudeLogin` per profile | Gains the identity |
| `packages/hundredfold/src/shared/engine-logins.ts:248` | `localCodexFingerprint`: size+mtime of `auth.json` | Rejected as an owner (changes on every refresh); Codex owner reads the account id |
| `packages/hundredfold/src/sessions/login-watch.ts:193` | `checkEngineLogins`: the watch pass over every login | Records fingerprints; marks sessions on change |
| `packages/hundredfold/src/gateway/background-refresh.ts:72` | Where the watch pass is ticked | Unchanged |
| `packages/hundredfold/src/engines/claude-transcript-path.ts:36` | `findSessionTranscript(id, profile)` | Local owner backfill |
| `packages/hundredfold/src/engines/remote-transcript-context.ts:48` | `remoteTranscriptTailCommand`: ssh tail of a remote transcript | Remote owner backfill (one more `grep` in the same command) |
| `packages/hundredfold/src/sessions/pending-switch.ts:26` / `:110` | Pending switch and `recordCompactionOutcome`: the switch flow's compaction-then-start | Reused for the handoff's compaction step |
| `packages/hundredfold/src/sessions/registry.ts:1455` | `switchSessionTarget` | Not reused for the handoff: a handoff keeps the session's target and changes only the conversation |
| `packages/hundredfold/src/sessions/turn/history-pointer.ts:39` | `historyPointerPrompt`: `read_session` pointer, plus the left engine transcript's path | Reused; a login handoff omits the transcript path (FR-022) |
| `packages/hundredfold/src/sessions/sync-markers.ts:13` | `LOST_CONVERSATION_NOTICE_KIND` | New sibling kind `login-handoff` |
| `packages/hundredfold/src/mcp/session-tools.ts:526` | `compact_session` | Not changed; no new tool |

Found and rejected:

- **Keying slots by login instead of profile.** Would make the check implicit, but the
  slot key is persisted in every row, parsed by `isClaudeAccount`, and the profile key is
  what overrides and the balancer pin. Changing it is a data migration for no gain over a
  field on the ref.
- **Accepting "Copy to … and continue".** Forbidden by the requirement.
- **Removing the stream proxy's base URL to get Claude Code's own check back.** The proxy
  carries live streaming; and the dialog path is the slow reactive one this replaces.

## Constitution Check

- **I (no upstream)**: nothing goes upstream. Pass.
- **II (self-running)**: removes an operator chore and a silent leak. Pass.
- **III (verify the premise)**: the silent local crossing is stated in the merged
  account-dialog work's own live notes; phase 0 reproduces it on `main` before any code
  (R1), with the command and output in research.md.
- **IV (footprint)**: rung 1 only: fields on existing records, the existing watch pass, the
  existing compaction flow and notice channel. No MCP tool, no manifest change.
- **V (no speculative infrastructure)**: one owner field, one check function with nine
  named callers, one engine-level refusal. Retired-conversation resume (D6) is left out
  for want of a consumer.
- **VI (tests)**: the check is branching logic over identity and time; each resume path
  gets a test that fails when its call is removed (SC-004); the watch pass takes an
  injected clock and reader.
- **VII**: the table above.
- **VIII**: the comments at `preflight.ts:336`, `runner.ts:169` and
  `claude-interactive.ts:2997` describe the reactive path as the handling; they change in
  the same diff.

## Phases

Effort is for the senior developer, in working days, including tests; live runs and QA
are in the last column.

| # | Phase | Delivers | Effort | Depends on |
|---|---|---|---|---|
| 0 | Premise and research | R1–R4 below, reproduced on `main`, written to research.md; contracts for the owner field, the notice, the API field | 1 | spec gate |
| 1 | Know the owner | Identity readers (local, remote); `owner` on `EngineSessionRef`, stamped at filing; lazy transcript backfill (local and remote); last-record rule; crossing logged | 2 | 0, pending slot fix merged |
| 2 | Guard every resume | `checkResumeOwner()` on the nine paths; rate-limit retry reads through slots; engine-level pre-spawn refusal (owner from the plan, else the local transcript); warm PTY released on login mismatch; terminal view refuses | 2.5 | 1 |
| 3 | The handoff | Mismatch → find a profile on the owner login with capacity → compaction there via the switch flow → new conversation with summary + pointer; else pointer only; retire old id; `login-handoff` notice; reactive path routed here; transcript paste removed for this case | 3 | 2 |
| 4 | Notice it early | Watch pass records per-profile fingerprints, marks sessions `handoff owed`, releases warm PTYs; config reload does the same; eager handoffs only if D3 says so (throttled) | 1.5 | 2 |
| 5 | Show it | Session API login label + owed flag (operator only); chat header chip; notice rendering | 1 | 3 |
| 6 | Codex | Owner from `auth.json` account id (or API key fingerprint); check before rollout resume; pointer-only handoff | 1.5 | 2 |
| 7 | Integration | Live run: local and remote sessions, two profiles swapped, warm and cold, terminal view, usage-limit retry; evidence on the PR | 1.5 | 3–6 |

Total: about 14 days of senior work, plus principal integration and QA. Phases 4, 5 and 6
run in parallel after 2–3. OpenCode (per-provider credentials) is a follow-up (D5).

**First shippable slice**: phases 1 + 2 (with the handoff's pointer-only branch from 3).
That alone stops the silent local leak and the remote stall; the compaction branch
improves what crosses.

### Phase 0 research items

- **R1**: reproduce the silent local crossing on `main`: a local session, its profile's
  credentials swapped to another login, the next turn resumes without a dialog. Record the
  transcript's `session-owner` lines before and after (does Claude Code append the new
  login?).
- **R2**: does a kept-warm process pick up a re-signed profile at its next token refresh
  and continue as the new login? Decides whether Phase 4 must release warm PTYs at once
  or the turn-time check is enough.
- **R3**: which fields Claude Code compares for its dialog (account only, or account and
  organization), so the gateway's check is never laxer than Claude's.
- **R4**: Codex `auth.json`: where the ChatGPT account id sits (id token claims vs a
  top-level field) and whether it survives token refresh.

## Risks

- **Transcript reads are slow on long conversations.** The owner is read only when a ref
  has none (once per old conversation), scanning backwards for the last record; the
  engine-level refusal uses the plan's owner and reads the transcript only when it is
  missing. Remote backfill rides the existing ssh tail.
- **A stale remote login read (60 s cache).** A re-sign inside the window passes the
  gateway's check; Claude Code's own dialog (no proxy remotely) and the reactive path catch
  it, now routed into the proper handoff.
- **A compaction under the owner costs the owner's allowance.** Only when the owner has
  capacity (D2); never walks a fallback chain.
- **Notice spam after a bulk re-sign.** One notice per session per handoff; the watch-pass
  mark posts nothing on its own.
- **Owner stamped wrong at a race between login read and spawn.** Reconciled with the
  transcript's last record the next time it is read (FR-002); the engine-level refusal
  re-reads the profile at spawn.
- **API-key logins** have no owner, so they get no protection. Stated, not hidden (spec
  Edge Cases).

## Delivery

The principal orchestrates: phases 1, 2, 3 in sequence to the senior, each its own Todo
with senior QA; 4, 5, 6 in parallel once 2 lands; integration and the live run by the
principal with principal QA, on an integration branch with one PR to `main`.
