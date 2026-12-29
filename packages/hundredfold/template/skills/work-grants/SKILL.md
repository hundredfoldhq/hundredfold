---
name: work-grants
description: Run heavy work (tests, builds, typechecks, repo-wide lint) through "hundredfold grant" so it takes turns on the machine's CPUs
---

# Work Grants Skill

Many agents share one machine. A **work grant** is permission for one command, and everything it starts, to use a number
of the machine's CPUs. Ask for one before heavy work:

```sh
hundredfold grant run -- <command> [args]
```

Heavy work is anything that keeps several CPUs busy: a test suite, a build, a typecheck, a repository-wide lint. Reading
files, `git` and one quick script are not heavy: run those as usual.

## What happens

- With room free it starts at once. Otherwise it says your place in the queue and starts by itself. Waiting is not a
  failure and not a hang.
- Output and exit code are the command's own. Messages from Hundredfold go to standard error, prefixed
  `hundredfold grant:`.
- A heavy command may be wrapped for you. If you see `hundredfold grant run --auto` in front of yours, it already asks:
  do not add a second one.
- On `unknown command 'grant'`, report that Hundredfold on this machine is too old for grants.
- Where your own permission rules can reach a shell line (a rule that denies or asks), nothing is wrapped: every line
  runs as you typed it, so heavy work queues only when you type the grant yourself.
- A grant does not have your shell's functions and aliases. If a command that normally works says `command not found`
  when it runs through a grant, it is one of those. For an alias, type out the command it stands for. For a function,
  load the file that defines it in the same grant: `hundredfold grant run --shell 'source <file>; <line>'`. The file
  must hold only the functions: `~/.bashrc` usually stops early in a shell like this one. If there is no such file, run
  `bash -ic '<line>'` without a grant: it takes no turn and keeps to your session's share. Never put `bash -ic` inside a
  grant: after a cancel it goes on with the next step.

If the wait is interrupted, ask again at once in the same way, so your place is kept.

## Options

- `--cpus N`: how many CPUs to ask for. Leave it out to get the usual size for the command.
- `--time 90m`: the longest the work may run.
- `--wait 8m`: how long to wait for a turn. Keep it shorter than your shell tool's own time limit.
- `--shell '<line>'` for a shell line with `&&`, pipes or redirects:

```sh
hundredfold grant run --shell 'cd web && pnpm test 2>&1 | tail -20'
```

## Exit codes

The command's own, except when Hundredfold stopped it. A command can exit with these numbers itself, so read the message
on standard error.

| Code | Meaning | What to do |
|---|---|---|
| 75 | still waiting at the wait limit; **no work ran** | run the same command from the same directory again at once to keep your place, which is held for ten minutes. It is not a test failure |
| 69 | this machine cannot run grants; no work ran | report the reason |
| 124 | stopped at the run limit | run less, or ask for a longer `--time` |
| 130 | cancelled | do not start it again unless you are asked to |

## Looking

- `hundredfold grant list`: what is running and waiting on this machine.
- `hundredfold grant check`: what this machine can limit.

A grant typed by hand on a machine with no agent session running shows in Hundredfold once a session next runs there.

## Rules

- Never put into a grant anything your own permission rules refuse or ask about. Inside a grant a rule may not see it.
- Do not go round the queue. Heavy work started another way, or left in the background, may be held to your session's
  small share of the machine, where it is very slow.
- No watch modes or servers under a grant: it holds its CPUs until the command ends.
- Start a server or a watch in a call of its own. A line that holds one is not wrapped, so a build in the same line does
  not queue.
- Do not start more workers than you were given. Where the limit is enforced, `HUNDREDFOLD_GRANT_CPUS` is the number.
- Never cancel another session's grant.
