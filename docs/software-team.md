# The software team

When you set up Hundredfold, you choose who to start with:

| Choice | Good for | With `hundredfold setup` |
|---|---|---|
| **Just the assistant** | Starting small: one general agent. Add others when you need them | The default |
| **Software team** | Building and looking after software: seven agents who plan, build, review and release | `--team software-team` |

This page is about the software team. It is a starting point: try it on real work, then change it until it is yours.

> [!IMPORTANT]
> **One thing in the team starts by itself.** When a Todo is ready for you, a [board hook](board-hooks.md) starts the Release Engineer to take a
> first look at it. Each start uses your AI account. [Turn it off](#turn-the-first-look-off) under **Hooks**.

## Add it

- **In the dashboard:** the setup wizard asks after you choose an engine.
- **In a terminal:** `hundredfold setup` asks on a new install. To choose without the question:

  ```bash
  hundredfold setup --team software-team
  ```

- **If your agent installs Hundredfold for you:** it asks you.

The same command adds the team to a home you already have, while it is running. The agents appear on the map a moment later.

Install an [engine](engines.md) first. The agents run on it, so the team is only added once there is one.

Your assistant then introduces the team in your first chat, offers to fit it to your work, and gives one member a small job so that you can
watch.

## Who is in it

![The organisation map with the software team: the Principal Developer above six colleagues in the Engineering department](../assets/docs/software-team-map.png)

| Agent | What it does | Model |
|---|---|---|
| Principal Developer | Leads. Plans large or risky work and hands out the parts | Strong |
| Senior Developer | Takes most features and fixes | Standard |
| Junior Developer | Takes small jobs with exact instructions | Light |
| Principal QA | Reviews the Principal Developer's work, releases, and anything touching security or stored data | Strong |
| Senior QA | Reviews the Senior Developer's work, and what the Junior QA is unsure about | Standard |
| Junior QA | Reviews the Junior Developer's work | Light |
| Release Engineer | Takes a first look at finished work, and prepares releases. Told to ask before it publishes | Standard |

**Try first:**

1. Tell the Principal Developer where your code is and ask for a short tour of it.
2. Give the Senior Developer a small bug you have been putting off.
3. Ask the Release Engineer to write release notes for what changed since your last release.

## How it works

The team's rules are in one skill, `software-team`, which every member is told to read before it starts. In short:

- **The lightest agent that can do it well.** Most work is for the Senior Developer. The Principal Developer is for new designs, work that is hard to
  undo and work with several parts.
- **One owner.** Whoever a Todo is assigned to keeps it to the end, also while others help or review.
- **QA before you.** The author asks the QA at their level, in a chat of its own, and goes back to that chat until the work passes. QA is told to run the
  work as well as read it, and to name the commit it passed. Each QA starts on a model as strong as that of the developer it reviews.
- **Up a level when it doesn't go well.** A QA who isn't sure sends the review up. Work that fails review twice goes to a more senior
  developer.
- **A branch and a draft pull request for each task,** with the evidence on it, marked ready after QA has passed.
- **A short note when it is ready:** what works now, a link, what was not tested, and which QA passed which commit.
- **A shared memory.** `knowledge/software-team.md` holds where the code is, how you release and what was decided. The agents read it first and add to it.

These are instructions. They guide agents but don't guarantee what they do, so look at the first results yourself. It is all plain text that you can
read and change, in `skills/software-team/SKILL.md` and `org/engineering/`.

## The first look

When a Todo in the Engineering department moves to **In review** and waits for you, the hook starts the Release Engineer in a chat of its own. It is
told to check that QA passed the last commit, and to leave one comment:

- **Low risk:** only tests, only documents, or a small change to code that the Principal QA passed.
- **Needs you:** everything else. That always includes sign-in, permissions, payments, passwords and keys, stored data, releases and the checks that run on every
  change.

It is told to leave the Todo's status alone. You decide, as before.

Open **Hooks** to see each time it ran, with a link to the chat. A Todo in another department doesn't start it. Neither does a sub-task whose review is for
another agent.

### Turn the first look off

Open **Hooks** and use the switch on `software-team-first-look`. It takes effect at once.

The hook is added switched off if you already had an Engineering department, Todos in one, or an agent called `release-engineer`. It would otherwise act on
work that has nothing to do with the team. Setup tells you when that happens. Turn it on in the same place.

### Let it merge low-risk work

This is off, and only you should turn it on. The Release Engineer can then merge work it finds low risk, and close its Todo, without asking you. It needs a sign-in
to your Git host on the machine it runs on.

1. Open `~/.hundredfold/org/engineering/release-engineer.yaml`.
2. Under `## Merging`, change `Merging is off.` to `Merging is on.`
3. At the top of the file, add the line that [lets it close Todos](agents.md#let-an-agent-close-todos):

   ```yaml
   closeTodos: true
   ```

It is told to merge only what counts as low risk above, once your project's own checks have passed on the commit QA passed, and to leave the rest for you. To limit it for certain, protect your main
branch on your Git host: an instruction is not a lock.

To turn it off again, undo both changes.

## Also in the box

A Monday round-up of the team's Todos comes as a [scheduled job](cron.md), switched off. Turn it on under **Cron**. Each run uses your AI account.

The team creates no Todos of its own when it is added.

## Which model each agent gets

The team works on any [engine](engines.md). Its agents get your default engine when the team is added.

- **On Claude Code,** strong is Opus, standard is Sonnet and light is Haiku. If one isn't available, the agent gets the nearest that is.
- **On any other engine,** every agent uses that engine's default model. To give some of them a stronger or lighter one,
  [edit the agent](agents.md#edit-an-agent).

If you change your default engine later, the agents you already have keep theirs. Ask your assistant to move them.

## Make it yours

The files belong to you from the moment they are added. Upgrading Hundredfold never changes them.

- **Teach it your work.** Start with the team's note, `knowledge/software-team.md`. Write where your code is, how to run and test it, and what has already
  been decided.
- **Change an agent.** Ask your assistant, or [edit it](agents.md#edit-an-agent): "The Senior QA should also check that every new page works on a phone."
- **Change how they all work.** Edit the skill, or ask your assistant to.

Adding the team never replaces anything. If you already have an agent, a skill, a note, a job or a hook with the same name, yours stays and setup
lists what it left alone. Running the command again puts back any of the team's files that you have deleted. A hook that you deleted comes back switched off.

## Remove it

Ask your assistant: "Remove the software team." To do it yourself, first give the agents' open Todos to somebody else. Then, in
`~/.hundredfold`:

1. Remove `software-team-first-look` from `hooks` in `config.yaml`.
2. Delete the agents' files in `org/engineering/`. If the department is then empty, delete its folder.
3. Delete `skills/software-team/` and `knowledge/software-team.md`, unless you want to keep them.
4. Remove `software-team-monday-round-up` from `cron/jobs.json`.

Past chats and Todos stay.

## Related

- [Agents](agents.md)
- [Board hooks](board-hooks.md)
- [Delegation](delegation.md)
- [Departments](departments.md)
- [Skills](skills.md)
