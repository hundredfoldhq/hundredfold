# Feature Specification: Session Login Ownership and Handoff

**Feature Branch**: `spec/session-login-ownership`

**Created**: 2026-12-14

**Status**: Draft (scope and phased plan; waiting on the spec gate)

**Input**: "The gateway must never hand a conversation that belongs to one login to Claude
running as another. It should know which engine and which login each session's
conversation is on, spot a change before resuming, and do the switch itself with a proper
handoff."

## Problem

A session keeps the id of the engine conversation it runs (`engineSessions`, one slot per
engine, and per Claude account for Claude) and resumes it on the next turn. The gateway
records **which profile** a conversation runs on, never **which login** started it. A
profile is a directory; the login inside it can change: the operator signs it in again as
another account, or an employee's `claudeConfigDir` is pointed at a directory signed in as
someone else.

What happens today when the login under a conversation changes:

- **Remote sessions stall and lose messages.** Claude Code will not `--resume` a
  conversation started on another account: it fires `SessionStart`, then waits on "This
  session belongs to another account" (default: "Exit Claude Code"). The gateway now
  detects the dialog after the spawn, leaves it with Esc, and starts a fresh conversation
  handed a pasted transcript of recent messages (`claude-interactive.ts:2997`,
  `turn/runner.ts:169`, `turn/preflight.ts:336`). That is reactive: an engine start is
  spent first, the Claude-side context is lost, and the transcript is pasted.
- **Local sessions cross accounts silently.** A local session runs Claude Code with
  `ANTHROPIC_BASE_URL` pointed at the gateway's per-process stream proxy
  (`claude-interactive.ts:3266`). With a custom base URL Claude Code skips the account
  check: it resumes the other login's conversation with no dialog and sends that history to
  the new account. Nothing in the gateway notices. This is the worse gap.
- **Slots are keyed by profile, not by login** (`session-account.ts:160`). A pending fix
  stops the single `engineSessionId` mirror from resuming another *profile's* thread. A
  profile signed in again in place keeps the same key, so nothing sees the change.
- **One resume path bypasses slots.** The usage-limit retry resumes
  `currentSession.engineSessionId` directly (`rate-limit-handler.ts:301`).
- **Duplicating a session forks the old login's conversation.** `POST
  /api/sessions/:id/duplicate` runs `claude --resume <id> --fork-session` on the source's
  current profile, reading the mirror id. On a re-signed profile it meets the dialog, and
  the route gives up after 60 s with a 500.
- **A warm process can change login under the conversation.** A kept-warm Claude process
  holds the conversation open. When the profile is signed in again, the process may pick
  up the new credentials at its next token refresh and carry on as the new account
  (to be confirmed live, research item R2).
- **Codex and OpenCode** keep their conversation history locally and resume it under any
  login, with no dialog at all.

The gateway can know beforehand. Claude Code writes a
`{"type":"session-owner","accountUuid":…,"organizationUuid":…,"via":"login"}` record into
every transcript. Each profile names the login it is signed in as without a token being
read or used: `.credentials.json` `claudeAiOauth.{accountUuid, organizationUuid}`, and
`.claude.json` `oauthAccount` for display (email, organization name). Both are verified
against Claude Code 2.1.346.

Constitution, Principle II: this moves a decision the operator makes by hand today (notice
the login changed, decide what to carry over) to the system, and stops the silent leak.

## Definitions

- **Login**: an engine identity that owns conversations. For Claude, the pair
  `(accountUuid, organizationUuid)`. Either part differing is a different login: another
  organization is a different data boundary even for the same person.
- **Owner** of a conversation: the login it was started on.
- **Current login** of a session: the login of the profile its next turn would run on
  (its own, or an override's substitute, as `sessionClaudeProfile` resolves it today).
- **Login handoff**: ending one conversation because its owner is not the current login,
  and starting the next one on the current login.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A login change never resumes the old login's conversation (Priority: P1)

The operator signs a profile in as another account. The next message to any session on
that profile, local or remote, does not resume the conversation the old account owns. It
starts a new conversation on the new login and the chat says why.

**Why this priority**: local sessions leak one account's history to another today, with
no sign. Remote sessions waste an engine start and can stall.

**Independent Test**: create a local and a remote session on profile P signed in as
login A; take a turn each; rewrite P's credentials to login B; send a message to each.
Neither engine start carries `--resume <A's id>`; both answer; each chat shows one
handoff notice.

**Acceptance Scenarios**:

1. **Given** a local session whose conversation's owner is A and whose profile is now
   signed in as B, **When** a message arrives, **Then** the turn starts a new conversation
   on B, never resumes A's, and posts a handoff notice naming both logins by label.
2. **Given** the same on a remote employee, **When** a message arrives, **Then** the same
   holds, with no "belongs to another account" dialog met.
3. **Given** a session whose conversation's owner matches the current login, **When** a
   message arrives, **Then** it resumes as today, and no notice is posted.
4. **Given** a conversation with no recorded owner, **When** it is about to be resumed,
   **Then** the owner is read from its transcript first, and the check runs on that.
5. **Given** an owner that cannot be read (transcript gone, host unreachable, API-key
   login), **When** it is about to be resumed, **Then** today's behaviour applies:
   resume, with the reactive dialog handling as the remote backstop.

---

### User Story 2 - The handoff carries the conversation's substance across (Priority: P1)

When the owner is still signed in on another profile **on the same host as the
conversation's transcript**, the gateway compacts the old conversation there, under its own
login, and opens the new conversation with that summary and a pointer to the session's
history. Otherwise the new conversation opens with the pointer alone.

A Claude transcript lives under the profile's own config directory, so another profile
cannot `--resume` it as it stands. The compaction is a separate one-off run, outside the
session's turn queue. The gateway copies the transcript into the owner profile's projects
directory, runs Claude Code there on that profile with no stream proxy, so Claude Code's
own account check also applies, sends `/compact`, reads the summary, and deletes the copy.
The original transcript is never written to. The run never goes through turn preflight,
so the ownership check cannot recurse into a second handoff.

**In-place re-sign, the common case**: when a profile is signed in again as another
account, the old owner is usually signed in nowhere. The handoff is then pointer-only and
the Claude-side context is lost, as it is today. Only the pre-login handoff (User Story 4,
D7) keeps it, by compacting before the login changes.

**Why this priority**: without it a handoff costs the session its working context.

**Independent Test**: two profiles, P1 signed in as A, P2 signed in as B. A session on P1
works a turn. Re-sign P1 as B and P2 as A. The next message runs `/compact` on the old
conversation on P2 (owner A), then the turn on P1 (now B) opens with the summary and the
pointer. With no profile on A, the turn opens with the pointer only.

**Acceptance Scenarios**:

1. **Given** the owner A is signed in on another profile with capacity, **When** a handoff
   runs, **Then** the old conversation is compacted on that profile, and the new one opens
   with the summary, the history pointer and the message.
2. **Given** the compaction fails (error, usage limit, no readable summary, timeout),
   **When** the handoff continues, **Then** it opens with the pointer only and says so in
   the notice. A compaction never walks a fallback chain.
3. **Given** A is signed in nowhere, **When** the handoff runs, **Then** it opens with the
   pointer only.
4. **Given** the owner is signed in only on another host, **When** the handoff runs,
   **Then** it is pointer-only (no cross-host transcript copy).
5. **Given** any handoff, **Then** the new conversation never receives a pasted copy of the
   old transcript, never receives the old engine transcript's file path, and Claude Code's
   "Copy to … and continue" is never chosen.

---

### User Story 3 - Every resume path is guarded (Priority: P1)

Whichever path is about to resume a conversation (a turn, a cold auto-compaction, a
kept-warm process, the terminal view, a fallback hop, a switch back, a usage-limit retry,
duplicating a session), the same ownership check runs first.

**Independent Test**: a table-driven test that drives each listed path with a session
whose owner differs from the current login and asserts no spawn carries the old id.

**Acceptance Scenarios**:

1. **Given** a kept-warm process started as A, **When** its profile is now B and a turn
   arrives, **Then** the warm process is released (as a move, so the session is not asked
   to carry on) and the turn takes the handoff path.
2. **Given** the operator opens the terminal view of such a session, **Then** the terminal
   does not resume A's conversation; it shows that the next message hands the session over.
3. **Given** the operator duplicates a session whose conversation's owner is not the
   source profile's login now, **Then** no fork of the old conversation is attempted. The
   copy is created without an engine conversation, its first turn opens with the history
   pointer to the source session, and the route answers promptly instead of timing out
   with a 500.
4. **Given** a path a future change adds that forgets the check, **When** it spawns Claude
   with `--resume` of a conversation whose recorded owner differs from the profile's login
   at spawn, **Then** the engine refuses the spawn with the typed "belongs to another
   account" failure, so the runner takes the handoff path instead of leaking.

---

### User Story 4 - The gateway notices a login change before the next message (Priority: P2)

The login watch pass already reads every profile's login. When a profile's login changes,
or an employee's profile setting changes, the gateway marks the affected sessions and
releases their warm processes, so the next message hands over without first spawning on
the old conversation.

The gateway also runs logins itself: the Telegram `/auth_claude` and `/auth_codex`
commands run `claude auth login --claudeai` and `codex login --device-auth` on the
gateway's own profile. That is the one moment it can see an in-place re-sign coming. A
**pre-login handoff** signs the new login in to a staging directory first and reads its
identity. The same login (renewing an expired one, the usual case) is moved into place with
nothing else done. A different login triggers a compaction of the profile's recently
active sessions under the old login, which is still in place, before the new credentials
are moved in (D7).

**Independent Test**: re-sign a profile with a session holding a warm process; within one
watch pass the warm process is gone and the session is marked; the next message hands over
without first spawning on the old conversation.

**Acceptance Scenarios**:

1. **Given** a profile's login changes, **When** the next watch pass runs, **Then** every
   session whose current conversation's owner differs from the profile's login is marked
   `handoff owed` and its warm process is released.
2. **Given** an employee's `claudeConfigDir` changes to a directory on another login,
   **When** the config reloads, **Then** the same.
3. **Given** the operator runs `/auth_claude` and signs in as the same account, **Then**
   no session is compacted, marked or handed over.
4. **Given** the operator runs `/auth_claude` and signs in as another account, **When**
   the login completes in the staging directory, **Then** each session on that profile
   that was active within the window (D7) is compacted under the old login, which is still
   in place, before the new login replaces it, at most N at a time. Its next message opens
   on the new login with the summary and the pointer.
4a. **Given** a message arrives for a session while its pre-login compaction runs or waits
   for the move, **Then** the turn is held until the move completes, or is abandoned, or
   the timeout passes. After a move it opens on the new login with the summary. After an
   abandoned login the summary is dropped and the turn resumes the same conversation, on
   the same login, as normal.
5. **Given** a profile is re-signed outside the gateway (a shell on the host), **Then** only
   criteria 1–2 apply: the handoff is pointer-only.

---

### User Story 5 - The chat shows which login a session is on (Priority: P2)

The chat header (beside the engine and model) shows the login the session runs on, and the
chat carries a notice when a handoff happened, naming from and to.

**Independent Test**: a session's chat shows the login label; after a handoff the label
changes and one notice reads "This session moved from <A> to <B>: …".

---

### User Story 6 - Codex does not resume across logins (Priority: P3)

The same ownership record and check for Codex (the ChatGPT account in `auth.json`). Its
rollouts carry no owner record, so the gateway stamps the owner at spawn only. Duplicating
a Codex session (rollout fork) is checked the same way. OpenCode, whose credentials are per
provider, is a later phase (D5).

**Independent Test**: a Codex session; replace `auth.json` with another account's; the
next turn starts a new conversation with the pointer instead of resuming the rollout.

### Edge Cases

- **Two owner records in one transcript.** A conversation that already crossed (a local
  session before this ships) carries `session-owner` lines for more than one login. The
  owner is the **last** record; the crossing is logged once.
- **Same account, other organization.** A different login (Definitions).
- **API-key or environment auth** (Claude or Codex) carries no account identity: owner
  unknown, no gate, today's behaviour. No key is hashed or fingerprinted. Stated in the chat only if the operator asks (no notice spam).
- **An account override** (a fallback substitute) is the current login while it stands;
  its own thread lives in its own slot and is checked like any other.
- **Owner signed in on a profile that is limited**: no compaction there (no waiting for a
  window); pointer-only handoff.
- **Login reads race the spawn**: the login is read at spawn time for the engine-level
  refusal (US3.3); a re-sign between check and spawn is caught there.
- **Remote host unreachable**: owner and login read through the cached remote login
  reader; "unknown" never blocks a turn, and the remote Claude dialog handling stays as
  the backstop.
- **The session is mid-turn when the login changes**: the running turn is not cut; the
  mark applies to the next resume.
- **The operator signs the profile back to A before the next message**: the owner matches
  again and the session resumes A's conversation as if nothing happened.

## Requirements *(mandatory)*

### Functional Requirements

**Knowing the owner**

- **FR-001**: The gateway MUST record, with every engine conversation id it files, the
  owner login of that conversation, as an opaque fingerprint (a hash of the login's
  identifiers), never a token or email.
- **FR-002**: The owner MUST come only from the process that **created** the conversation
  id. Where that process's transcript is local, the owner is the transcript's own
  `session-owner` record, read when the id is filed. A new conversation's record is near
  the start of a new file (R3), so this is a short read. Otherwise (a remote spawn, or no
  record yet) the profile login is read twice: immediately before the spawn and again when
  the id is filed. If both reads agree, that is the owner; if they disagree, the owner is
  unknown and the transcript backfill (FR-003) decides at the next resume. A single read
  is not enough: a re-sign before the spawn and another back again before the next turn
  would stamp the conversation with the login it returns to, and resume it silently.
- **FR-002a**: Filing a **new** id MUST NOT inherit the previous ref's owner. The owner is
  the creating process's, or unknown when the filing site cannot know it.
- **FR-002b**: Re-filing an id the session already had (an override parking or restoring a
  mirror id) MUST keep that ref's owner, or leave it unknown. It MUST NOT stamp the current
  login.
- **FR-003**: A conversation with an unknown owner MUST have it read from its transcript
  (local file read; remote through the existing ssh tail) the first time it is about to be
  resumed, using the same `session-owner` record Claude Code compares (R3), and the result
  MUST be stored on the conversation's record. No bulk backfill. A conversation whose
  transcript holds records for more than one login has already crossed, and that is logged.
- **FR-004**: The gateway MUST read each profile's current login identity without reading
  or using a token: local from `.credentials.json` `claudeAiOauth.{accountUuid,
  organizationUuid}` (cached by file mtime), remote through the cached remote login reader
  extended with the same two fields.
- **FR-005**: The display label of a login MUST come from `.claude.json` `oauthAccount`
  (organization name and email), shown only to the operator; other readers see the
  profile name.

**The check**

- **FR-010**: One ownership check MUST run before every path that resumes a conversation:
  the turn (preflight), cold auto-compaction, warm-process reuse, the terminal view
  (`ensureIdleSpawn`), an override hop, an override revert, a fallback-link run, a switch
  target resolution, the usage-limit retry, and session duplication (the Claude
  `--fork-session` and the Codex rollout fork).
- **FR-011**: The usage-limit retry and session duplication MUST resolve the source id
  through the same slot read as every other path, not the `engineSessionId` mirror.
- **FR-011a**: Duplicating a session whose conversation fails the check MUST create the
  copy without an engine conversation and open its first turn with the history pointer to
  the source. A forked id is stamped with the source conversation's owner.
- **FR-012**: The Claude engine MUST refuse a `--resume` whose recorded owner differs from
  the spawn profile's login, with the existing typed "belongs to another account" failure.
- **FR-013**: An unknown owner or unknown current login MUST NOT block a turn.

**The handoff**

- **FR-020**: On a mismatch the gateway MUST NOT resume the old conversation. It MUST
  retire the old id from the slot (kept in the session's event log for audit) and start
  the next conversation on the current login.
- **FR-021**: If the owner login is signed in on another profile on the **same host as
  the transcript**, and that profile is not limited and not refused, the gateway MUST
  first compact the old conversation there and open the new conversation with the summary.
  The compaction is a one-off run outside the turn queue. It copies the transcript into
  that profile's projects directory, runs on it with no stream proxy, reads the summary
  with the switch flow's summary reader, and deletes the copy. It never writes to the
  original transcript and never passes through turn preflight. The owner signed in only on
  another host means a pointer-only handoff.
- **FR-022**: Every handoff MUST open the new conversation with the history pointer
  (`read_session` on the session's own log). On a login handoff the pointer MUST NOT
  name the old engine transcript's path.
- **FR-023**: The gateway MUST NOT paste the old transcript into the new conversation on a
  login handoff. This replaces today's reactive fresh start (`preflight.ts:336`) for the
  "other account" case; the "conversation gone" case is out of scope.
- **FR-024**: The gateway MUST NOT choose Claude Code's "Copy to … and continue", and MUST
  NOT pass any flag or input that copies a conversation to another account.
- **FR-025**: What crosses between logins MUST be limited to the compaction summary
  written under the owner login, the history pointer, and the session's new message
  (Decision D1). The pointer is not a small thing: `read_session` gives the new login every
  message and reply in the session's own log. Only the engine transcript (tool calls, file
  contents read, thinking) is held back.
- **FR-026**: The handoff MUST post one chat notice of a new kind naming the from and to
  login labels and whether a summary was carried.

**Proactive**

- **FR-030**: The login watch pass MUST record each profile's login fingerprint and, on a
  change, mark every session whose current conversation's owner differs from it and
  release its warm process.
- **FR-031**: A config reload that changes an employee's profile MUST do the same for that
  employee's sessions.
- **FR-032**: A gateway-driven login (`/auth_claude`, `/auth_codex`) MUST sign in to a
  staging directory first, verify it there (`claude auth status` run against the staging
  dir, not the live profile), and compare the new identity with the profile's current one.
  The same identity moves into place with no other effect. A different identity MUST first
  compact the D7 set under the old login (FR-033), then move the new login in. Platforms
  whose credentials are not file-based (a keychain) fall back to a pointer-only handoff
  (R6).
- **FR-032a**: For Claude, "the login" is two files, and both MUST move:
  - **The credentials file** (`.credentials.json`). It is replaced whole, by an atomic
    rename.
  - **The `oauthAccount` key** of the profile's `.claude.json`. For the gateway's own
    profile this file is the home directory's `.claude.json`, outside the config dir.
    Running Claude processes rewrite it, so it is never replaced whole: only the
    `oauthAccount` key is merged into a fresh read of the live file, written to a temporary
    file and renamed in, with every other key kept.

  A running process may still write its cached copy over that key afterwards. So identity
  is always taken from the credentials file (FR-004). The label (FR-005) is used only when
  `oauthAccount`'s ids match the credentials; otherwise the profile name is shown.
- **FR-033**: The pre-login compaction runs on the same profile, under the old login still
  in place. It resumes the conversation in place: the original transcript is written to,
  which is fine because the id is retired at the move. For each session in the D7 set:
  - its warm process is released first (as a move);
  - a session with a turn running is waited on, within the login timeout, and skipped if
    the turn has not finished in time (pointer-only later);
  - at most N run at a time, and a failed compaction is skipped.

  Each summary is kept on the session as a **pre-login summary** (owner fingerprint,
  summary, time) until its next turn hands over, or until the login is abandoned, when it
  is dropped.

**Display**

- **FR-040**: The session API MUST expose, to the operator, the login label the session
  runs on and whether a handoff is owed; the web chat MUST show both.

**Other engines**

- **FR-050**: Codex MUST stamp the owner from `auth.json`'s ChatGPT account id (R4) at
  spawn and check it before resuming or forking a rollout. API-key auth is an unknown
  owner, as for Claude.
- **FR-051**: Codex handoffs are pointer-only, apart from the pre-login handoff (FR-032).
- OpenCode is out of this release (D5).

### Key Entities

- **Owner fingerprint** (on each conversation record): engine, kind (`oauth`, `api-key`),
  and a truncated hash of the identity. Opaque, comparable, safe in logs.
- **Profile login** (cached per profile): the current fingerprint, the display label, and
  when it was read.
- **Pre-login summary** (session record): the owner fingerprint, the summary written
  under it before a gateway-driven login moved in, and when. It is consumed by the next
  turn's handoff, and dropped if the login is abandoned or the owner matches again.
- **Handoff owed** (session mark): set by the watch pass or a config reload, cleared by
  the handoff or by the owner matching again.
- **Handoff notice** (chat): from label, to label, summary carried or not.

## Success Criteria *(mandatory)*

- **SC-001**: In the live run of US1, zero engine starts carry `--resume` of a
  conversation owned by another login, local and remote.
- **SC-002**: The handoff adds no engine start beyond the compaction turn (when one runs):
  no wasted start on the old conversation, no 15-minute stall.
- **SC-003**: A session on an unchanged login pays no more than one cached file stat per
  turn for the check (local), and no new ssh round trip (remote).
- **SC-004**: Every resume path listed in FR-010 has a test that fails when its check is
  removed, and every id-filing site has a test that a new id does not inherit the old
  owner.
- **SC-005**: Renewing the same login through `/auth_claude` compacts, marks and hands
  over nothing; signing in another account there leaves each session in the D7 window
  with a summary on its next turn.

## Assumptions

- Claude Code keeps writing `session-owner` records and the two identity fields in
  `.credentials.json`. Both are read defensively: missing means unknown, never a block.
- The pending fix that stops the `engineSessionId` mirror resuming another profile's
  thread lands first; this builds on its slot handling.
- The engine/profile switch flow (compaction on the old target, summary read-back,
  history pointer) is the handoff's machinery; no second mechanism.
- Fallback-chain hops are deliberate moves with their own slots and catch-up; they are
  untouched except that their resume path is checked (FR-010).

## Open Decisions (for the operator)

- **D1. What may cross logins?** Three options:
  - (a) the summary and the history pointer;
  - (b) the summary only;
  - (c) nothing.

  The summary is written by the owner login and read by the new one. The pointer lets the
  new login read the session's whole chat log (every message and reply, but not tool calls,
  file contents or thinking). The switch flow already allows (a) for deliberate switches.
  *Recommendation: (a), the same as a deliberate switch. Never the engine transcript or its
  path.*
- **D2. Owner limited.** When the owner is signed in somewhere but out of capacity: hand
  over now with the pointer only, or hold the session until the owner's window reopens to
  compact? *Recommendation: hand over now; a held session is worse than a lost summary.*
- **D3. Eager handoffs after a re-sign outside the gateway.** Once a profile shows a new
  login, should the gateway hand affected sessions over straight away, or at each
  session's next message? The owner is usually signed in nowhere by then, so an eager
  handoff gains nothing over a lazy one. *Recommendation: lazy (mark, release warm
  processes, hand over at the next message). The case that can keep context is the
  gateway-driven login, D7.*
- **D4. Login label.** What the chat shows: organization name and email, or the profile
  name only? *Recommendation: organization name and the email's local part, to the
  operator only.*
- **D5. Codex and OpenCode in this release?** *Recommendation: Codex yes (one file, one
  account id); OpenCode in a later phase, since its credentials are per provider. The
  plan has no OpenCode phase.*
- **D6. Retired conversations.** Resume a retired conversation if the profile is signed
  back to its owner later? *Recommendation: no in this release; the owner check passes
  only for the conversation still in the slot. Revisit if it is asked for.*
- **D7. Pre-login handoff.** When `/auth_claude` or `/auth_codex` signs a profile in as
  another account, which sessions are compacted under the old login first? Options:
  - (a) every session on the profile;
  - (b) those active in the last 24 hours, capped at 10, newest first;
  - (c) none.

  Each compaction is one turn on the old login. The login waits until they finish, with a
  timeout. *Recommendation: (b). Renewing the same login costs nothing.*
