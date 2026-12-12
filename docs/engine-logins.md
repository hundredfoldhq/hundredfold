# Engine logins

Every engine that signs in has a login that can end: a refresh token that expires, a key that is revoked, a
profile that was never signed in. The gateway tracks each one, tells the operator before or when it stops
working, and shows them all on the **Limits** page under **Logins**.

It reads status the way the engines keep it: files and the credential table, over SSH for remote hosts. It
never runs a model turn to find out, and it never refreshes a token (a second refresher racing the engine's own
is how a refresh token gets lost). No token, key or refresh secret is stored, logged, returned by the API or
sent in an alert.

## What is read, per engine

| Engine | Where the login lives | What the gateway can say |
|---|---|---|
| Claude Code | `$CLAUDE_CONFIG_DIR/.credentials.json` (default `~/.claude`), or the macOS Keychain item for the profile | Signed in or not, and **when the refresh token expires** (weeks out): the one expiry that is stated and fatal. The access token's hours-long expiry is routine and not shown as a date. One login per profile, declared account and remote account. |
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

A remote employee signs its engines in on its own host. For each host an employee runs Claude, Codex or opencode
on (and each remote account under `engines.claude.accounts`), the gateway runs one small script over SSH under
the host's own Node. It prints, per login, whether a token is present and the expiry dates the credentials state,
and nothing else: no token crosses the network. A host that does not answer a probe is not woken; it reads
unknown. Readings are cached for a minute and refreshed in the background, so a slow host never stalls the page.

## Alerts

The 15-minute engine-health tick, and each refused turn, send through the operator notification path (the
`claudeAuth` category of `notifications.events`):

- **A stated expiry**: one message when it comes inside 48 hours, naming the engine, profile and host, the time
  left and the command that renews it. Already past: one message, as expired. A new login moves the expiry and
  re-arms the next warning. The default Claude login keeps the warning slot it had, so upgrading does not repeat
  a warning already sent.
- **An outage** (refused, or signed out with no date): one message when it opens. It closes when a turn on the
  login succeeds or its credentials change, and the next outage alerts again. Claude's own outages keep their
  existing alert and recovery notice; the Logins page shows them as refused and says nothing twice.

A message that could not be delivered is tried again on the next tick.

State lives in `$HUNDREDFOLD_HOME/tmp/claude-auth-outage.json` (the Claude ledger: per-login expiry warnings under
`loginExpiryWarnedFor`, other engines' outages under `login:<key>` scopes) and survives restarts.

## API

`GET /api/engine-limits` carries `logins`, one record per login: `key`, `engine`, `account`, `host`,
`location` (`local` | `remote`), `auth` (`oauth` | `api-key` | `env` | `unknown`), `state`, `expiresAt` (ISO, only
when stated), `checkedAt`, `detail`, `renew`. Only configured engines' logins are listed unless `?engine=` asks
for one.

## Renewing

Run the engine's own login on the host named in the alert, as the user the sessions run as: `claude auth login`
(for a named profile, with `CLAUDE_CONFIG_DIR=<its directory>`), `codex login`, `opencode auth login`.
