# Work grants: research brief

Four notes feed `../research.md`. Each is one file in this directory, written by one researcher.

## The idea being researched

Many agent sessions share a host. Running them all at once is fine: most of a session is waiting on a model.
What hurts is many of them starting a test suite, a build or a typecheck at the same moment. So:

- **Sessions are never held back. Heavy work is.** An agent that wants to run something heavy asks for a
  **work grant**, waits in a queue if the host is busy, runs the work under the grant, and the grant ends with it.
- **Hundredfold owns the layer, a backend owns the mechanism.** The layer is the request, the queue, the record,
  the instructions to agents and the page that shows it. A backend decides where and how the work runs.
- **Two environments must both work:**
  1. *Enforced.* A Linux build host with systemd and cgroup v2, where limits are kernel-enforced, including for
     work that runs in Docker containers. Root may be available once, at setup.
  2. *Cooperative.* A machine with no root at all, where an existing external command already sends heavy work to
     a remote machine. Hundredfold does not build that command; it tells agents to use it and records what they did.
- **Off by default.** Turned on in Settings or `config.yaml`. Only then do agents see an instruction line and a skill.
- **A Work page** shows CPU load for every host over time, and the grants: running, queued, finished.

These are working assumptions. Evidence that one is wrong is the most valuable thing a note can contain.

## Rules for every note

- Answer the questions in your brief, in order, under those headings. Lead each with the answer.
- Every claim about outside software carries a link to a primary source (official docs, source code, a man page).
  Mark anything you could not confirm **unverified**. Never fill a gap from memory.
- Every claim about this repository carries `path:line` on the branch's base commit.
- For a probe you ran: the exact command and its real output, trimmed.
- End with "What this means for the design": at most ten bullets, each a recommendation with its reason.
- Aim for 150 to 300 lines. This repository is public: no hostnames, IPs, usernames, internal ids or client names.
