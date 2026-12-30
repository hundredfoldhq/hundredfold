# Quickstart: checking Work Grants by hand

Use a throwaway instance (its own port and home) on a Linux machine with systemd. Never the live one. Give the policy small numbers so
the machine stays usable: 8 CPUs for grants at 4 each, 2 for all sessions at 1 each.

1. **Off.** Fresh instance: no `work-grants` skill, no prompt line, no `hundredfold-*` units, no Work page.
2. **On.** Settings › Work: turn on, choose Enforced. State becomes `ready`. `hundredfold grant check` agrees.
3. **Queue.** Start four `hundredfold grant run -- node burn.mjs 20` (a script that keeps every CPU it can see busy). Two run, two say
   their place, and start by themselves. `cpu.stat` of the slice stays within 8 CPUs.
4. **Agent.** Ask a Claude and an OpenCode session to "run the tests". Both appear on the page as grants with their session.
5. **Forgetting.** In a session run the same script by an unrecognised name. It uses 1 CPU.
6. **Endings.** For a running grant: kill the caller; stop the session; kill the engine; cancel on the page; let it reach a one minute run
   limit. Each time nothing is left in the scope within five seconds and the page says how it ended.
7. **Gateway away.** Stop the gateway, run a grant in a terminal, start the gateway: the grant is in the record.
8. **Command host.** Point the backend at a script that sleeps, prints and exits with a given code. Pass, fail and cancel give the same
   results as step 3. The page says "asked, not enforced".
9. **Off again.** Caps on running sessions are gone within a minute, waiting work runs, the skill is removed.
10. **Containers.** On a disposable machine only: the administrator's step, then the five kinds of start in User Story 6.
