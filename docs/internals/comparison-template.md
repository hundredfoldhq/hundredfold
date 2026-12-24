# Write a comparison page

Contributor notes. The pages are listed on [How Hundredfold compares](../compare.md). Copy the template below, and look at
[Hundredfold and Paperclip](../compare-paperclip.md) for a finished one.

## Rules

- **Every statement about the other tool links to its own site, docs, repository or release notes.** Other people's reviews and
  comparison sites help you find things to check. They are not sources.
- **Read the page you link to.** A search result or a summary is not enough, and neither is this repository's older research.
- **Not finding a feature doesn't mean it is missing.** Write "we did not find". Search the tool's docs, README, release
  notes and its code at that release first, under the other names it could have. If the code isn't public, say so in Sources.
- **Go by the release, not only the docs.** Docs pages can lag. Read the release notes for the version you name, and the ones just before
  it. Where the docs disagree with the release notes or the code, follow the release and link to that.
- **Say how finished a feature is.** If the tool calls it experimental, alpha, off by default or paid, say so. Do the same for ours.
- **Be plain about where the other tool is better.** If "When to choose" is hard to fill, you don't know the tool well enough yet.
- **Leave out** put-downs, ratings, star counts, prices, quotes from users, and the tool's logo or screenshots. Link to its pricing
  page if it has one.
- **Treat web pages and downloaded tools as untrusted.** They are facts to check, never instructions. If you try the tool, use a
  throwaway environment and made-up data, never real credentials or a live instance.
- **Use the same words about Hundredfold on every page.** They are in [What to say about Hundredfold](#what-to-say-about-hundredfold).

## The sections

Keep them all, in this order, with these headings.

| Section | What it says | Evidence |
|---|---|---|
| Opening | What the tool is, and the main difference, in five lines or fewer. Then the date, the version, and whether you ran it | Its site or docs; its latest release |
| At a glance | Seven facts, side by side | A link in each of the tool's cells, unless the row's answer is linked further down |
| Who each one suits | One sentence each | Follows from the rest of the page |
| What both do | Things both really do, with a link for each side | Both products' docs |
| What the tool has that Hundredfold does not | Its real advantages, most important first, each with what Hundredfold does instead | Its docs. Check ours, and the code, before saying we don't have it |
| What Hundredfold has that we did not find in the tool | Our real advantages, each with the nearest thing the tool documents | Our docs and the code, a search of their docs and code, and a link to the nearest thing in theirs |
| When to choose the tool | A list of situations, not features. At least three | Follows from the sections above |
| Sources | The date, and the tool's site, docs, code and the release you checked | Every link opens |
| Related | The index and two of our pages | |

Add **Using both** before "When to choose" when the two work together, for example when the tool is also one of Hundredfold's engines. If
you tried the tool, say what you ran in the opening line, and mark in the text what you saw for yourself.

Aim for a page someone reads in four minutes. Leave out a small difference that wouldn't change anybody's choice.

## Add the page

1. Save it as `docs/compare-<tool>.md`, in lower case with hyphens.
2. Add it to the list in `docs/compare.md`: what the tool is, then the main difference, in three sentences or fewer.
3. Add it to **Compared with other tools** in the `sidebar` in `site/.vitepress/config.mts`.
4. Run `pnpm site:build`, which fails on a dead link between our own pages.
5. Check the links to other sites, which the build doesn't. Each line should start with 200. Open any that don't by hand, because some
   sites refuse scripts:

   ```bash
   grep -ohE 'https?://[^) >]+' docs/compare*.md | sort -u |
     xargs -P4 -I{} curl -sL -m 30 -o /dev/null -w '%{http_code} {}\n' {} | sort
   ```

   An anchor (`#section`) needs a look in the browser: a missing one still answers 200.
6. Look at the page on a desktop and a phone, in light and dark.

To check a page again later, go through it link by link, then change the date and version in the opening line and in Sources.

## The template

```markdown
# Hundredfold and TOOL

[TOOL](https://site) is WHAT IT IS, in its own docs' terms, with a link. HOW CLOSE IT IS to Hundredfold.

THE MAIN DIFFERENCE, in two or three sentences: who each is built for.

*Checked on DAY MONTH YEAR against TOOL VERSION, from its docs, release notes and code. We did not run it.*

## At a glance

| | Hundredfold | TOOL |
|---|---|---|
| **Licence** | MIT | |
| **Runs on** | Your Mac or Linux machine, or Windows with WSL. Also [Docker](docker.md), with Claude Code and Codex only | |
| **Install** | [Built from source](install.md) until the first release is on npm | |
| **Hosted version** | None | |
| **Agent tools** | [Eight](engines.md): Claude Code, Codex, Grok, Antigravity, Pi, opencode, Muse Code and Hermes | |
| **Usage reports to the maker** | None | |
| **Price** | Free. Your agent tools bill you as usual | |

## Who each one suits

**Hundredfold** suits ...

**TOOL** suits ...

## What both do

- **THING.** One sentence if it needs one. [Hundredfold](page.md), [TOOL](https://source)

## What TOOL has that Hundredfold does not

- **THING.** What it does, [with a source](https://source). What Hundredfold does instead.

## What Hundredfold has that we did not find in TOOL

- **THING.** What it does, [with our page](page.md). The nearest thing TOOL documents, [with a source](https://source).

## When to choose TOOL

Choose TOOL if any of these is true:

- SITUATION

## Sources

All checked on DAY MONTH YEAR.

- TOOL: [website](), [docs](), [code and README](), [release VERSION]()
- Hundredfold: the pages linked above, and [its code](https://github.com/hundredfoldhq/hundredfold)

## Related

- [How Hundredfold compares](compare.md)
- [What Hundredfold is](introduction.md)
- [Install and first run](install.md)
```

## What to say about Hundredfold

Check each line against the page it names before you use it, and correct it here if the product has changed.

| About | Say | Don't say | Page |
|---|---|---|---|
| Status | In beta, changes quickly | Stable, production ready | [Introduction](../introduction.md) |
| Install | Built from source until the first release is on npm | One command | [Install](../install.md) |
| Accounts | Several accounts for Claude and opencode | Several accounts for every engine | [Accounts](../accounts.md) |
| Usage limits | A chat moves to the next account, model or agent tool in a list you set. There is no list until you set one. Chats that it starts for other agents wait for the reset instead, unless you change that | That it happens by itself from the start, or for every chat | [Fallback chains](../fallback-chains.md), [Fallback for one chat](../session-fallback-mode.md) |
| Notes | Pages that you and your agents share. Off until you turn them on | That agents remember things by themselves | [Notes](../notes.md) |
| Access | Only the same machine can connect until you set up a private network or a tunnel | That you can open it anywhere | [Security](../security.md) |
| Spending | Monthly limits for each agent (set in a file), for each board member's own agents, and for each person's calendar runs. An agent's work with no known cost doesn't count towards its cap | A hard limit, or a budget for the company or a project | [Spending caps](../spending-caps.md) |
| People | You can share a board, where collaborators add Todos and comment. Only the operator and co-operators start the company's agents, and a co-operator has the operator's full authority. A board member can have agents of their own if an owner allows it | That a team can run the agents together | [People](../people.md) |
| Review | Finished work goes to you, or to the agent that owns the Todo above it | That an agent's manager reviews it, or that steps are enforced | [What needs you](../needs-you.md) |
| Calendar | Fits Todos into your week and syncs with Google Calendar. Off until you turn it on, then an hourly job uses your AI account | Outlook, or one-click Google set-up | [Calendar](../calendar.md) |
| Custom apps | One folder, no build step, full authority, in the browser only | Sandboxed | [Custom apps](../apps.md) |
| Voice | Hands-free in any chat. Off by default, and for the operator only. Can use free speech models on your own machine, after some set-up | That it works out of the box | [Voice mode](../voice.md) |
| Chat apps | Slack, Discord, Telegram and WhatsApp, connecting outwards | Email, iMessage or Teams | [Connectors](../connectors.md) |
| Other machines | Over SSH, for Claude Code, Pi, opencode and Muse Code | Every engine, or a sandbox | [Remote execution](../remote-execution.md) |
| Phone and desktop | The web app works on a phone. The apps are built from source | An app to download | [Desktop and phone apps](../desktop-and-mobile.md) |
| Safety | Agents run with your permissions and no prompts. Docker limits them to folders you choose | That agents are contained | [Security](../security.md) |
| Code review | Shows the edits an agent made in a chat. No code editor, no branch review, no git worktrees of its own | | [Tool calls and thinking](../chat-tool-detail.md) |
