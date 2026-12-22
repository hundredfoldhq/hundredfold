Contributor notes. For how to use this, see [Engine sign-ins](../engine-logins.md).

# Engine logins

Every engine that signs in has a login that can end: a refresh token that expires, a key that is revoked, a
profile that was never signed in. The gateway tracks each one, tells the operator before or when it stops
working, and shows them all on the **Engines** page under **Logins**.

It reads status the way the engines keep it: files and the credential table, over SSH for remote hosts. It
never runs a model turn to find out, and it never refreshes a token (a second refresher racing the engine's own
is how a refresh token gets lost). No token, key or refresh secret is stored, logged, returned by the API or
sent in an alert.

## Which engines are listed

The Engines page (usage cards and Logins) and the alerts cover an engine only when both hold:

- **It is installed**, on the gateway or on a remote host agents run on. A block under `engines` in
  `config.yaml` is not enough.
- **It is in use or signed in.** In use means the default engine, an agent's engine or a fallback chain names it;
  such an engine is listed whatever its login says, so a missing, expired or refused one still shows. An installed
  engine nothing uses is listed only once something shows a sign-in: a stored Claude, Codex or opencode
  credential, a declared opencode account whose key is set, `XAI_API_KEY` (Grok) or `META_API_KEY` (Muse Code), a
  quota reading (opencode's metered estimate apart), or a refused request. The other engines' stored logins are not read, so signing in to one that nothing uses does not list it.

An engine nobody uses still needs its block under `engines` to be listed, as before. Installing or signing in
needs no config change. A host that does not answer keeps the engines agents run there, and what it last
reported, installed and signed in; that memory is lost when the gateway restarts. An engine with no remote support
never counts as on a remote host through a fallback chain.

The engine pickers offer what the gateway has installed. Fallback-chain rows also offer what a remote host has (or
may have, until it has been read), except in the chain of an agent who runs on the gateway. **Settings >
Engines** still lists every engine, marked "Not installed", so one can be set up. `?engine=` and
`hundredfold limits` show engines whatever their state.

## What is read, per engine

| Engine | Where the login lives | What the gateway can say |
|---|---|---|
| Claude Code | `$CLAUDE_CONFIG_DIR/.credentials.json` (default `~/.claude`), or the macOS Keychain item for the profile (a remote host's file or Keychain, over SSH) | Signed in or not, and **when the refresh token expires** (weeks out): the one expiry that is stated and fatal. The access token's hours-long expiry is routine and not shown as a date. One login per profile, declared account and remote account. The default login on a gateway where no agent runs on it is listed as unknown when it is not signed in, not as a fault. A remote host with no credentials file reads unknown too: it may authenticate by an environment token, which cannot be read from there. |
| Codex | `$CODEX_HOME/auth.json` (default `~/.codex`) | ChatGPT sign-in or API key, signed in or out. No login expiry is stated, so none is shown. With Codex's keyring storage there is no file: the login reads unknown. |
| opencode | the `credential` table of `opencode.db` (2.x) or `auth.json` (1.x), beside it | One login per stored provider: OAuth or API key. opencode renews OAuth access tokens itself and states no login expiry; an API key has none. A key the provider refused (a 401, recorded by the health store) shows as refused. |
| Pi, Grok, Hermes, Muse Code, Antigravity | not read | Unknown, with the reason. They are flagged only if a turn on them is refused as unauthenticated. |

## States

- **OK**: the login works as far as anything states.
- **Expiring soon**: the stated expiry is inside the 48-hour window.
- **Expired**: the stated expiry has passed, or the host holds no login.
- **Refused**: a request on it was refused as unauthenticated (a Claude outage, an opencode `auth` health record,
  or a refused turn on another engine).
- **Unknown**: nothing readable states a verdict: a host that did not answer, a login kept where it cannot be read,
  an engine whose credentials are not read. Unknown is never alerted and never shown as OK or expired.

An **expiry date appears only when the engine states one.** Where there is none, the page says "No expiry stated".

## Remote hosts

A remote agent signs its engines in on its own host. For each host an agent runs on (and each remote
account under `engines.claude.accounts`), the gateway runs one small script over SSH under the host's own Node.
It prints which engine CLIs are installed there and, per login, whether a token is present and the expiry dates
the credentials state, and nothing else: no token crosses the network. A host that does not answer a probe is not woken; it reads
unknown. Readings are cached for a minute and refreshed in the background, so a slow host never stalls the page.

## Alerts

The 15-minute engine-health tick, and each refused turn, send through the operator notification path (the
`claudeAuth` category of `notifications.events`):

- **A stated expiry**: one message when it comes inside 48 hours, naming the engine, profile and host, the time
  left and the command that renews it. When the date passes, one more message says it has expired, whether or not
  the heads-up went first. A new login moves the expiry and re-arms both. The default Claude login keeps the
  heads-up slot it had, so upgrading does not repeat a heads-up already sent; a default login that is already
  past its expiry at upgrade, with no outage open, gets one "has expired" message on the first tick.
- **An outage** (refused, or signed out with no date) on Codex, opencode and the other engines: one message when
  it opens. It closes when a turn on the login succeeds or its credentials change, and the next outage alerts
  again. A turn error counts as a refusal only when it has the shape of one (an HTTP 401, an invalid API key,
  "not logged in", "please sign in"); a tool's output that merely mentions an expired token does not.
- **Claude's own outages** (refused, or signed out) keep their existing alert and recovery notice, and the Logins
  page shows them as refused. From a Claude login this watch announces only the stated expiry, and the two never
  say the same expiry twice, in either order, for the default login, a named profile or a remote account. A
  remote account renewed after it expired is the one case to know: until the watch has read the new login
  (a tick or two), a refusal there is taken for the old expiry and not announced; the first refusal after that
  read is.

A message that could not be delivered is tried again on the next tick.

A remote host's reading is cached for a minute and refreshed in the background, so a remote expiry or renewal is
seen up to one tick late, and the first tick after the gateway starts reads each remote host as "pending"
(unknown) and sends nothing for it; the second tick has the answer.

State lives in `$HUNDREDFOLD_HOME/tmp/claude-auth-outage.json` (the Claude ledger: per-login expiry warnings under
`loginExpiryWarnedFor`, other engines' outages under `login:<key>` scopes) and survives restarts.

## Signing in again

Sessions do not recover from a sign-out by themselves: a turn its login refused has failed. The gateway keeps each such
turn against the login that refused it, and the login's row lists the sessions with a button, **I've logged in, try
again**. Sign in first (below), then press it. The button is also there on a login that is down with nothing stopped.

What a press does:

1. **Reads that login again**, from its own machine and past any cached reading, with its usage behind it. If the
   credentials still say signed out, the page says so with the command to run, and nothing is restarted.
2. **Clears the "unavailable" record** that steers new sessions to another engine. A usage limit on the same login stands.
3. **Restarts one session**, the one waiting longest. Credentials on disk do not prove the provider accepts them, and
   some logins cannot be read at all (state unknown), so this one is the proof. The first answer from the provider is enough; its turn
   need not finish. A session that fails for a reason of its own says nothing about the login, and the next is tried, up
   to three. If the host or the provider cannot be reached, the run ends there.
4. **Restarts the rest**, five seconds apart. If the login refuses one again, or it cannot be reached, the others stay
   listed for the next press.

A restarted session whose turn fails before the provider has answered it is still owed its message: it goes back on the
list, behind the others, so that it does not hold them up at the next press.

A restarted session is the same session, given the message that failed: no new chat and no second copy of the message.
If several messages failed one after another, each is answered, in order. The row then says how many sessions
restarted, and names any that did not and why. A chat that came from a messaging connector is answered there, and a
scheduled job's answer goes where the job delivers.

The default Claude login is read from its credentials file. Where Claude Code signs in some other way (an API key helper)
and there is no such file, the login reads as signed out and the button restarts nothing.

Only turns refused for the login are kept. A session waiting out a usage limit resumes by itself and is never touched, and
neither is one stopped by another profile, account or host. These are not restarted: a session that has run or been reset since, was
stopped or archived, now runs on another login, or whose Todo is closed; a chat message whose attachments are no longer
held; and all but the latest missed run of a scheduled job. Heartbeat ticks, the board walk's own turns and the calendar's scheduler runs are not kept: the next one starts afresh.

A stopped session on a [private board](../private-boards.md) you are not on is restarted with the rest but not named: the row says only
that there are some.

The record is in the instance's database (`login_stops`) and survives a restart of the gateway. A press during a run
joins it, so two tabs cannot restart anything twice. If the gateway restarts during a run, the run ends: a session it had
restarted and not yet seen answered is started again at boot, and whatever it had not restarted is still listed.

## API

The route never starts a CLI or opens an SSH connection before answering. It answers from readings the gateway takes
in the background (at boot, on the 15-minute tick, and behind a request whose readings are over 30 seconds old), one
per engine, per extra Claude account and per machine's logins. A response that is not the whole, current answer says
so: `refreshing` while anything is being read (ask again for the result), `pending: true` on a card not read yet,
`loginsPending` for hosts whose logins are not in yet, and `outOfDate` (fixed text saying why) on a card or login
row that is showing an older reading. A read that fails, or comes back without figures, never replaces figures
already held, except where a provider has refused the key: that is an answer, and it is shown. `POST /api/engine-limits/refresh` reads everything again, cached readings included, and also answers at
once.

`GET /api/engine-limits` carries `logins`, one record per login: `key`, `engine`, `account`, `host`,
`location` (`local` | `remote`), `auth` (`oauth` | `api-key` | `env` | `unknown`), `state`, `expiresAt` (ISO, only
when stated), `checkedAt`, `detail`, `renew`, `signedIn` where something shows a sign-in, and `stored` where the
credentials themselves say something other than `state`. Only the engines listed above are included unless `?engine=` asks for
one. A login that stopped sessions also carries `stopped` (each session's `id`, `title`, `employee` and `stoppedAt`), and one
that was retried in the last hour `retry` (`phase`, `outcome`, `restarted`, `skipped` with a `reason`); it is listed
whatever its engine. Sessions the reader may not open are left out of both, and `stoppedHidden` on the login or `hidden` on the
retry says so.

`POST /api/engine-limits/logins/retry` with `{ "key": "<login key>" }` is the button. It answers at once (202) with the run,
and the GET above carries its progress. Only the operator may call it: a session, a department-scoped agent and a board
member are refused.

## Renewing

Run the engine's own login on the host named in the alert, as the user the sessions run as: `claude auth login`
(for a named profile, with `CLAUDE_CONFIG_DIR=<its directory>`), `codex login`, `opencode auth login`.
