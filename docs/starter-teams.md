# Starter teams

A starter team is a ready-made group of agents to begin with, so that you don't have to invent an organisation on your first day.
Pick one while you set up, try it on real work, then change it until it is yours.

There are three. If you don't want a team yet, choose **Just the assistant**. That is the default.

| Choice | Good for | Id |
|---|---|---|
| Just the assistant | Starting small: one general agent. Add others when you need them | None. Leave out `--team` |
| [Software team](#software-team) | Building and looking after software | `software-team` |
| [Product studio](#product-studio) | Taking an idea to something people can use | `product-studio` |
| [Research desk](#research-desk) | Answers with sources you can check | `research-desk` |

## Choose one

- **In the dashboard:** the setup wizard asks after you choose an engine.
- **In a terminal:** `hundredfold setup` asks on a new install. To choose without the question, name the team:

  ```bash
  hundredfold setup --team software-team
  ```

- **If your agent installs Hundredfold for you:** it asks which team you want.

Install an [engine](engines.md) first. A team's agents run on it, so a team is only added once there is one.

Your assistant then introduces the team in your first chat, offers to fit it to your work, and gives one member a small job so that you can
watch.

How a team is set up, as described below, is written in its agents' instructions, its skills and its note. Instructions guide agents but don't
guarantee what they do, so look at the first results yourself. It is all plain text that you can read and change.

Nothing in a team starts by itself. Its scheduled job, if it has one, is switched off, and it creates no Todos.

## Software team

![The organisation map with the software team: the Principal Developer above six colleagues in the Engineering department](../assets/docs/starter-team-software.png)

| Agent | What it does | Model |
|---|---|---|
| Principal Developer | Leads. Plans large or risky work and hands out the parts | Strong |
| Senior Developer | Takes most features and fixes | Standard |
| Junior Developer | Takes small jobs with exact instructions | Light |
| Principal QA | Reviews the Principal Developer's work, and anything touching security, stored data or releases | Strong |
| Senior QA | Reviews the Senior Developer's work, and what the Junior QA is unsure about | Standard |
| Junior QA | Reviews the Junior Developer's work | Light |
| Release Engineer | Prepares releases and checks what went out. Told to ask before it publishes | Standard |

**How it is set up.** Agents are told to give a job to the lightest agent that can do it well, and to move it up when it turns out harder than
it looked. The author is told to keep the Todo from start to finish, and to ask the QA at their level to check the work before it comes to you.
Each QA starts on a model as strong as that of the developer it reviews, and is told to send a change up when it isn't sure.

**It also brings** a skill for asking for and doing reviews (`software-team-review`), a team note (`knowledge/software-team.md`) and a
Monday round-up, switched off.

**Try first:**

1. Tell the Principal Developer where your code is and ask for a short tour of it.
2. Give the Senior Developer a small bug you have been putting off, and ask for a review before it comes back to you.
3. Ask the Release Engineer to write release notes for what changed since your last release.

## Product studio

![The organisation map with the product studio: the Product Lead and four colleagues, spread over the Product, Design, Engineering and Content departments](../assets/docs/starter-team-studio.png)

| Agent | Department | What it does | Model |
|---|---|---|---|
| Product Lead | Product | Leads. Turns an idea into a one-page brief and runs the work | Strong |
| Product Designer | Design | Designs the screens and the steps between them | Standard |
| Product Developer | Engineering | Builds it | Standard |
| Content Writer | Content | Writes the words in it and about it. Told not to publish | Standard |
| Product Reviewer | Product | Tries it as a new user and checks it against the brief | Standard |

**How it is set up.** Everyone is told to work from one brief. The Product Lead's job is to pass the work from department to department, each
giving the next what it made, and to bring you one finished thing. The Product Reviewer is meant to have the last look.

**It also brings** a skill for writing the brief and passing work on (`product-studio-brief`) and a team note
(`knowledge/product-studio.md`).

**Try first:**

1. Describe an idea to the Product Lead in two sentences and ask for a one-page brief.
2. Ask the Product Designer for two different versions of one screen.
3. Give the Product Reviewer the address of your website and ask what would confuse a first-time visitor.

## Research desk

![The organisation map with the research desk: the Research Lead above an analyst, a writer and a fact-checker in the Research department](../assets/docs/starter-team-research.png)

| Agent | What it does | Model |
|---|---|---|
| Research Lead | Leads. Sharpens the question and owns the answer | Strong |
| Research Analyst | Finds the sources and records what they say | Standard |
| Report Writer | Turns the findings into something short and clear | Standard |
| Fact-checker | Checks the claims against their sources | Standard |

**How it is set up.** The agents are told to keep each claim with its source, from the first note to the final page. The Fact-checker has no part
in the research. It is told to go back to the sources and mark what holds, what is overstated and what could not be checked.

**It also brings** a skill for the shape of findings and reports (`research-desk-report`), a team note (`knowledge/research-desk.md`) and a
weekly look at the subjects you care about, switched off.

**Try first:**

1. Ask the Research Lead a question you need answered before a decision, and say what the decision is.
2. Give the Fact-checker something you wrote and ask which claims don't hold up.
3. Ask the Research Analyst to compare three products you are choosing between.

## Which model each agent gets

A team works on any [engine](engines.md). Its agents get your default engine when the team is added.

- **On Claude Code,** strong is Opus, standard is Sonnet and light is Haiku. If one isn't available, the agent gets the nearest that is.
- **On any other engine,** every agent uses that engine's default model. To give some of them a stronger or lighter one,
  [edit the agent](agents.md#edit-an-agent).

If you change your default engine later, the agents you already have keep theirs. Ask your assistant to move them.

## Make it yours

The files belong to you from the moment they are added. Upgrading Hundredfold never changes them.

- **Teach it your work.** Start with the team's note. Write where your code or documents are, and what has already been decided. The agents
  read it before they start and add to it as they learn.
- **Change an agent.** Ask your assistant, or [edit it](agents.md#edit-an-agent): "The Senior QA should also check that every new page works
  on a phone."
- **Turn on the scheduled job.** Open **Cron** and use its switch. Each run uses your AI account.

## Add one later

Run setup again with the team's id. It works while Hundredfold is running, and the agents appear on the map a moment later:

```bash
hundredfold setup --team research-desk
```

You can have more than one team. Adding one never replaces anything: if you already have an agent, a skill, a note or a job with the same name,
yours stays and setup lists what it left alone. Running it again puts back any of the team's files that you have deleted.

## Remove one

Ask your assistant: "Remove the research desk." To do it yourself, first give the agents' open Todos to somebody else. Then, in
`~/.hundredfold`:

1. Delete the agents' files in `org/`. If a department is then empty, delete its folder.
2. Delete the team's folder in `skills/` and its note in `knowledge/`, unless you want to keep them.
3. Remove its job from `cron/jobs.json`.

Past chats and Todos stay.

## Example: start the review automatically

In these teams the author is told to ask for a review. If you would rather have the board start one, add a [board hook](board-hooks.md) to
`config.yaml`. This one is for the Software team, and starts its Principal QA whenever a Todo in Engineering is ready for you:

```yaml
hooks:
  - name: second-look
    event: todo.status_changed
    match:
      to: in_review
      department: engineering
      reviewAddressee: operator
    action:
      spawn:
        employee: principal-qa
        prompt: >
          {{todo.id}} is ready for the operator. Check it against what was asked and comment on the Todo with what you find.
          Leave its status alone.
```

A team never adds a hook for you, because each one that starts an agent uses your AI account.

## Related

- [Agents](agents.md)
- [Delegation](delegation.md)
- [Departments](departments.md)
- [Skills](skills.md)
- [Cron jobs](cron.md)
