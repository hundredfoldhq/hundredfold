# Skills

A skill is a set of written instructions for one kind of job: how you publish a release, how you write a report, which checks to
run. Agents read a skill when they need it, so you explain something once and every agent does it the same way.

## See and edit your skills

Open **Skills** and click a skill to read it. On one you made or installed, **Edit** changes it (press **Save** when you are done)
and **Remove** deletes it. The [skills that come with Hundredfold](#skills-that-come-with-hundredfold) are read-only: press
**Make a copy** to get one you can change.

Each skill is a folder in `~/.hundredfold/skills/` with a `SKILL.md` file in it, so you can edit it there too.

In a chat, type `/` to choose a skill to use. Agents also pick skills up by themselves when the description fits what they are
doing.

## Make a skill

Ask an agent in a chat, ideally after you have done the job together once:

> Turn what we did into a skill called weekly-report. Include the questions you had to ask me.

The skill appears on the **Skills** page as soon as it is saved. Apart from **Make a copy**, there is no button for making one.

A skill looks like this:

```markdown
---
name: weekly-report
description: Write the weekly report from finished Todos and send it for review
---

# Weekly report

1. List the Todos finished since last Monday.
2. Group them by department. Leave out anything labelled "internal".
3. Write one line for each, starting with what changed for the reader.
4. Attach the report to the Todo and hand it over for review.
```

The `description` matters most. Agents see it before they open the skill and decide from it whether to use it. Say what the skill
does and when it applies. Never put passwords or keys in a skill.

## Install skills other people made

[skills.sh](https://skills.sh) is a public registry of skills. Search it and install from a terminal:

```bash
hundredfold skills find changelog
hundredfold skills add owner/repo@skill-name
```

| Command | What it does |
|---|---|
| `hundredfold skills find [query]` | Search the registry |
| `hundredfold skills add <package>` | Install a skill |
| `hundredfold skills list` | List the skills you have |
| `hundredfold skills update` | Fetch the latest version of everything you installed |
| `hundredfold skills remove <name>` | Remove a skill |
| `hundredfold skills restore` | Install everything listed in `skills.json` again |

These commands use `npx`, which comes with Node.js. You can also ask an agent to find and install a skill for you.

A skill tells your agents what to do, on your machine, with your accounts. Read one before you install it.

## Remove a skill

Open it on the **Skills** page and press **Remove**, or run `hundredfold skills remove <name>`.

## Skills that come with Hundredfold

| Skill | What it covers |
|---|---|
| `calendar`, `calendar-scheduler` | Reading and planning the calendar |
| `create-app` | Building a [custom app](apps.md) |
| `cron-manager` | Creating and changing [cron jobs](cron.md) |
| `delegation` | Handing work to other agents |
| `find-and-install` | Finding skills on skills.sh |
| `management` | Creating and changing agents and departments |
| `new`, `status`, `sync` | Starting a fresh chat, showing its state, catching up on another agent's chat |
| `notes` | Reading and writing [notes](notes.md) |
| `onboarding` | The first conversation after setup |
| `self-heal` | Finding and fixing configuration problems |
| `skill-creator` | Writing new skills |
| `todo-handling` | Working with [Todos](todos.md) |

**Don't edit these.** Each time the gateway starts, it puts them back as they were shipped, and brings back any you deleted. If you had
changed one, your copy goes to `~/.hundredfold/.migration-backups/`. To change what one does, open it, press **Make a copy** and
edit the copy.

The skills you made or installed are never touched, by a restart or by an upgrade.

## Limits

Agents in a [closed department](departments.md) get only the skills you list for that department.

## Related

- [Agents](agents.md)
- [Notes](notes.md)
- [Upgrade](upgrading.md)
- [Command line](cli.md)
