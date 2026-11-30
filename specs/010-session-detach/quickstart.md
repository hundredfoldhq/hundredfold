# Quickstart: verify session detach live

Run it on an isolated sandbox gateway (`scripts/hundredfold-sandbox.sh`), with the fake Claude
provider (`scripts/fake-providers/fake-claude.mjs`) on `PATH` and a throwaway home. Never run it
against a live gateway.

1. Create and start a sandbox from this branch's build. Read the bearer token from the sandbox's
   `gateway.json`.
2. Create the parent `P` (`POST /api/sessions`). Spawn `C1` and `C2` as `P`'s children, with `P`'s
   session capability headers.
3. Record `P`'s queue length and turn count.
4. **User Story 1**:
   1. Detach `P` from `C1` (`POST /api/sessions/P/detach { childSessionId: C1 }`).
   2. Drive `C1` through several turns, a grandchild spawn, a Todo settle and completion.
   3. Assert `P`'s queue and turn count are unchanged, and that `C1`'s deliveries are
      dead-lettered `detached`.
   4. Finish `C2` and assert `P` woke once.
   5. Send `send_to_session` from `C1` to `P` and assert it is queued (FR-015).
5. **User Story 6**:
   1. Spawn `C3` and delegate `C4` with `notifyParent: false`.
   2. Run both to completion and assert zero wakes on `P`.
   3. Assert no child-watch heartbeat was armed for them.
6. **User Story 2**:
   1. Detach-all on a parent with three children and an armed heartbeat.
   2. Assert the heartbeat is disarmed with reason `children-detached`.
7. **User Story 4**:
   1. Re-attach `C1`. Assert nothing is queued and the result carries `C1`'s state.
   2. Assert `C1`'s next turn wakes `P`.
8. Stop the sandbox, check the port is free, and destroy it.

Record each assertion's command and output for the PR.
