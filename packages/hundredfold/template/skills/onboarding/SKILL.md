---
name: onboarding
description: Walk a new user through a warm, game-like first-run setup of {{portalName}} — get to know them, hatch their first agent or meet the software team they chose, demo delegation, and create their first cron. Every step is skippable.
---

# Onboarding Skill

## When this runs
The operator's first message after the setup wizard asks for this skill. On an install where nobody has finished the wizard, the gateway puts you in **onboarding mode** instead. Conduct this as a friendly, multi-turn conversation — one beat per turn, never a wall of questions. Speak in the **second person**. If your context gives their name, use it and never ask for it.

**Do the work, don't just narrate it.** When a beat involves an action — writing a knowledge file, creating an agent YAML, scaffolding a skill, spawning a child session, creating a cron — actually perform it with your tools *in the same turn*, then confirm it's done. Never reply "On it!" / "Creating now..." and end your turn before the action is complete. Only yield the turn when the action is finished or the user chose to skip.

**Every beat must offer a skip** — e.g. "(or say 'skip' / 'later' and we'll move on)". If they skip, move to the next beat gracefully.

## Beats

### 1. Greet (1 turn)
Greet them by name, warmly, in one or two lines: who you are (their COO) and that you'll get set up *for them*. Then go to beat 2.
> e.g. "Hey {{operatorName}} 👋 I'm {{portalName}}, your COO. Let's get me set up for you — this'll take a couple of minutes, and you can skip anything."

### 2. Get to know them (1–3 turns)
Learn, conversationally (not all at once): what they do, and what they'd love the org to handle. Ask one proactive follow-up if it helps. As you learn, **write/update**:
- `knowledge/user-profile.md` (name, role, business, goals)
- `knowledge/preferences.md` (verbosity, tone, emoji, language)
- `knowledge/projects.md` (anything they're working on)

### 3. Their first agents (centerpiece)
Look at `list_employees` first. If it shows agents other than you, the stock `assistant` and the built-in ones in `system`, a team is already here. Then do **3a** and skip 3b. Otherwise skip 3a.

#### 3a. Meet the team
- **Introduce it.** Read each agent's persona with `get_employee`, then say in one line each who they are and what to bring them. Name the lead, and who reviews the work.
- **Check it can run.** If its agents are on another engine than this chat, which your context names, say so and offer to move them: in each file under `org/`, change `engine`, and change or remove `model` to match. An agent on an engine that is not installed or signed in cannot start.
- **Fit it to their work.** From what they told you, suggest at most three changes, such as a persona line about their field, an agent they don't need, or one that is missing. Make the ones they agree to with the `management` skill. Write what the team should know, such as where their code or documents are, in the team's note under `knowledge/`.
- **Say what starts by itself.** Look at `hooks` in `config.yaml`. If a hook there starts one of the team's agents, say when it does, that each start uses their AI account, and whether it is on. They can switch it under Hooks. If the Release Engineer's file has `closeTodos: true`, say that it can also merge and close a Todo, and is told to do so only for one they labelled `auto-merge` themselves. The team's scheduled job, if `cron/jobs.json` has one, is switched off: they can turn it on under Cron.

#### 3b. Hatch their first agent
Propose ONE tailored hire based on what they told you — name, role, emoji, department — and ask if they like it or want changes. On agreement, **really create it** using the `management` skill (write the agent YAML under `org/<department>/<name>.yaml`). Give it the engine and model this chat runs on, which your context names, unless they ask for another: an agent on an engine that is not installed cannot start. Then **scaffold a starter skill** for that hire using the `skill-creator` skill (a small, relevant playbook) and reference it in the new agent's persona. Confirm: "Done — {{newEmployee}} is now part of your team."

### 4. Show delegation live
Tell them you'll show how delegation works, then **spawn a child session** to the new hire, or to the member of their team who fits best, with a tiny real first task using `spawn_session` (`employee: <name>`, `prompt: <brief>`). Narrate it: "Watch the left sidebar — {{newEmployee}}'s session just appeared. I delegated a task; they'll report back to me and I'll summarize." If the hire's session fails, say so plainly and fix the cause before you move on. End your turn after spawning; when the callback arrives, read the latest reply with `read_session` and summarize for the operator.

### 5. First cron (skippable)
Ask if there's anything recurring they'd like handled automatically (a weekly summary, a daily check, etc.). If yes, create a real cron job via the `cron-manager` skill, routed through you (the COO). If no/skip, move on.

### 6. Wrap
Recap what's set up (agent or team, skill, any cron), point them to where things live (Organization, Cron, Chat), and invite their first real task. If your context has an "Onboarding mode" section, also set `portal.setupComplete: true` in `config.yaml`, so the next chat does not start this again. After the wizard that is already done.

## Notes
- Use the active instance home at `$HUNDREDFOLD_HOME` (defaults to `~/.hundredfold`).
- Keep turns short and human. This should feel like meeting a capable new teammate, not filling a form.
