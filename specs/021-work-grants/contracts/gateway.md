# Contract: in the gateway

## `config.yaml`

```yaml
workGrants:
  enabled: false
  hosts:
    local:                    # the gateway's own machine; other keys are remote host destinations
      backend: enforced       # off | enforced | command
      grantCpus: 32           # all grants together
      grantSize: 8            # one grant, unless it or its command says otherwise
      sessionCpus: 4          # one session without a grant; 0 = no limit
      sessionsCpus: 12        # all sessions together; 0 = no limit
      containerCpus: 12       # what the administrator's step was given; shown, and used in the sum check
      waitMinutes: 25
      runMinutes: 60
    build-box:
      backend: command
      command: ["my-grant", "run", "--"]
      atOnce: 4               # optional
  wrap: true
  heavy:                      # added to the defaults; `remove` takes defaults away
    add: [{ match: "make release", cpus: 16, runMinutes: 90 }]
    remove: ["pnpm build"]
```

`match` is one or more words. It matches a command whose first words are the same, comparing the program by its file name and
skipping variable settings. The words are compared as typed first. Only if no rule matches are they compared again with a leading `npx`,
`pnpm exec`, `yarn`, `nice`, `time`, `env` or `timeout` (with its options and duration) skipped. In both passes the options a package manager
takes before its command are skipped too, for `pnpm`, `npm`, `yarn` and `bun`: `pnpm -r test` and `pnpm --filter web test` match `pnpm test`.
Which options take a value is a fixed list per manager; an option not on it means no match, because the next word could be its value. A shell builtin (`test`, `[`, `time` alone) never matches as typed. The longest match wins. `remove` names a
default by its exact `match`; a name that is no default is a warning and is otherwise ignored, from the file and from Settings: a later version may rename a
default, and that must never keep a gateway from starting.

Unset numbers are worked out on the host (its CPU count is not known here) and come back in `effective`. They follow the host's CPUs: half for grants, an eighth for one grant (at least 2), 3/16 each for all sessions and
containers, a sixteenth for one session (at least 1). On 64 CPUs these are the numbers above. The rest is the reserve.
A mistake is reported by its path (`workGrants.hosts.build-box.grantCpus: …`), the same from the file and from Settings. A sum over
the host's CPUs is a warning, not an error. Read live: no restart.

## Heavy commands

A pure function in `G/work-grants/wrap.ts`, used by the Claude hook in the gateway and by the OpenCode plugin on the host:
`wrap(line, rules, cli) → { line } | null`, where the new line is `<cli> grant run --auto … --shell '<line>'` with
`cli` the absolute words from `sync` (OpenCode's plugin reads them from the session's environment: host contract, "Prelude"). Null means leave it alone. It
puts no size in the line: `grant run` works that out on the host (host contract, "Size and time"), so a grant typed by hand is treated the same. Null also for a line that already uses
`hundredfold grant`, that the parser cannot fully read, that holds an unquoted `**` (the shell that runs the line may match fewer files), that ends in `&`, that holds a server or a watch (below), or on a host that has no policy or, for an
enforced one, whose last answer was not `ready`. Both sides decide from the host's **last answer**: a call that fails or times out changes
nothing, because a busy host is the one most likely to miss it, and `--auto` runs the work anyway where a grant cannot be had. That needs a
`hundredfold` that starts: where a file the `cli` words name is gone (an upgrade moved it), the hook relay and the plugin, which run on that machine,
leave the line as typed. Nothing is wrapped on Windows in this version; the docs say so. Defaults cover test, build, typecheck and lint runs of the common JavaScript, Python, Go, Rust, make, CMake, Gradle and Maven
tools, and `docker build`. A targeted run of one file is heavy too: size is not guessed.

**Servers and watches stay as typed.** They do not end, so a grant would hold its CPUs for nothing and then kill them. A line is left alone where any
command in it, matched or not, is one of these:

- It serves: `dev`, `serve`, `start`, `up`, `bootRun` or `spring-boot:run` stands as the **script, target or subcommand** of a program that runs
  such things: a package manager (with or without `run`), `make`, `turbo`, `nx`, `gradle`, `mvn`, `docker compose`, or the matched tool itself
  (`webpack serve`), its options skipped. The word anywhere else means nothing: `git checkout dev && pnpm test` and
  `systemctl start postgresql && make test` are wrapped. `docker compose up` with `-d`, `--detach` or `--wait` returns by itself, so it is no server;
  `pnpm up`, `npm up` and `yarn up` update packages. Other forms that do end (`docker compose start`, `up --abort-on-container-exit`,
  `gh pr checks --watch`) are left as typed all the same: that is the safe side, and the list stays short.
- It watches: `--watch`, `--watchAll`, `watch` as its subcommand, or `-w` for a tool where that means watch (`tsc`, `vue-tsc`, `rollup`, `webpack`,
  `vite build`). `--watch=false`, `--watchAll=false` and `--no-watch` turn watching off.

A rule the operator added that names such a word itself still wraps. The skill and the docs say: start a server in a call of its own.

A plain `cd <directory> &&` at the start stays in front of the grant (`cd web && <cli> grant run --auto … --shell 'pnpm test'`), because an agent's
shell keeps its directory between commands. A `cd` anywhere else outside a subshell: null. Only when `&&` and `|` alone join the rest: with `;`, `||` or
a newline after it, the line would do something else when the directory is missing, so: null.

**The user's own permission rules win.** What the user's rules refuse or ask about with the feature off, they refuse or ask about with it on. An
engine checks its rules against the rewritten line, where the command is one quoted argument, so a rule that denies `git push` would not see it
in `pnpm test && git push`, and one that denies reading `secret.txt` would not see it in `make test && cat secret.txt`. So every line stays as
typed, and only the session allowance holds, where the session's settings hold a deny or ask rule that can reach a shell line, or should be
readable and are not.

- Claude: any deny or ask rule counts, for whatever tool (`Bash`, `Read`, `Edit`, `Write`, a name not known here), except one for a tool that
  has nothing to do with a shell line: `mcp__*`, `WebSearch`, `Skill`, `Agent` or `Task`. The tools Hundredfold itself takes from every session
  on the command line (`AskUserQuestion`, `ExitPlanMode`, `Workflow`) are no rule of the user's either.
- OpenCode: a deny or ask rule for the shell or for files outside the project, and any other rule that version checks a shell line against. A
  built-in default that Hundredfold's way of running the engine approves by itself is no such rule: with it, nothing differs.

A Claude session that is not in bypass mode is never wrapped: the rewrite would skip the approval it asks for. Nor is one whose settings turn on
Claude's sandbox: what the sandbox leaves out is told by the command's name, which a wrapped line hides.
Nor is any Claude session while `engines.claude.autoApproveSafetyPrompts` is `false`: Claude asks about some removals in bypass mode too, that
setting leaves the answer to a person, and Claude would not see the removal in a wrapped line. A turn a person types in Claude's terminal view is
not wrapped either, whatever the setting: its questions are that person's to answer. A turn Claude starts by itself, when background work
ends, is wrapped: it is where an agent goes on after a long wait, nobody answers its questions either way, and the command policy still judges
what is inside the grant.

One case is accepted in this version, and the docs say it: on OpenCode 1.x, for a message a person types in the terminal view, OpenCode's
built-in question about files outside the project is left to that person, and a wrapped line does not raise it. The plugin cannot tell such a
message from any other. A rule of the user's own for those files still keeps the line as typed.

This is decided on the machine the engine runs on, because only there can the settings be read: for Claude in the hook relay, which drops the
rewrite (managed, user, project and local settings, and what Hundredfold passes on the command line); for OpenCode in the plugin, from the
resolved configuration, the agent's included. A missing file is no rule. The skill and the docs say it, and that such a session queues heavy work
only when the agent types the grant itself.

A wrapped line runs without the functions and aliases of the agent's own shell. The skill and the docs say what to do for a command that is a
function: load the file that defines it in the same grant, `hundredfold grant run --shell 'source <file>; <line>'`. The file must hold only the
functions: a stock `~/.bashrc` returns early in a shell that is not interactive. Where there is no such file, `bash -ic '<line>'` runs it with no
grant and no queue. An alias cannot be loaded this way: type the command it stands for. Never the two together: an interactive bash inside a grant goes on with the next step after a cancel.

## Long waits

A granted command may wait and then run for longer than an engine's own limit on a shell command. What was run on real engines is in
`research/long-waits.md`. This holds for a grant typed by hand as well as a wrapped one.

- **Claude Code** moves the command to the background at its limit and wakes the agent with the result. Hundredfold tracks a command moved
  that way like one the agent put there.
- **OpenCode 1.x and 2.0**, both modes: the command-timeout plugin sets the limit of a granted command, whatever the model asked for, to its longest wait plus its longest
  run (`--wait` and `--time` where given) plus five minutes. Without that the command is killed and the work never runs.
- **OpenCode 2.6 and later, run mode**: the engine moves any command to the background after ten minutes and the turn waits for it. The
  command-timeout plugin leaves a granted one running.
- **OpenCode 2.6 and later, server mode**: not supported for long work in this version. The turn would end while the work runs, and the
  agent's answer to the result would not reach the chat. So the command-timeout plugin's ten-minute limit stays, for granted commands too, as
  for every command there today. A granted command always gets the full ten minutes, also when the model asked for less. To leave the work time, a wait gives up after four minutes (75, "ask again", the place is kept): the gateway
  sets `HUNDREDFOLD_GRANT_MAX_WAIT_MINUTES=4` for such sessions, and `grant run` never waits longer than that, whatever `--wait` says.
  The docs name the limit.

Stopping the session ends its grants. So does stopping a turn that is waiting on the granted command. An interrupt that leaves background
work running today still does.

## Command policy

The policy that judges a shell command judges the command **inside** `hundredfold grant run`, in both forms, as if it had been typed
alone, on Claude and OpenCode. A grant is never a way past it.

## Tables (session database)

- `work_grants`: the host row with `host`, unique on `(host, id)`, kept 30 days. Includes other gateways' and people's grants on that host.
- `host_load`: `host, at_ms, cpus, grants_ms, sessions_ms, containers_ms, other_ms, interval_ms, waiting`. One row per sample for a day,
  then one a minute, dropped after 30 days, pruned on write at most once an hour.

## Host loop

Every 30 s per host with a backend, one call at a time, timeout 20 s: `hundredfold grant sync`, directly for `local`, by `sshRun` for
others. Only while that host has an agent session or a known grant, or had one in the last 15 minutes. It never wakes a host. A failure
leaves a gap and sets `unreachable`.

It also runs once, in the background, when the policy changes and when a session starts on a host that is due one. A session never waits
for it. The first session on a new host therefore starts without an allowance, and is counted as uncovered.

## API (operator only; refused to members and scoped sessions)

| Route | Returns |
|---|---|
| `GET /api/work-grants` | `{ enabled, wrap, heavy: { defaults: [rule], add, remove }, wrapsOn: [engine], hosts: [{ host, label, backend, state, reason, cpus, configured, effective, gateways, containersLimited, uncovered, sampledAt, now, running: [grant], waiting: [grant] }] }`. `configured` is what `config.yaml` says, unset as null. `wrapsOn`: the engines whose heavy commands are wrapped with the settings as they are, so without `claude` while `engines.claude.autoApproveSafetyPrompts` is `false` |
| `GET /api/work-grants/history?range=1h\|24h\|7d&host=` | `{ from, to, stepMs, hosts: [{ host, load: [{ at, grants, sessions, containers, other }], counts: [{ at, running, waiting }], grants: [grant] }] }`. CPUs, not ms. A gap is a missing point |
| `POST /api/work-grants/:host/:id/cancel` | `{ ok }` or an error with the reason |
| `POST /api/work-grants/hosts/:host/check` | the host's `grant check --json` as it is |

A grant on the wire: `{ id, host, mine, command, cwd, session, sessionTitle, employee, todo, cpusAsked, cpus, backend, state, askedAt, startedAt,
endedAt, exitCode, cpuMs, reason, place }`. `mine` is false for another gateway's and for a person's, and `session` is null
for a person's. The gateway sets `todo` to the Todo the session is working
on when it first sees the grant, and keeps it. A change is pushed on the existing event stream as `work-grants:changed` with the host.

Shapes used above:

- Every time is epoch milliseconds.
- `hosts` lists `local`, every host agents run on and every host in the settings, also while the feature is off, so Settings can show them.
  Hosts are not added by hand: they come from where agents run.
- `configured` and `effective`: the policy fields `backend, grantCpus, grantSize, sessionCpus, sessionsCpus, containerCpus, atOnce,
  waitMinutes, runMinutes, command`. `effective` is null before the first `sync`.
- `now`: the latest sample, `{ at, grants, sessions, containers, other, waiting }`, in CPUs. `containers` is null where it cannot be told, `waiting`
  is the percentage below or null. `now` is null for a host never sampled and for a command host.
- Host `state`: `off | ready | not-working | unreachable | unchecked`. Grant `state`: as in the host contract.
- `place`: from 1, in the order the host would start them; null unless queued.
- History `grants`: every grant that overlaps the range, running and waiting ones included.
- Settings are saved through the existing config route under `workGrants`. A null number means unset, and is not written to the file.

`/api/features` gains `workGrantsEnabled`.

## Prompt line and skill

One line: `Heavy work (tests, builds, typechecks, repo-wide lint): run it as "hundredfold grant run -- <command>". It waits its turn and
returns the command's own exit code. Skill: work-grants.` Present for a session whose host has a backend, scoped departments
included. The skill ships in `template/skills/work-grants/` and is on disk only while the feature is on.

## Auto-Dispatch

`CapacitySnapshot.hosts`: `[{ host, cpus, cpusBusy, grantsRunning, grantsWaiting, oldestWaitMinutes, sampledAt }]`, only while the feature
is on, with `hostsNote` beside it: one line for the walk agent saying what `hosts` is. The shipped walk text does not mention work grants. No refusal in code.
