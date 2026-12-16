# Quickstart: the live sandbox run

This is the acceptance run. Every child repeats the part that covers its own work, and principal
QA runs all of it on the integrated branch. Use an isolated gateway with its own port, temporary
home, test credentials and auth on, the repository's fake engine, and the fake speech providers
for voice. Never point it at a live gateway.

## Setup

1. Build `gateway-events`, `hundredfold` and `web`, then sync the web build into the gateway dist.
2. Start a sandbox gateway with auth on, an operator account, and two members:
   - member A: `owner` on department D's board;
   - member B: `collaborator` on D's board.
3. Create Todo T in D, assigned to an employee. Dispatch it so a fake-engine session S executes it.
   The fake scenario makes S call `ask_decision`.

## Runs

| # | Do | Expect |
| --- | --- | --- |
| 1 | S asks in its own chat (3 options, recommended 2, Other on); then the operator clicks option 2 in the chat | The card renders (concept A) and is resolved after a click. S's next turn input names `dec_…`, `2 · <label>` and surface `chat`, within 5 s |
| 2 | S asks again, and the operator submits free text | The answer carries the text and no option |
| 3 | S asks on T | T is `blocked`, `needs_input`, `@operator`. T's block reason is the question. The card shows in T's Comments, on Needs-you (Blocked group, no new tab) and in S's chat. The board card shows the question with "Waiting for you" |
| 4 | Answer T's decision from Needs-you | T is `executing`, S wakes, and all three surfaces show it resolved within 2 s without reload |
| 5 | Fire 50 concurrent answers at one open decision | Exactly one 200 and 49 `409 decision_resolved`. One outbox row, one wake |
| 6 | Answer from a stale tab after another answer | The card refreshes and shows "Your choice … was not sent" |
| 7 | S withdraws; then answer | 409 "withdrawn by the agent". T is `executing` |
| 8 | Ask on T, then the operator moves T out of `blocked` by hand | The decision is withdrawn (`todo-moved`) |
| 9 | Member B answers T's decision | 403. The card is read-only with the reason in text |
| 10 | Member A answers T's decision | 200. The answer is "by <name>" |
| 11 | A member answers a chat decision | 403 `decision_operator_only` |
| 12 | Answer a decision with S's own session credentials | 403 `decision_agents_cannot_answer` |
| 13 | A department-scoped session asks on a Todo outside its scope | Refused |
| 14 | Delete S; then answer a chat decision, and a Todo decision | Chat: 410, still open. Todo: 200, delivered to T's owner (D2) |
| 15 | Voice call on S; S asks | The read-out is spoken; say "the second one" → "Send: option 2, …?" with Yes/No buttons; say "yes" → answered `voice`, card resolved |
| 16 | Voice: "no", then "cancel"; tap Yes on a fresh ask; answer elsewhere during confirm | "no" re-reads; "cancel" leaves it open; a tap equals spoken yes; answered elsewhere is announced and the choice dropped |
| 17 | Phone 390x844 for runs 1, 3 and 15, light and dark; desktop 1440x900 for every card state | Zero AA contrast failures, no clipping, targets 44 px or more |
| 18 | Restart the gateway between recording an answer and delivering it (hold the delivery) | Delivered once after boot |

**Evidence**: screenshots or a short video of chat, the Todo comment, Needs-you, phone and voice,
attached to the pull request.

**Spec conformance**: diff every route in `contracts/http-api.md`, and the tool in
`contracts/mcp-tool.md`, live.
