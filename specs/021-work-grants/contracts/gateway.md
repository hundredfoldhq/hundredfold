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
      sessionCpus: 4          # one session without a grant; 0 = no allowance
      sessionsCpus: 12        # all sessions together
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

Unset numbers follow the host's CPUs: half for grants, an eighth for one grant (at least 2), 3/16 each for all sessions and
containers, a sixteenth for one session (at least 1). On 64 CPUs these are the numbers above. The rest is the reserve.
A mistake is reported by its path (`workGrants.hosts.build-box.grantCpus: …`), the same from the file and from Settings. A sum over
the host's CPUs is a warning, not an error. Read live: no restart.

## Heavy commands

A pure function in `G/work-grants/wrap.ts`, used by the Claude hook in the gateway and by the OpenCode plugin on the host:
`wrap(line, rules) → { line, cpus?, runMinutes? } | null`. Null means leave it alone. Null also for a line that already uses
`hundredfold grant`, that the parser cannot fully read, that ends in `&`, or on a host that is not `ready` (enforced) or has no
policy. Defaults cover test, build, typecheck and lint runs of the common JavaScript, Python, Go, Rust, make, CMake, Gradle and Maven
tools, and `docker build`. A targeted run of one file is heavy too: size is not guessed.

## Tables (session database)

- `work_grants`: the host row with `host`, unique on `(host, gateway, id)`, kept 30 days.
- `host_load`: `host, at_ms, cpus, grants_ms, sessions_ms, containers_ms, other_ms, interval_ms, waiting`. One row per sample for a day,
  then one a minute, dropped after 30 days, pruned on write at most once an hour.

## Host loop

Every 30 s per host with a backend, one call at a time, timeout 20 s: `hundredfold grant sync`, directly for `local`, by `sshRun` for
others. Only while that host has an agent session or a known grant, or had one in the last 15 minutes. It never wakes a host. A failure
leaves a gap and sets `unreachable`.

## API (operator only; refused to members and scoped sessions)

| Route | Returns |
|---|---|
| `GET /api/work-grants` | `{ enabled, hosts: [{ host, label, backend, state, reason, cpus, policy, containersLimited, uncovered, sampledAt, now, running: [grant], waiting: [grant] }] }` |
| `GET /api/work-grants/history?range=1h\|24h\|7d&host=` | `{ from, to, stepMs, hosts: [{ host, load: [{ at, grants, sessions, containers, other }], counts: [{ at, running, waiting }], grants: [grant] }] }`. CPUs, not ms. A gap is a missing point |
| `POST /api/work-grants/:host/:id/cancel` | `{ ok }` or an error with the reason |
| `POST /api/work-grants/hosts/:host/check` | the host's `grant check`, with the administrator's commands when needed |

A grant on the wire: `{ id, host, command, cwd, session, sessionTitle, employee, todo, cpusAsked, cpus, backend, state, askedAt, startedAt,
endedAt, exitCode, cpuMs, reason, place }`. A change is pushed on the existing event stream as `work-grants:changed` with the host.

`/api/features` gains `workGrantsEnabled`.

## Prompt line and skill

One line: `Heavy work (tests, builds, typechecks, repo-wide lint): run it as "hundredfold grant run -- <command>". It waits its turn and
returns the command's own exit code. Skill: work-grants.` Present for a session whose host has a backend, scoped departments
included. The skill ships in `template/skills/work-grants/` and is on disk only while the feature is on.

## Auto-Dispatch

`CapacitySnapshot.hosts`: `[{ host, cpus, cpusBusy, grantsRunning, grantsWaiting, oldestWaitMinutes, sampledAt }]`, only while the feature
is on. No refusal in code.
