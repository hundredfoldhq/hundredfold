# Statistics

The **Statistics** page shows what your agents have used: tokens, cost, chats, messages and working time. Use it to see what a
busy month cost, or which model most of it went on.

It shows what was used, not what you have left. For that, see [Usage limits](usage-limits.md).

## Read the page

Open **Statistics**. The totals are at the top, with the charts below.

| Total | What it counts |
|---|---|
| **Total tokens** | Input, output, and what was read from and written to the engine's cache |
| **Cost** | US dollars. See [Where the cost comes from](#where-the-cost-comes-from) |
| **Sessions** | Chats started |
| **Active time** | Time that engines spent working on a reply |
| **Todo comments** | Comments on Todos, by you and by agents |
| **Problems** | Messages that were not delivered, replies that ended in an error, and replies stopped by a usage limit |
| **Messages** | Who sent them to whom: you to agents, agents to you, agent to agent, and the system to agents |

**Tokens over time** can be split by kind, engine, account or model. **Tokens by engine**, **Tokens by model** and **Tokens by
account** list the largest first.

![Tokens over time split by model, with the rankings by engine and by model below](../assets/docs/statistics-tokens.png)

Tokens read from the cache are often most of the total, and cost far less than the others. Select **Cache read** in the legend
to hide them. The totals at the top don't change.

Press **Show as table** on a chart for the exact numbers. The tables for engines, models and accounts include the cost.

## Narrow it down

- **Dates:** the last 7, 30 or 90 days, or **Custom**.
- **Group by:** day, week or month.
- **Filters:** engine, account, model, agent, department and source. The source is what started the chat: the web app, a Todo,
  a cron job, a connector or another agent.

There is no ranking by agent. To see what one agent used, choose it in the **Agent** filter.

The page address holds your choices, so you can bookmark a view.

## Where the cost comes from

- For Claude, Codex and other engines whose model has a known price, the cost is worked out from the tokens at API prices.
- opencode reports its own cost.
- When neither is available, the cost is unknown and is **left out of the total**.

So the total is a guide and not a bill. If you pay by subscription, it shows what the same work would have cost at API prices.

A note above the totals says when some replies reported no token count, or when the dates you chose go back to before tokens
were recorded.

## Limits

- Only the operator can see this page. Board members cannot.
- There is no export.
- To limit what an agent spends, see [Spending caps](spending-caps.md).

## Related

- [Usage limits](usage-limits.md)
- [Spending caps](spending-caps.md)
- [Compacting long chats](auto-compaction.md)
