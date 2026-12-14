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
next message, a pre-login handoff for logins the gateway runs itself, a login label in the chat, and the same check for Codex (OpenCode later).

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
| `packages/hundredfold/src/sessions/registry.ts:1271` / `:1279` | `nextEngineSessionFields`: spreads the previous ref, then sets the new id, so a new id would inherit the old owner | Changed: a new id drops the inherited owner; the owner comes in `meta` from the filer (FR-002a) |
| `packages/hundredfold/src/sessions/turn/completion.ts:112` | Files the turn's id | Passes the spawn identity carried on the plan |
| `packages/hundredfold/src/sessions/turn/auto-compact.ts:184` | Files the id a cold compaction returns | Same process identity as the turn |
| `packages/hundredfold/src/sessions/fallback-walk.ts:270` | Files a substitute's id | The substitute's spawn identity |
| `packages/hundredfold/src/sessions/rate-limit-handler.ts:138` / `:363` | Files the limited run's and the retry's ids | The spawn identity of each run |
| `packages/hundredfold/src/gateway/api.ts:5212` | SessionStart hook files the id: the only filer for terminal-view spawns | The identity the PTY was spawned with, kept on the engine's PTY record |
| `packages/hundredfold/src/sessions/engine-override.ts:145` | Re-files the mirror id when an override parks it | Keeps that ref's owner (FR-002b) |
| `packages/hundredfold/src/sessions/engine-override-revert.ts:219` | Re-files the mirror id on revert | Keeps that ref's owner (FR-002b) |
| `packages/hundredfold/src/gateway/api.ts:2342` / `:2345` | `POST /api/sessions/:id/duplicate`: forks `source.engineSessionId` (the mirror) and files the forked id | Reads through the slot, checks the owner, stamps the source owner on the fork (FR-011, FR-011a) |
| `packages/hundredfold/src/sessions/fork.ts:70` / `:140` / `:166` | `forkClaudeSession`: `--resume <id> --fork-session` on the source profile, no proxy; waits 60 s for the new transcript | Not reached on a mismatch (today it meets the account dialog and the route 500s) |
| `packages/hundredfold/src/sessions/fork.ts:253` | `forkCodexSession`: rollout copy | Phase 6 |
| `packages/hundredfold/src/connectors/telegram/auth-providers.ts:60` / `:74` | `/auth_claude` and `/auth_codex` run `claude auth login --claudeai` and `codex login --device-auth` on the gateway's own profile | The pre-login handoff hooks here (FR-032) |
| `packages/hundredfold/src/connectors/telegram/auth.ts:171` | The login PTY spawns with the gateway's own env: the default profile, whose `oauthAccount` lives in the home directory's `.claude.json` | Gains a staging `CLAUDE_CONFIG_DIR` / `CODEX_HOME`, then the move (FR-032a) |
| `packages/hundredfold/src/engines/claude-transcript-path.ts:36` | Transcripts live under each profile's own config dir | Why the owner-profile compaction copies the transcript, and why it is same-host only |
| `packages/hundredfold/src/sessions/turn/preflight.ts:144` | Turn plan reads `resumeRef` for the resume id | Check + handoff decision |
| `packages/hundredfold/src/sessions/turn/preflight.ts:336` | Fresh start after a lost conversation: pastes a transcript of the session | Replaced for the other-login case (FR-023) |
| `packages/hundredfold/src/sessions/turn/auto-compact.ts:219` / `:410` | Cold auto-compaction resumes `plan.resumeNativeId`; refusal for another account | Covered by the preflight check (runs before it) |
| `packages/hundredfold/src/sessions/turn/runner.ts:169` | Reactive path: other-account failure → clear, notice, fresh start | Kept as backstop; routes into the new handoff |
| `packages/hundredfold/src/engines/claude-interactive.ts:2732` | Warm PTY on the account dialog is released before a paste | Extended: release a warm PTY whose spawn login is not the profile's login now |
| `packages/hundredfold/src/engines/claude-interactive.ts:2997` / `:3028` | Dialog detection after a resumed spawn → `refuseResume(conversationOnAnotherAccountFailure)` | Kept as the remote backstop; same typed failure for the new pre-spawn refusal |
| `packages/hundredfold/src/engines/claude-interactive.ts:3266` / `:3277` | Local spawns with a proxy port set `ANTHROPIC_BASE_URL` to the stream proxy, alongside `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1`; Claude Code then skips its own account check | The reason the gateway must check locally; R1 reproduces with both set |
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
| `packages/hundredfold/src/engines/claude-transcript-path.ts:36` | `findSessionTranscript(id, profile)` | Local owner backfill, and the source of the compaction copy |
| `packages/hundredfold/src/engines/remote-transcript-context.ts:48` | `remoteTranscriptTailCommand`: ssh tail of a remote transcript | Remote owner backfill (one more `grep` in the same command) |
| `packages/hundredfold/src/sessions/pending-switch.ts:26` / `:110` | Pending switch and `recordCompactionOutcome`: compacts on the session's **current** target, where the transcript is, as a queued turn | Not reused as is: the handoff compacts on another profile, outside the turn queue. Only the summary reader is reused |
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
  Whether some other setting restores Claude Code's check behind the proxy (with or without
  the first-party flag) is R5. If one does, it becomes a second backstop, not a
  replacement for the gateway's check, which is the only one that can hand over properly.
- **Compacting on the owner's profile by resuming in place.** That profile has no copy of
  the transcript. Running it as a queued turn would also send it through preflight, where
  the new check would turn it into another handoff.
- **Copying a transcript across hosts for a compaction.** Moves one login's history over
  the network for a rare case; same-host only.

## Constitution Check

- **I (no upstream)**: nothing goes upstream. Pass.
- **II (self-running)**: removes an operator chore and a silent leak. Pass.
- **III (verify the premise)**: the silent local crossing is stated in the merged
  account-dialog work's own live notes; phase 0 reproduces it on `main` before any code
  (R1), with the command and output in research.md. The design holds whether or not R1
  confirms it, since the remote stall and the duplicate 500 stand on their own. Only the
  priority of the first slice depends on R1.
- **IV (footprint)**: rung 1 only: fields on existing records, the existing watch pass, the
  existing compaction flow and notice channel. No MCP tool, no manifest change.
- **V (no speculative infrastructure)**: one owner field, one check function with ten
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
| 1 | Know the owner | Identity readers (local, remote); `owner` on `EngineSessionRef`; spawn identity carried to all 8 filing sites; new id drops the inherited owner, re-files keep it; lazy transcript backfill (local and remote) on Claude's own record rule (R3); crossing logged | 2.5 | 0, pending slot fix merged |
| 2 | Guard every resume | `checkResumeOwner()` on the ten paths; rate-limit retry and duplicate read through slots; duplicate of a mismatched thread makes a pointer-only copy; engine-level pre-spawn refusal (owner from the plan, else the local transcript); warm PTY released on login mismatch; terminal view refuses | 3 | 1 |
| 3 | The handoff | Mismatch → find a same-host profile on the owner login with capacity → one-off compaction there (transcript copied into its projects dir, no proxy, outside the turn queue, summary read, copy deleted) → new conversation with summary + pointer; else pointer only; retire old id; `login-handoff` notice; reactive path routed here; transcript paste removed for this case | 4.5 | 2 |
| 4 | Notice it early | Watch pass records per-profile fingerprints, marks sessions `handoff owed`, releases warm PTYs; config reload does the same | 1.5 | 2 |
| 4b | Pre-login handoff | `/auth_claude` and `/auth_codex` log in to a staging dir and verify there; compare identities; same login moves in untouched; another login: release warm PTYs, compact the D7 set in place under the old login (throttled, running turns waited on, timeout), keep pre-login summaries, hold their turns, then move `.credentials.json` and merge `oauthAccount`; keychain platforms fall back (R6) | 2.5 | 3 |
| 5 | Show it | Session API login label + owed flag (operator only); chat header chip; notice rendering | 1 | 3 |
| 6 | Codex | Owner from `auth.json` account id (API key: unknown); check before rollout resume and rollout fork; pointer-only handoff | 1.5 | 2 |
| 7 | Integration | Live run: local and remote sessions, two profiles swapped, warm and cold, terminal view, usage-limit retry, duplicate, `/auth_claude` same and other login; evidence on the PR | 1.5 | 3–6 |

Total: about 19 days of senior work, plus principal integration and QA. Phases 4, 5 and
6 run in parallel after 2; 4b after 3. OpenCode (per-provider credentials) is a follow-up
(D5).

**First shippable slice**: phases 1 + 2 (with the handoff's pointer-only branch from 3).
That alone stops the silent local leak (if R1 confirms it), the remote stall and the
duplicate 500. The compaction branch and the pre-login handoff improve what crosses.
For an in-place re-sign outside the gateway the context is lost either way.

### Phase 0 research items

- **R1**: reproduce the silent local crossing on `main`: a local session (proxy on,
  `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1` set, as the gateway spawns it), its
  profile's credentials swapped to another login, the next turn resumes without a dialog.
  Record the transcript's `session-owner` lines before and after (does Claude Code append
  the new login?).
- **R2**: does a kept-warm process pick up a re-signed profile at its next token refresh
  and continue as the new login? Decides whether Phase 4 must release warm PTYs at once
  or the turn-time check is enough.
- **R3**: which fields Claude Code compares for its dialog (account only, or account and
  organization), which `session-owner` record (first or last), and where a new
  conversation's first record sits in its file (FR-002 reads it at filing), so the gateway's check
  and backfill are never laxer than Claude's. Also a key-names-only probe
  (`jq '.claudeAiOauth | keys'`, never values) of a profile's credentials before and after
  a token refresh and after a re-sign, to confirm `accountUuid` and `organizationUuid` are
  present and survive.
- **R4**: Codex `auth.json`: where the ChatGPT account id sits (id token claims vs a
  top-level field) and whether it survives token refresh.
- **R5**: whether any environment setting restores Claude Code's account check behind a
  custom base URL (with and without the first-party flag).
- **R6**: whether `claude auth login` and `codex login` honour a staging config directory
  and leave a login that can be moved into place, on Linux (files) and macOS (keychain,
  keyed by config dir). For Claude that means both `.credentials.json` and `.claude.json`'s
  `oauthAccount`, and the gateway's own profile keeps the latter in the home directory's
  `.claude.json`. Also: whether a running Claude process writes a stale `oauthAccount` back
  over a merged one, which decides whether the label check in FR-032a is needed or only
  defensive.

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
- **Owner stamped wrong at a race between login read and spawn.** A single pre-spawn
  read can stamp a login that was not the creator's. With a re-sign back again before the
  next turn, that resumes another login's conversation silently. FR-002 closes this:
  - a local owner comes from the transcript's own record;
  - otherwise the owner comes from two reads that must agree, and is unknown if they
    disagree.

  The residue is a remote spawn where the profile is re-signed and then signed back
  between the two reads. Claude Code's own dialog (no proxy remotely) catches that. A
  wrong stamp is not corrected later, because backfill reads only unknown owners. So the
  stamping rules (FR-002, FR-002a, FR-002b) are tested at every filing site.
- **The pre-login handoff delays a login and holds turns.** Bounded by the D7 cap and a
  timeout. A compaction that fails, or a session whose running turn outlasts the wait, is
  skipped and gets a pointer-only handoff. Turns for compacted sessions are held until the
  move completes or is abandoned (US4.4a), so a summary never goes stale under a turn that
  continued on the old login.
- **Merging `oauthAccount` into a `.claude.json` that running processes rewrite.** Merged
  key-only on a fresh read; identity never depends on it (FR-032a).
- **The compaction's transcript copy.** Written into another profile's projects dir and
  deleted after, including on failure and on a gateway restart (a startup sweep of copies
  the gateway left).
- **API-key logins** have no owner, so they get no protection. Stated, not hidden (spec
  Edge Cases).

## Delivery

The principal orchestrates: phases 1, 2, 3 in sequence to the senior, each its own Todo
with senior QA; 4, 5, 6 in parallel once 2 lands, 4b once 3 lands; integration and the live run by the
principal with principal QA, on an integration branch with one PR to `main`.
