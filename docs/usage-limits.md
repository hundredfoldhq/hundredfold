# Usage limits

Most subscriptions limit how much you can use in a few hours and in a week. The **Engines** page shows how much of each you have
used and when it resets. `hundredfold limits` shows the same in a terminal.

## Check your usage

Open **Engines**. There is a card for each engine you use, and one for each [account](accounts.md).

![Three cards on the Engines page: two Claude accounts and Codex, each with a 5 hour and a 7 day bar](../assets/docs/usage-limits-cards.png)

- **A bar** is one limit. **5h window** at 38% means you have used 38% of what you may use in five hours. The bar turns red at
  90%.
- **The reset time** is under the bar.
- **The plan**, such as Max or Plus, is beside the name when the engine reports it.
- **Used by** lists the agents on that account.

The refresh button at the top right reads everything again.

## What each engine reports

| Engine | What you see |
|---|---|
| Claude Code | Live figures for every account: five hours, seven days, and any limit on a single model |
| Codex | Live figures and the plan, and credits if you have them |
| opencode | Live figures for OpenCode Go, money spent and left for OpenRouter. For other providers, an estimate if you [set an allowance](engines-opencode.md#usage-limits) |
| Muse Code | The figures from its last turn, so nothing until the first one |
| Antigravity, Grok, Pi, Hermes | No figures. They don't offer any that Hundredfold can read |

For Codex and Muse Code, the figures are for the sign-in on the gateway's machine only.

## Read the label on a card

| Label | What it means |
|---|---|
| **Live** | Read from the provider now |
| **Updated 5m ago** | The last figures the engine gave |
| **Stale** or **Out of date** | Older figures, because a new reading failed or none has come in |
| **At limit** | Used up. Chats on it wait or fall back until the reset |
| **Host asleep** | The account is on a machine that didn't answer. These are its last figures |
| **No live reading** | The gateway couldn't read this account, or hasn't yet. Check that Claude Code is [signed in](engine-logins.md) there |
| **Usage unavailable** | The provider refused or didn't answer. The card says why |
| **Not metered** | This engine reports no limits |

## When a limit is reached

New chats start on the next engine or account in the [fallback chain](fallback-chains.md). A chat that is already running moves
along its chain or waits for the reset, depending on its [fallback mode](session-fallback-mode.md).

## Use Claude's weekly limit reset automatically

Claude Code can have a `/limit-reset` command that resets your 5-hour limit once a week. Hundredfold can use it for you when a
Claude account reaches that limit. It is **off** until you switch it on, one account at a time.

**It cannot be undone, and what you use after a reset still counts towards your weekly limit.**

Open **Engines** and switch on **Use the weekly limit reset** on the account's card. Only the operator can. It is offered for
the default sign-in and for [accounts](accounts.md) under `engines.claude.accounts` on the gateway's machine, not for remote
ones.

### When it acts

Hundredfold looks after each reading of your limits, about every 15 minutes, and when a chat finds the account at its limit.
It takes a new reading and uses the reset only if all of these are true:

- the 5-hour limit is at 100%
- the limit would not reopen by itself for at least 60 minutes
- the weekly limit is known and under 90%
- no other limit in the reading, such as one model's weekly limit, is at 100%: a reset would not lift it (paid extra usage does not count)
- no earlier attempt was made in this 5-hour window
- no known date says the reset is still spent

If anything is missing or unreadable, it does nothing.

To use it, Hundredfold opens Claude Code in a terminal of its own, with hooks, plugins and MCP servers off, types
`/limit-reset`, and presses Enter once, only if the menu offers exactly that command, described in one of the two ways
Claude Code words it (the second is used where [one-off resets](#claudes-one-off-limit-resets) are switched on). It never
answers a question Claude Code asks: if Claude Code offers a one-off reset instead, that is left unused and you are told its
kind and use-by date. About two minutes later, once no older reading is still in use, it reads your usage again. Only that reading counts as
proof. Waiting chats carry on as they do after any reset.

### What you are told

You get a [notification](alerts.md) when the reset is used, when an attempt could not be confirmed or stopped at a question,
and, at most once a week, when the command is not offered or is worded in a way Hundredfold does not know. An attempt that could not be confirmed is not repeated in that
5-hour window.

The card and `hundredfold limits` show the last thing that happened. Neither says that a reset is available, because that
cannot be read.

### What it depends on

- Anthropic has to have enabled `/limit-reset` for the account. Where it has not, nothing is used.
- The gateway's Claude Code has to be new enough to have the command.
- Two profiles signed in to one Claude account share one reset, and it is tried once for both.
- The record of attempts is `state/claude-weekly-reset-ledger.json` in the instance home. If it cannot be read, nothing is
  used until you move it aside.

## Claude's one-off limit resets

Anthropic sometimes gives an account a reset with a use-by date: of the 5-hour limit, the weekly limit, the week's Fable usage,
or a full one, of the 5-hour and weekly limits together ([what is a limit reset](https://support.claude.com/en/articles/17007452-what-is-a-limit-reset)). You can use one
under **Settings > Usage** on claude.ai. Hundredfold keeps track of them, reminds you before they expire and, if you switch it
on, can use them at the last minute.

### What you enter

On the account's card under **Engines**, use **Add a reset** to record its kind and use-by date. The date and time are read in
your browser's time zone. You can mark one as used, or delete it. Several of one kind can be held. Only the operator can
change any of this.

### Reminders

A held reset is always reminded of, by [notification](alerts.md):

- 3 days, 24 hours and 3 hours before its use-by date. After time switched off, only the latest of these that is due is sent.
- once per window when a limit it gives back reaches 100%, which is when using it gives back the most.

Hundredfold checks after each reading of your limits, about every 15 minutes. A reminder counts as sent only once it is
delivered.

### Automatic use

**Off** until you switch on **Use one-off resets automatically** on the card. **A use cannot be undone**, and, rarely,
turning this on can use the weekly 5-hour reset instead: at the 5-hour limit Claude Code's command spends it without asking,
and other work can fill the window while Claude Code is starting. If that happens, or may have, you are told and it is
recorded with the weekly reset's attempts. If it only may have, the command is not opened again in that 5-hour window, even for
a reset in its last 2 hours, because a second try could spend it. If the record of those attempts cannot be read, the command is
not opened at all. Automatic use depends on Anthropic having switched one-off resets on for the account's
`/limit-reset` command; the card says whether they are offered. Without that, you are only reminded.

With it on, Hundredfold opens Claude Code at most once a day to read which reset it offers, and records it. Claude Code shows
only one at a time. A held reset is used only when either of these is true on a newly taken reading:

- a limit it gives back is at 100% and would not reopen by itself before the use-by date, so waiting gains nothing
- the use-by date is less than 2 hours and more than 10 minutes away, and some of a limit it gives back is used

A limit that reopens by itself within 10 minutes counts for neither: it is about to refill anyway.

Claude Code's command is opened only straight after a new reading with the 5-hour limit under 75% to look, or under 90% to
use one. So a one-off reset of the 5-hour limit cannot be used automatically when that limit is full, which is when it is worth
most: the reminder at the limit is what covers that. A 5-hour window that is not open counts as unused.

With automatic use on, if a held reset is in its last 2 hours and is not being used (the 5-hour limit is too full, your usage
cannot be read, Claude Code does not offer it, and so on), you are told once, while there is still time to use it yourself.
A due reset that waits because the weekly one may have been used, or because the record of its attempts cannot be read, is told
of at once, however far off its use-by date is. That is then the one notice for that reset: only its reminders follow.

To use one, Hundredfold types `/limit-reset`, and answers Claude Code's confirmation only if the kind and use-by date on screen
are the ones due. It records the attempt first and answers once. A later usage reading is the proof: the limit has dropped, and
not because it reopened by itself. An attempt that cannot be confirmed is not repeated, and you are told to check. If you then
mark the reset as not used, you are only reminded of it. A screen Hundredfold does not recognise, or a different reset from the
one due, is left for you. If the command does not come up as expected for a due reset, or takes so long that the usage reading
is over a minute old, you are told once and it is tried again, waiting an hour between tries except in the last 2 hours.

A use through one profile also marks the same reset (same kind and use-by day) as used on the other profiles signed in to
that Claude account.

The record is `state/claude-dated-resets.json` in the instance home. If it cannot be read, nothing is tracked, reminded of or
used until you move it aside.

### API

Each local Claude account on `GET /api/engine-limits` carries `datedResets`: `autoUse`, `offered` (`unknown`, `yes` or `no`),
`checkedAt` and `resets`. A `held` reset that automatic use has already tried, and will not try again, carries `remindOnly: true`; the field is absent
otherwise, including while that try is still being confirmed. Every write is operator only and answers with the account's `datedResets`.

| Request | Body |
|---|---|
| `POST /api/engine-limits/dated-resets` | `{ account, kind, useBy }`: `kind` is `five_hour`, `weekly`, `fable` or `full`; `useBy` is ISO |
| `PATCH /api/engine-limits/dated-resets/:id` | `{ state }`: `used` or `held` |
| `DELETE /api/engine-limits/dated-resets/:id` | |
| `PUT /api/engine-limits/dated-resets/auto-use` | `{ account, enabled }` |

`hundredfold limits` prints one line per held reset.

## Check from a terminal

```bash
hundredfold limits
```

| Option | What it does |
|---|---|
| `-e`, `--engine <name>` | Show one engine: `claude`, `codex`, `opencode` and so on |
| `--json` | Print the data as JSON. Log lines go to stderr |
| `--clear <key>` | Forget a recorded limit |

This lists every engine Hundredfold supports, including those you haven't installed.

## Clear a limit that has already lifted

Sometimes a provider resets a limit early, and Hundredfold still holds the account back. Clear the record:

```bash
hundredfold limits --clear claude
```

| Key | Clears |
|---|---|
| `claude`, `codex` and so on | The engine's main sign-in |
| `claude:work` | An extra Claude account, by its name under `engines.claude.accounts`. Its key works too |
| `opencode/opencode-go` | One opencode provider or account |
| `opencode/opencode-go/glm-5` | One model of that provider |

This changes only what Hundredfold remembers. If the limit still stands, the next turn runs into it and it is recorded again.

## Limits

- The Engines page shows how much of your plan is used, not what it cost. For cost, see [Statistics](statistics.md).
- To cap what an agent may spend, see [Spending caps](spending-caps.md).

## Related

- [Accounts](accounts.md)
- [Fallback chains](fallback-chains.md)
- [Account boost](account-boost.md)
- [Statistics](statistics.md)
