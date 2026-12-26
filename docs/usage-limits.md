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
`/limit-reset`, and presses Enter once, only if the menu offers exactly that command. It never answers a question Claude Code
asks. About two minutes later, once no older reading is still in use, it reads your usage again. Only that reading counts as
proof. Waiting chats carry on as they do after any reset.

### What you are told

You get a [notification](alerts.md) when the reset is used, when an attempt could not be confirmed or stopped at a question,
and, at most once a week, when the command is not offered. An attempt that could not be confirmed is not repeated in that
5-hour window.

The card and `hundredfold limits` show the last thing that happened. Neither says that a reset is available, because that
cannot be read.

### What it depends on

- Anthropic has to have enabled `/limit-reset` for the account. Where it has not, nothing is used.
- The gateway's Claude Code has to be new enough to have the command.
- Two profiles signed in to one Claude account share one reset, and it is tried once for both.
- The record of attempts is `state/claude-weekly-reset-ledger.json` in the instance home. If it cannot be read, nothing is
  used until you move it aside.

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
