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

## Check from a terminal

```bash
hundredfold limits
```

| Option | What it does |
|---|---|
| `-e`, `--engine <name>` | Show one engine: `claude`, `codex`, `opencode` and so on |
| `--json` | Print the data as JSON. Log lines can come before the first `{` |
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
| `claude:1a2b3c4d` | An extra Claude account. Copy the key from the account's heading in `hundredfold limits` |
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
