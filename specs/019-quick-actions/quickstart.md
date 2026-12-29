# Quickstart: checking quick actions

In a sandbox instance (`scripts/hundredfold-sandbox.sh`) with a scripted engine, two departments (`platform`, `support`), one project
(`platform:integrations`), and three agents: `kavya` and `tomas` in Platform, `lena` in Support. `tomas` has `closeTodos: true`.

**The main journey** (US1, US2)

1. Settings, Quick actions, Platform: "Use a draft", Merge PR, send to Tomas. The line under the recipient says Tomas can close Todos. Save.
2. On the board, right-click a Todo in review that Kavya worked and that has a pull request link. Quick actions, Merge PR. That is two clicks.
3. No window opens. The notice says it went to Tomas, and the card says "working".
4. Script Tomas to close the Todo and reply. The notice says who closed it, and "Read reply" shows the reply.
5. Do it again with the action sent to the Todo's agent. The close is refused, the card says "replied", and "Mark done" closes it.

**What must ask** (FR-032, FR-034)

6. Edit the message in `department.yaml`. The next use asks and says it changed. After confirming, it sends at once again.
7. Open the menu, change the Todo's title in another tab, choose the action. It shows what changed.
8. Put a second pull request link in a comment. It asks which.

**What must be refused**

9. `POST …/quick-actions/runs` as Kavya's session, as a scoped session, as a member and through the remote connector.
10. As Tomas's session during a run: `update_work_item { asOperator: true }`.

**Endings** (FR-044): stop the turn; remove the message from the queue; restart the gateway while it waits and while it works; hit a usage limit
and let it lift; make the engine fail. Each ends as the table in data-model.md says, and the action can be used again.

**Phone and keyboard** (US4): the same journey at 390×844, and with Shift+F10, the arrow keys, Enter and Escape alone.
