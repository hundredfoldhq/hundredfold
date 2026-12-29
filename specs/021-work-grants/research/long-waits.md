# Long waits: what was run

What happens to a granted command that waits and runs for longer than an engine's own limit on a shell command, and
what ends it when its session or turn is stopped. The rules drawn from this are in `../contracts/gateway.md`, "Long
waits".

Every run used the real engine binary. OpenCode was driven by a fake model, so that the command it asks for and the
timeout it asks with are fixed. Runs are single: they show that a mechanism works or does not, and are not timings to
rely on. Times are from the start of the run.

## Claude Code 2.1.358

A `PreToolUse` hook rewrote the command to run through a stand-in for `grant run` that only sleeps first.

| Shell limit | Command | Result |
|---|---|---|
| 5 s (lowered) | waits 20 s | moved to the background; the agent is woken with the result |
| 5 s (lowered), in a sub-agent | waits 20 s | the same |
| the default | waits 660 s, exits 3 | moved to the background; the work ran; the exit code and last line reach the agent |

The `PostToolUse` report of a command moved this way carries `backgroundTaskId`, `backgroundOutputPath` and
`timedOutAfterMs`. Hundredfold did not count such a command as background work; it does now.

## OpenCode without the timeout rule

The controls, with the same stand-in.

| Version | Timeout | Command | Result |
|---|---|---|---|
| 1.19.6, 2.0.32 | the default | waits 150 s | killed at 120 s; the work never ran |
| 1.19.6, 2.0.32 | raised past the wait | waits 150 s | completes |
| 2.6.7, 2.7.0, bare `opencode run` | the default | waits 660 s | completes |

On 2.7.0, through a gateway, with a 630 s command: in run mode it completes; in server mode the turn settled idle at
609 s with the work unfinished, and the agent's answer to the result never reached the chat. That is why server mode on
2.6 and later keeps the ten-minute limit and caps the wait.

## OpenCode, run mode, with the plugins and `grant run`

Both plugins from a build, the command-timeout ceiling set to 5 s, the model asking for a 1 s timeout, a `command`
backend that takes one grant at a time. Another grant is held, so that the wrapped `pnpm test` queues.

| Version | Queued behind | Result | Total |
|---|---|---|---|
| 1.19.0 | 150 s | queued, ran, result reached the model | 161 s |
| 1.19.6 | 150 s | the same | 159 s |
| 2.0.32 | 150 s | the same | 159 s |
| 2.6.7 | 630 s | moved to the background at 600 s and left running; the result reached the model | 640 s |
| 2.7.0 | 630 s | the same | 640 s |

## OpenCode, run mode, stopping the session

The engine's process group was signalled as Hundredfold signals it: `TERM`, then `KILL` two seconds later. An OpenCode
shell command has a process group of its own, so the signal does not reach `grant run`, which has to notice.

| Version | Grant at the stop | Result |
|---|---|---|
| 2.0.32, 2.6.7, 2.7.0 | running | ended within 12 s, no process left |
| 2.0.32, 2.6.7, 2.7.0 | queued | ended within 12 s, never ran |
| 1.19.6 | running | `grant run` sees the engine gone and stops the command by the backend's steps (`INT`, 30 s, `TERM`) |
| 1.19.6 | queued | `cancelled` at once, exit 130, "its session's engine ended"; never ran |

1.19.0 was watched for 12 s only, before the queued case was fixed: both its grants were still there. The queued case
was a defect these runs found: the grant outlived its engine and started later.

On 1.19.6 a `sleep` started by the test's own `sh` script was left behind by the `command` backend, which signals only
the command it started. That backend's command has to pass signals on, as the contract expects of a real runner.

## OpenCode, server mode, through a gateway

A throwaway gateway with an OpenCode server, the plugins, the same backend and fake model, and the same 5 s ceiling and
1 s request.

| Version | Case | Result |
|---|---|---|
| 1.19.6 | queued 132 s | ran, result reached the model |
| 2.0.32 | queued about 130 s | ran, result reached the model |
| 2.7.0 | queued 178 s, then runs 360 s | ran to the end in the foreground, result reached the model |
| 2.7.0 | queued behind 400 s | gave up at four minutes with exit 75, no work ran, the model was told |

Stopping the session:

| Version | Grant at the stop | Result |
|---|---|---|
| 1.19.6, 2.0.32, 2.7.0 | queued | `cancelled`, "interrupted while waiting"; never ran |
| 1.19.6, 2.0.32, 2.7.0 | running | `cancelled`, "interrupted" |

There the shell runs under the server, which outlives a stopped turn, so watching the engine's process would not end
the grant. What ends it is OpenCode aborting the turn: it signals the shell command, and `grant run` gets the signal.
Hundredfold starts one server for each session, so no other session's commands run under it. Another grant held on the
same host was left alone by each stop.

### Seen once, not explained

In one batch of four containers, all three OpenCode 2 long runs (one on 2.0.32, two on 2.7.0) ended wrongly: as the
granted command exited (finished, or gave up its wait), the server recorded the call as interrupted and told the model
"The server restarted while you were working", which OpenCode says when it resumes a turn after a restart. The result
never reached the model. Eight later long runs of the same kinds, on the same build and a newer one, including the same
four-container batch again, all delivered their results. The gateway had logged one server start in each of the three.
Their server logs were not kept, so the cause is not known.
