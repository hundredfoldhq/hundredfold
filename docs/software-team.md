# The software team

When you set up Hundredfold, you choose who to start with:

| Choice | Good for | With `hundredfold setup` |
|---|---|---|
| **Just the assistant** | Starting small: one general agent. Add others when you need them | The default |
| **Software team** | Building and looking after software: seven agents who plan, build, review and release | `--team software-team` |

This page is about the software team. It is a starting point: try it on real work, then change it until it is yours.

> [!IMPORTANT]
> **Two things in the team start by themselves.** [Board hooks](board-hooks.md) start the Release Engineer to take a first look when a Todo is ready for
> you, and to clean up when a Todo is done. Each start uses your AI account. [Turn them off](#turn-the-hooks-off) under **Hooks**.
>
> The Release Engineer can also merge a pull request and close a Todo. It is told to do that [only for a Todo you labelled `auto-merge`](#let-it-merge-one-for-you).
> That is an instruction, not a lock.

## Add it

- **In the dashboard:** the setup wizard asks after you choose an engine.
- **In a terminal:** `hundredfold setup` asks on a new install. To choose without the question:

  ```bash
  hundredfold setup --team software-team
  ```

- **If your agent installs Hundredfold for you:** it asks you.

The same command adds the team to a home you already have, while it is running. The agents appear on the map a moment later.

You can also use **Settings**, **Reset**, **Re-run Onboarding**. Saving there rewrites `config.yaml` without its comments. The command keeps them.

Install an [engine](engines.md) first. The agents run on it, so the team is only added once there is one.

Your assistant then introduces the team in your first chat, offers to fit it to your work, and gives one member a small job so that you can
watch.

## Who is in it

![The organisation map with the software team: the Principal Developer above six colleagues in the Engineering department](../assets/docs/software-team-map.png)

| Agent | What it does | Model |
|---|---|---|
| Principal Developer | Leads. Plans large or risky work and hands out the parts | Strong |
| Senior Developer | Takes most features and fixes | Standard |
| Junior Developer | Takes very simple chores (lint, typos, formatting), and jobs you give it by name | Light |
| Principal QA | Reviews the Principal Developer's work, releases, and anything touching security or stored data | Strong |
| Senior QA | Reviews the Senior Developer's work, and what the Junior QA is unsure about | Standard |
| Junior QA | Reviews the Junior Developer's work | Light |
| Release Engineer | Takes a first look at finished work, cleans up after it, and prepares releases. Told to ask before it publishes | Standard |

**Try first:**

1. Tell the Principal Developer where your code is and ask for a short tour of it.
2. Give the Senior Developer a small bug you have been putting off.
3. Ask the Release Engineer to write release notes for what changed since your last release.

## How it works

The team's rules are in one skill, `software-team`, which every member is told to read before it starts. In short:

- **Most work is for the Senior Developer.** The Principal Developer is for new designs, work that is hard to undo and work with several parts. The
  Junior Developer gets only very simple chores, unless you ask it yourself.
- **One owner.** Whoever a Todo is assigned to keeps it to the end, also while others help or review. The one exception is a Todo that is passed to a more senior developer.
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

When a Todo in the Engineering department moves to **In review** and waits for you, a hook starts the Release Engineer in a chat of its own. It is
told to check that QA passed the last commit, and to leave one comment:

- **Low risk:** only tests, only documents, or a small change to code that the Principal QA passed.
- **Needs you:** everything else. That always includes sign-in, permissions, payments, passwords and keys, stored data, releases and the checks that run on every
  change.

This is advice. It is told to leave the Todo's status alone, and you decide, as before.

A Todo in another department doesn't start it. Neither does a sub-task whose review is for another agent.

## Let it merge one for you

Put the label `auto-merge` on a Todo, and the Release Engineer may merge its pull request and close the Todo without asking you. It is told to do so only when
all of this is true, and to only advise otherwise:

- It found QA's pass for the latest commit in the chat with QA. The author's word is not enough.
- The project's own checks are green on that commit, and it merges without conflicts.
- The Todo has no open sub-tasks, and the Release Engineer had no hand in the work itself.

1. Open the Todo and choose **Labels**. The first time, type `auto-merge` and create it.
2. Do this before the work is ready. If it is **In review** already, add the label and then write a comment: `@release-engineer please merge this.`

The label covers that one Todo. To change your mind, take it off before the work is ready.

- **It needs a sign-in** to your Git host on the machine it runs on.
- **Add it yourself.** The Release Engineer is told to look in the Todo's history for who added the label, also when it was set as the Todo was created. If
  that wasn't you, or it can't tell, it only advises. So a label that an agent added because you asked it to doesn't count.
- **This is an instruction, not a lock.** Besides you, the agent a Todo is assigned to and the one that created it can change its labels. All agents are told to
  leave this one alone, but nothing in Hundredfold stops those two. The history isn't proof either: an agent that can run commands on this machine could make a change that is recorded as yours. To be certain, protect your main branch on
  your Git host.
- **It comes with the right to close Todos.** Its file has [`closeTodos: true`](agents.md#let-an-agent-close-todos), which lets it close any Todo that is
  **In review**, with or without the label, except work it had a hand in. Remove that line if you don't want this. It then can't close a Todo after merging.

## The clean-up

When a Todo in the Engineering department is **Done**, whether you or an agent closed it, a second hook starts the Release Engineer to clear away what it and its sub-tasks left on the machine:

- **A worktree** goes only if its pull request is merged and nothing in it would be lost: no uncommitted work, no commit missing from that pull request, no
  private settings file.
- **Something still running,** such as a server, is stopped only if it belongs to that task.

It is told to keep anything it isn't sure about, and to say in one line what it removed or kept. If there was nothing to clean up, it says nothing.

Closing a Todo together with its sub-tasks starts it once. Closing a sub-task on its own doesn't start it, and neither does closing an Engineering sub-task
together with a parent in another department. Cancelling a Todo doesn't start it either: clear away what is left yourself, or ask the Release Engineer to.

Like the merging, this is an instruction to an agent. Hundredfold doesn't check what it removes, so work you can't lose should be pushed.

## Turn the hooks off

Open **Hooks**. It lists each time they ran, with a link to the chat, and has a switch for each: `software-team-first-look` and `software-team-clean-up`. A switch
takes effect at once.

Both are added switched off if you already had an Engineering department, Todos in one, or an agent called `release-engineer`. They would otherwise act on
work that has nothing to do with the team. Setup tells you when that happens. Turn them on in the same place.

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

1. Remove `software-team-first-look` and `software-team-clean-up` from `hooks` in `config.yaml`.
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
