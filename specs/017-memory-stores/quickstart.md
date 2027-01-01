# Quickstart: proving it

An ephemeral instance: own port, own temporary home, sign-in on, and a mem0 server started for the
run with auth on and its own database. Never an existing bank.

1. **Backend check.** Start mem0 with `AUTH_DISABLED=true`: `GET /status` says `open`, and mem0's
   log shows no request beyond the check. Restart it with a key: `ok`.
2. **Routing (SC-001).** Departments *support* and *research*. Dispatch a Todo on each, one on a
   Claude session and one on an opencode session. Each writes a unique fact and recalls both
   facts. Expect its own only. Have one name the other's store: refused, and in Activity.
3. **Later links.** Assign the support session a research Todo. Its next write is still support.
4. **Instructions (SC-002).** Capture each engine's first prompt; its Memory section equals
   `GET /scope`.
5. **Bare token.** `curl` recall with only the bearer: `403 identify_session`. With the session's
   headers from its shell: 200.
6. **Backend down (SC-006).** Stop mem0, write ten facts, recall one (degraded), start mem0, and
   within two minutes recall all ten semantically.
7. **Adoption.** Adopt a 2,000-line export with 100 archived, twice. Counts match; the second run
   adopts none. Do it on an instance that has already written to company, and find both sets.
8. **Page (phase 2).** Search, filter (project included), edit, archive, restore, delete for good (then look
   for the text in every memory table and in the search index's own blocks) at 1440×900 and 390×844 in both themes.
9. **Private (phase 3, SC-003 to SC-005).** Add an employee to a private board, and make a person's own
   agent. From the employee's
   session: recall without naming it, recall naming it, then try every write in SC-005, and see a shared
   note and a message to a non-member still go through. Reply to a
   coordinator and read its next prompt. Deposit a fact the store holds and diff the table.
   Compare a non-member's section, scope and refusals with and without the private store, byte for
   byte. Then the reply case: a session that acts for nobody delegates to the granted employee, who
   reads the store and replies. The parent is marked, recalls nothing from it, is told only "a
   private store", and its write is a deposit.
10. **Connector (phase 3).** With the connector test double: `@<employee> …`, a reply to its
    answer, and an unknown name.
