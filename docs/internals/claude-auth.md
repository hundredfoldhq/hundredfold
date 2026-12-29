Contributor notes. For how to use this, see [Claude sign-in on a server](../claude-auth.md).

# Claude authentication on a gateway host

How the Claude engine stays logged in on an unattended gateway, what the gateway
does when it stops being logged in, and the one step it cannot do for you.

## What Claude Code keeps, and who refreshes it

Claude Code stores an OAuth pair per profile — on Linux in
`$CLAUDE_CONFIG_DIR/.credentials.json` (default `~/.claude/.credentials.json`),
on macOS in the login Keychain:

| field | lifetime | what it is for |
|---|---|---|
| `accessToken` / `expiresAt` | hours | every API request |
| `refreshToken` / `refreshTokenExpiresAt` | weeks | minting the next access token |

**Claude Code refreshes the pair itself.** When a `claude` process starts, or
gets a 401, it exchanges the refresh token for a new pair and rewrites the file.
Refresh tokens rotate: the old one is consumed by the exchange. The gateway
never calls the refresh endpoint — a second refresher racing the CLI's own is
exactly how a refresh token gets consumed by one process and lost by the file.

Two consequences shape everything below:

- An **expired access token on disk is routine.** Between launches the file
  spends most of its time expired; the next launch fixes it. It is not a fault
  and the gateway does not treat it as one.
- A **refresh that fails is fatal and unattended-unfixable.** The CLI reports
  `authentication_failed` ("Login expired · Please run /login") and every
  further launch does the same until a human runs `claude auth login`.

## What the gateway does

`packages/hundredfold/src/sessions/claude-auth-watch.ts` (side effects) over
`packages/hundredfold/src/shared/claude-auth.ts` (reads the file) and
`claude-auth-outage.ts` (the ledger, at `$HUNDREDFOLD_HOME/tmp/claude-auth-outage.json`).

1. **Observe.** Every Claude turn reports how it ended. `authentication_failed`
   or `oauth_org_not_allowed` opens an outage for the session's *scope* — the
   gateway host (`local`), a local agent's named profile
   (`local:<profile key>`, from `claudeConfigDir`), or a remote agent's
   `user@host[:profile]`. A turn that authenticated closes it.
2. **Alert once.** The first failure of an outage sends one operator message
   naming the host, the reason, what it costs (every Claude turn and cron job
   there), and the fix. The outage then counts; it does not re-send. Recovery
   sends one message with the duration and the tally. An outage survives
   `hundredfold restart` without re-alerting.
3. **Refuse doomed launches.** Turn preflight refuses a *local* Claude launch
   when the disk states outright that it cannot work (no credentials file;
   refresh token past its own expiry) or when a launch already proved it and
   nothing has changed since (access token expired, same pair failed within the
   last hour). The refusal settles the session as failed with the fix in the
   error, so cron history records a failed run without spawning a CLI. A turn
   started from the dashboard or a terminal is launched all the same, and Claude
   Code's own answer stands. The refusal is a
   cooldown, not a lock: one launch per hour re-probes, and a login lifts it
   immediately because the pair on disk changes. Remote agents are never
   refused — their credentials are on a host the gateway cannot read. A turn
   on a local named profile is checked differently: the profile directory must
   exist and hold a login (its Keychain item by name on macOS, its
   `.credentials.json` elsewhere, never reading the secret), and the refusal
   names the `CLAUDE_CONFIG_DIR=<dir> claude`, then `/login`, that fixes it.
4. **Prefer a fallback engine.** The failure also records `claude` as
   unavailable in engine health for the recheck window, so new sessions with an
   engine chain start on the next healthy engine and the dashboard shows why.
   A named profile's failure is recorded under its own account,
   `claude:<profile key>`, and moves nothing else.
5. **Warn ahead of the predictable expiry.** The 15-minute engine-health tick
   reads every Claude login the gateway knows, not only the default profile's:
   each named local profile and declared account, and each remote account over
   SSH. It sends one warning 48 hours before a login's refresh token expires,
   naming the profile and host, and one message if it has already passed. A new
   login moves the expiry, which re-arms the warning for the next one. This is
   part of the all-engines login watch: see [`engine-logins.md`](engine-logins.md).
6. **Read each account's limits without touching its login.** The Engines page
   asks the Claude CLI for every account's usage: `claude` is started with a
   stream-json `get_usage` request (or, for a release that predates it,
   `claude -p "/usage"`), under the account's own `CLAUDE_CONFIG_DIR` for a named
   profile (never `$CLAUDE_CODE_OAUTH_TOKEN`), and over SSH on the host for a
   remote login. Neither starts a model turn or costs anything. The CLI holds
   the login and talks to Anthropic; the gateway never reads an access token,
   never has one in memory, and sends none anywhere, and never refreshes one
   itself (the CLI it starts refreshes its own login when it needs to). A CLI that is missing, signed out or answers in an
   unrecognised form means no live reading, not a guessed one. A reading is
   kept for a minute. The signed-in check before a turn stays existence-only.
7. **Read the catalog honestly.** The model catalogue is the CLI's own: a
   stream-json `initialize` request, which names each model and its effort
   levels and also costs nothing. A CLI that cannot answer leaves the offline
   aliases. Model discovery returning 0 models no longer
   says "run `claude login`" unless logging in is the fix; an expired access
   token is logged at info as what it is, and the last discovered catalog is
   kept rather than replaced with offline aliases.

### Where alerts go

`notifyOperatorChannel` resolves its target in this order:

1. `notifications.connector` + `notifications.channel`
2. `cron.alertConnector` + `cron.alertChannel`
3. a Telegram connector whose `allowFrom` lists exactly one user

With none of those, alerts are logged at warn and dropped. Set `notifications`
explicitly; the fallbacks exist so a working connector is used rather than
nothing, not as a recommendation.

### Muting one kind of alert

Every operator alert belongs to a category, and `notifications.events` switches
a category off without touching the rest. A category is on unless it is set to
`false`; with no `events` map, every alert is sent as before.

```yaml
notifications:
  connector: telegram
  channel: "123456789"
  events:
    fallback: false     # no "switching to <engine>" ping; the transcript still says so
```

| Category | Alerts |
|---|---|
| `fallback` | A usage limit moved a session to another engine, account or model ("switching to …"). |
| `paused` | A usage limit parked a session, or its host was not ready when the limit lifted. |
| `stopped` | A limit wait timed out, a prepaid balance ran dry, or the host never came back. |
| `resumed` | A limit cleared and the session continued, or it returned to its own account or target. |
| `claudeAuth` | A login outage or expiry warning for any engine (Claude's also sends its recovery). |
| `remoteHost` | A remote host waking, coming up, or staying unavailable (`remote.notifyWake` still governs the wake notices). |
| `mcpAttach` | The hundredfold toolset is detached because the boot smoke test keeps failing, and its recovery. |
| `registryFault` | The session registry reads as corrupted or not a database. Recovery is manual: see [`remote-execution.md`](remote-execution.md), "Recovering a corrupted registry". |
| `calendar` | A Todo on the operator's calendar newly is at risk of missing its deadline, or will miss it. The warning stays on the calendar and in the attention list either way. |

Muting only stops the operator-channel message. The notice in the session's
transcript, the fallback hop record on it, and the session's status are written
as usual. A muted alert counts as handled, so a once-per-outage marker does not
re-fire it on every check.

## The manual step

On the gateway host, as the user the gateway runs as:

```
claude auth status      # loggedIn:false, or a failing turn, means the next line
claude auth login
```

If the Telegram connector has `telegramAuth.enabled: true` with the operator in
`ownerUserIds`, `/auth claude` to the bot runs the same login from the phone,
and the outage alert says so.

There is no unattended equivalent. `claude auth login` is a browser OAuth
flow; a refresh token that has been consumed or revoked cannot be recovered by
software on the host.

## Why a refresh can be refused

An expired access token is ordinary: Claude Code refreshes it on the next
launch. The failure this design exists for is the refresh itself being refused
("Login expired · Please run /login"). Every launch after that fails
identically with `authentication_failed` until someone logs in again, and
anything scheduled or parked on a usage limit wakes into the same failure.

What is known about it:

- The access token on disk can be valid at one model-discovery probe and
  expired at the next (14 models, then 0) — an ordinary end-of-lifetime.
- The first launch after expiry fails within seconds: Claude Code attempted its
  refresh and the refresh token was refused. Whatever consumed the refresh
  token did so before that launch, so it is not a race between retries of
  parked sessions.
- Only a fresh login (a new pair, a new `profileFetchedAt`) recovers.
- Nothing else on the host reads or refreshes that file; the gateway's own
  readers do not read the token at all (they ask the CLI). Remote agents log in on their own host.

What is not known is *why* the refresh token was refused. Claude Code does not
log the refresh response by default. The two candidates are a rotation race —
several long-lived `claude` processes parked on a usage limit share the file
through the hour in which the access token expires, and Claude Code refreshes
proactively ahead of expiry; a process refreshing from stale in-memory
credentials after another has already rotated the pair would be refused, and
some providers revoke the whole token family on reuse — and a server-side
revocation. The evidence cannot separate them. That is why the fix is built
around *detecting* the refusal, refusing further launches on the same dead
pair, and alerting with the fix, rather than around a cause we would be
guessing at.

The "0 models — no usable OAuth token" warning is not a signal of this: it
fires whenever the access token is merely expired between launches, including
on a healthy gateway.
