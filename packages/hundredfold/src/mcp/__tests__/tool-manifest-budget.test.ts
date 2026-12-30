import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { buildTools } from "../server.js";
import { projectPiToolManifest } from "../../engines/pi-mcp.js";
import { EXPECTED_ENUMS, EXPECTED_REQUIRED, EXPECTED_TOOL_NAMES } from "./tool-manifest-expectations.js";

// Fixed provider budget. ~Zero headroom discipline: new tool prose must stay
// concise rather than growing into this ceiling. Rebased down when the
// Experiments and Workflow tools were removed, so the ceiling again sits ON
// the largest wrapper (Pi).
const MAX_MANIFEST_TOKENS = 4960;
// Exact gate: js-tiktoken 1.0.21 with its local o200k_base ranks. The provider
// projection is the OpenAI Responses API function-tool request shape pinned on 2026-07-12.
const ATTESTED = {
  // Rebased for `create_label`, `labels` on create_work_item, and `view` on
  // get_workflow_run (95 tokens, bought back by cutting four dead clauses).
  // Rebased again for `operatorOnly` on request_work_item_approval — the flag
  // that reserves a Todo gate for the human operator. It costs 8 tokens and
  // leaves Pi 9 under the ceiling, down from 17. The next addition to this
  // surface has to buy its own room back; there is no longer slack to spend.
  // Rebased for `assigned` on update_work_item's status enum: the agent lane
  // can now put a Todo back in the queue. It costs 2 tokens and leaves Pi 7
  // under the ceiling, down from 9.
  // Rebased once more for `asOperator` on update_work_item, which costs 24 and
  // broke the ceiling. Three dead clauses bought it back:
  //   - "Match role/persona fit;" on spawn_session — its own `employee` field
  //     already teaches the selection rule, one line below.
  //   - the field list on list_employees ("name, role, rank, department,
  //     engine, reporting") — the rows it describes carry their own keys. The
  //     part worth saying, that they include reporting lines, stays.
  //   - "Include own session." on search_messages — the property name says it,
  //     and the tool description already states the default it flips.
  // Rebased for `title` on edit_work_item, now that a Todo's content is open to
  // every session. It costs 9 tokens; the tool's own description bought 10 back
  // by dropping the field list ("Edit Todo title, body, acceptance, priority, or
  // dueAt.") that its schema properties already enumerate.
  // Rebased for `backlog` on update_work_item's status enum: "not now" is a
  // legitimate agent move. It costs 3 tokens and leaves Pi 3 under the ceiling.
  // Rebased for read_session's full-body and last=0 transcript contract. Its
  // concise field prose keeps Pi one token under the fixed ceiling.
  // Reattested for list_sessions' `pinned` scope. The new enum value spent
  // tokens; shortening its redundant description from an enumeration of the
  // same scopes to "by scope" bought those back plus four,
  // leaving Pi five under the unchanged ceiling.
  // Rebased for the three-tool heartbeats group (arm/list/stop). This is a new public capability rather than prose growth
  // on an existing tool, and unlike the earlier rebases there was no dead prose
  // left to buy it back with: its own descriptions were tightened first (19
  // tokens), and the remaining 175 are the group's honest cost. Pi stays five
  // under the ceiling, so the next addition still has to pay its own way.
  // Rebased for `blockKind` on update_work_item: the four-value enum that says
  // WHY a Todo is blocked, and with it where the block lands. It has to be on
  // the tool rather than inferred, because `dependency` returns the Todo to its
  // queue while the other three park it in front of a human, and a caller that
  // cannot say which gets the human every time. The enum plus its one clause of
  // routing prose cost 39; its own description already paid 3 of that back by
  // dropping "Why blocked.", which the property name says. Nothing dead is left
  // in this group to buy the rest from, so the ceiling moves by exactly the 39.
  // Pi stays five under it.
  // Rebased for `set_work_item_dispatch` and `idempotencyKey` on
  // create_work_item: how a Todo's next attempt runs, and a
  // caller-supplied create key. Like the heartbeats
  // group before it, this is a new public capability rather than prose growth on
  // an existing tool, and there was no dead prose left in this group to buy it
  // back with — its own description was tightened first ("and an engine/model
  // override" to "engine/model override", "while it is executing" to "while
  // executing"), and the remaining 126 are the addition's honest cost. Pi stays
  // five under the ceiling, so the next addition still has to pay its own way.
  // Rebased for `cascade` and `acknowledgeEscalated` on update_work_item:
  // closing a container and its open sub-tasks in one move, and the
  // separate word that lets that run over an escalated sub-task. Both have to be
  // on the tool — the route refuses a cascade it was not asked for, and refuses
  // one over an escalation until the caller says so, and a caller that cannot
  // say either has to close a dozen sub-tasks one at a time. Their prose was cut
  // to one clause each first ("the Todo's" to "its"; the repeated "Operator
  // surface only." dropped from the second, where the first already says it),
  // which paid 8 of the cost back. Nothing dead is left in this group to buy the
  // remaining 49 from, so the ceiling moves by exactly that. Pi stays five under.
  // Rebased for `offset` on read_knowledge and the cap it now names.
  // Both have to be on the tool: an agent that cannot see the boundary reads a
  // truncated file believing it whole, and one that cannot page has no way to
  // reach the rest. Its own description paid 2 back first ("N chars at a time;
  // page the rest with offset" to "N chars per call; offset pages the rest"),
  // and nothing dead is left in this group to buy the remaining 14 from, so the
  // ceiling moves by exactly that. Pi stays five under it.
  // Reattested for `verifyPolicy` on update_work_item: a Todo whose
  // product lands in the operator's workspace rather than in the diff has to be
  // able to say so on the tool that moves it, or the route is one the web
  // surface can declare and an agent cannot. It is a bare `{"type":"object"}`
  // and not one word of prose — the shared validator names every legal shape in
  // its refusal — so its whole cost is 7 tokens on each of the three wrappers.
  // It buys them back rather than moving the ceiling: `cost_report.groupBy`
  // carried the description "employee or day.", which is its own enum
  // `["employee","day"]` written out a second time in English, and dropping it
  // pays exactly 7 on each wrapper. So the ceiling, all three totals, and the
  // tool count are what `main` pinned; only the payload moved, so only the SHAs
  // do.
  // Reattested for `choice` on decide_workflow_approval: without it an
  // approval gate that offers variants is undecidable from MCP at all, because
  // approving one without naming a pick is refused rather than defaulted. The
  // bare `{"type":"string"}` costs 7 and not one word of prose. Two restatements
  // of an enum already in the schema bought 4 of that back, the same trade
  // `cost_report.groupBy` made: "Approve or reject" on this very tool, whose
  // `decision` enum is `["approve","reject"]`, and "with the original or current
  // definition" on rerun_workflow_run, whose `definition` enum is
  // `["original","current"]`. The remaining 3 fit under the unchanged ceiling —
  // Pi sits two below it, so the next addition still has to pay its own way.
  // Rebased for `parkedUntil` and `unblockHint` on update_work_item —
  // the two fields that let a stopped Todo say whether it is waiting on a clock
  // or on a person. They cost 39. Three redundant clauses and two tightenings
  // bought 36 of that back:
  //   - the field list on set_work_item_dispatch ("skills to preload,
  //     engine/model override"), which its schema properties enumerate.
  //   - "supports threaded replies and local attachments" on comment_work_item,
  //     enumerated by its own `parentCommentId` and `attachments`.
  //   - "last=0 returns the whole transcript" on read_session, said again by
  //     `last`'s own "0=all (default 30)" one line below.
  //   - update_work_item's own `cascade` and `acknowledgeEscalated`, said in
  //     fewer words without losing either rule.
  // The two employee-selection clauses look like the same kind of duplication
  // and are NOT: exact-string tests in delegation-tools.test.ts and
  // session-tools.test.ts pin them, so they are contract, not prose.
  // `parkedUntil` carries no description of its own because the refusal names
  // the format at the moment it matters. The remaining 3 are the fields' honest
  // cost.
  // Rebased again for `mode` on label_work_item. Replace was the only
  // mode this tool had, so an agent told to drop one label had to re-send every
  // other label from memory to keep it — and a Todo that lost its arming label
  // that way sits at its arming status forever, because its lane trigger filters
  // on that label. The whole addition is one enum property and six words: `mode`
  // is `{"type":"string","enum":["add","remove"]}` at 14 tokens, and the tool's
  // own description went from "Set existing Todo labels." to "Set Todo labels;
  // mode add/remove keeps the rest." for 6 more. The alternative shape — sibling
  // `add` and `remove` arrays — cost 8 tokens more and let a caller name two
  // modes at once. No enum is restated in prose anywhere on this surface any more
  // and no field list duplicates its own properties, so unlike the earlier
  // rebases there was nothing dead left to buy the 20 back from; the ceiling
  // moves by exactly that. The 3 for the stop-cause fields land in the same release and take the
  // headroom the move would otherwise have left, so Pi sits exactly ON the moved
  // ceiling: the next addition to this surface has to buy its room BEFORE it
  // spends any.
  // Reattested for the assign flow: `assignee` left create_work_item's schema, because
  // creation no longer writes ownership — the assign flow is its only writer. It
  // gives 8 tokens back on each wrapper. The ceiling does not move, so Pi comes off
  // it and sits 8 under: this refactor hands the next addition its room back.
  // Rebased for `dispatch_work_item`: a session that creates a Todo hands it
  // to the Dispatcher. The dispatch route exists, but without this verb it has
  // no MCP hand, so the Todo would wait for nobody to start it. It is the
  // cheapest shape the capability has: a six-word description and one `id`
  // property, no prose the schema already carries. That is 64 tokens. Unlike
  // the earlier rebases there was nothing dead left to buy any of it back with
  // — the `mode` change already retired the last restated enum and the last duplicated
  // field list, and the assign flow's 8 are the headroom this spends first. So the
  // ceiling moves by exactly the remaining 56 and Pi sits ON it again: the next
  // addition to this surface has to buy its room before it spends any.
  // Rebased DOWN for the removal of `land_on_work_item`: the ceiling, all
  // three totals and the tool count moved down with it.
  // Rebased for `intent` on delegate_task. A delegation links
  // the delegate's session to the Todo, and the self-review ban reads that link
  // as "you produced this" — so a reviewer delegated to close a Todo was
  // refused the close. The link now records WHY, and the Todo's own status
  // supplies the answer for the ordinary handoff (an `in_review` Todo is being
  // handed to a reviewer), which is why this property is an override rather
  // than a required field. It is the cheapest shape that still tells an agent
  // when to reach for it: two enum values and one clause naming the default,
  // no prose restating the enum. That is 31 tokens, and — as the paragraphs
  // above record — there is no dead prose left on this surface to buy them back
  // with, so the ceiling moves by exactly that and Pi sits ON it again. The next
  // addition to this surface has to buy its room before it spends any.
  // Rebased for `autoStart` on create_work_item and set_work_item_dispatch
  //. An instance's auto-start Workflow spawns the assignee's session
  // on backlog→assigned, so an employee that created a Todo and claimed it from
  // the session already working it got a second session on the same Todo. The
  // self-assign case is handled without any manifest cost (the assignment event
  // records the actor's employee); this property is the explicit opt-out for a
  // Todo that must wait for a hand-over. It is the cheapest shape that still
  // says what `false` does without overstating it: one boolean on each tool,
  // and a single clause on the create tool only — naming the todo-status
  // trigger filter that honours it, since a Workflow without that filter does
  // not — while the dispatch tool's boolean rides on it. That is 30 tokens,
  // and — as every paragraph above records — there is no dead prose left on
  // this surface to buy them back with, so the ceiling moves by exactly that
  // and Pi sits ON it again. The next addition to this surface has to buy its
  // room before it spends any.
  // Rebased for `compact_session`: a session compacting its own
  // context mid-task and resuming from a handoff, instead of dead-ending until a
  // human starts a new one. Like the heartbeats group this is a new public
  // capability, not prose growth on an existing tool. It is the cheapest shape
  // that still works: a twelve-word description, five bare string properties and
  // no property prose — the field names are the handoff's headings, and the
  // operating manual teaches what goes in each. Two property descriptions were
  // drafted and cut first (22 tokens). The remaining 84 are the tool's honest
  // cost, and there is still no dead prose on this surface to buy them back
  // with, so the ceiling moves by exactly that and Pi sits ON it again. Review
  // added "Main agent only:" (4 more): Claude Code Task sub-agents inherit the
  // hundredfold MCP with the parent's identity, so without it a sub-agent could compact
  // the main thread from a handoff written in its own narrow context. That
  // wording was then made precise (5 more): "main agent only" read as barring
  // Hundredfold child sessions — a Todo-dispatched session among them — which can and
  // should compact themselves. The bar is on a Task sub-agent, so it says that.
  // Rebased DOWN for the removal of the six Experiments tools and the sixteen
  // Workflow tools (and the prose spent on them above): the ceiling, all three
  // totals and the tool count moved down, and nothing moved up.
  // Rebased DOWN for the reduced status set (`assigned`, `escalated` and
  // `acknowledgeEscalated` left, the asOperator description grew: net 38 off
  // every total), then for the three Todo approval tools (net of the `note`
  // description: 199 off Pi). The ceiling follows each time; Pi sits ON it.
  // Up 5 for "@employee wakes them" on comment_work_item; no dead prose was left to buy it back.
  // Rebased DOWN 33 on every total for the removal of `acceptance` (create and
  // edit) and `verifyPolicy` (create and update) from the Todo tools. The
  // ceiling follows; Pi sits ON it.
  // Reattested for create_work_item's `autoStart` prose, which now names the
  // board walk instead of the retired idle-capacity auto-start. One token
  // cheaper on every wrapper; Pi sits one under the unchanged ceiling.
  // Rebased for sprints at rung 1: `sprint` on list_work_items (the filter) and
  // on edit_work_item (the move, null clears), 18 tokens on every wrapper. Two
  // new core tools (list_sprints, set_work_item_sprint) were built first and
  // cost 126 on Pi; they were dropped because rung 1 covers both jobs: list rows
  // and detail already carry the sprint, the move is a new branch in an
  // existing handler, and an unknown sprint is refused with the open sprints
  // named, so a model can recover without a registry read. Planning a sprint
  // stays on the board and the HTTP routes. Pi stays one under the ceiling.
  // Rebased for `sprint` on create_work_item: a bare string property, 7 tokens
  // on every wrapper, so a Todo can be placed in the same call that makes it
  // instead of a create followed by an edit. Its accepted values and refusals
  // are the ones edit_work_item already teaches, so it carries no prose. The
  // ceiling moves by exactly the 7 and Pi stays one under it.
  // Rebased for `includeArchived` on list_departments: a bare boolean, 6 tokens
  // on Pi. Archived departments leave the default listing so a model picking a
  // department to file into is never offered one that refuses new Todos; the
  // flag is how it still finds one to search. Rung 1, no prose, and the
  // tool's one-line description has nothing left to cut. The ceiling moves by
  // exactly the 6 and Pi stays one under it.
  // Rebased for `startAt` on create_work_item and edit_work_item: a Todo's
  // start date, beside `dueAt`, which the Dispatcher and the board walk hold
  // a Todo to. Rung 1 again — two bare properties, `string` on create and
  // `string|null` on edit (null clears), no prose: the format and the refusal
  // for a start after the due date are the route's words, as they are for
  // `dueAt`. 18 tokens on every wrapper, and there is still no dead prose on
  // this surface to buy them back with, so the ceiling moves by exactly that
  // and Pi stays one under it.
  // Rebased for `fallbackMode` on delegate_task and spawn_session: what a new
  // session does at a usage limit (fallback, fallback-children, auto-resume),
  // with one sentence of description naming the three values and the default a
  // child gets. The default is not obvious (it depends on the caller's own mode),
  // so the sentence cannot be dropped without a model guessing, and the enum is
  // what lets the gateway's refusal be the only validation. 133 tokens on every
  // wrapper, two properties of about 66 each; the description is the same text
  // on both tools because a model reads one and expects the other to match. The
  // ceiling moves by exactly the 133 and Pi stays one under it.
  // Rebased for the rename to Hundredfold: Pi labels every tool with the product name, and "Hundredfold" is a
  // longer word than the one it replaced, so the label costs more on each of the Pi manifest's tools. Pi only: the
  // JSON-RPC wrapper carries no label and the descriptions name no product, so its total did not move. Nothing on
  // this surface is dead prose to buy the 51 back from, and a label without the name would make the tool list harder
  // to read in Pi, so the ceiling moves by exactly the 51 and Pi sits ON it again.
  // Rebased for who may close on update_work_item: `done` is no longer the
  // operator's and the coordinator's alone, a `closeTodos` employee reaches it
  // too, and a caller that is not told cannot know to ask. One clause on the
  // tool ("done: operator or closeTodos employee, reason in note"); the gateway's
  // refusal stays the only check. The ceiling moves by exactly the 12 and Pi
  // stays one under it.
  // Rebased for a child's parent owner accepting it: the same clause names the
  // third closer ("done: operator, closeTodos employee or parent owner; reason
  // in note"), and `asOperator` drops its own "; reason in note", which the
  // tool line above already says. Net one token under the old text, so the
  // ceiling does not move and Pi stays two under it.
  // Rebased for `parentId` on edit_work_item: a Todo's parent can be changed
  // after creation (a Todo id makes it a sub-task, null detaches it to a root,
  // and its own sub-tasks move with it). Rung 1: no tool of its own, one bare
  // `string|null` property beside `sprint` and a clause on the tool line, since
  // null meaning "detach" is not guessable. 21 tokens on every wrapper, and
  // there is no dead prose left on this surface to buy them back with, so the
  // ceiling moves by exactly that and Pi sits ON it again.
  // Rebased for who may use `asOperator` on update_work_item: not the coordinator
  // alone but a session in a chat the operator opened ("In a chat the operator
  // opened: done."); which sessions qualify is the refusal's to say, and the
  // parameter's name already says it is for the operator. One token under the
  // old text, so the ceiling does not move and Pi sits one under it.
  // Rebased for `freshSession` on delegate_task: the next phase of a Todo can
  // run in a new linked session instead of the delegate's live one. The flag
  // ends that session, which no model would guess from the name alone, so it
  // keeps a one-line description. 27 tokens on every wrapper with nothing dead
  // left to cut, so the ceiling moves by exactly that and Pi stays one under it.
  // Reattested for `supersedes` on send_to_session: a sender takes back its own
  // parked message when a correction replaces it. The bare string costs 9 on
  // Pi; the tool's description bought it back by dropping "a follow-up" and
  // "gateway guards apply" (the refusals say which guard fired). The field's
  // own meaning is taught by the result's hint, which is not in the manifest.
  // Token counts are unchanged, so only the SHAs move.
  // Reattested for update_work_item's `done` clause: "parent owner" became
  // "ancestor owner", since an owner of any executing or blocked Todo above the
  // one in review may close it. Token counts are unchanged, so only the SHAs move.
  // Rebased for clearing an assignee: assign_work_item says "@unassigned clears"
  // (the value is not guessable), paid for by dropping "; retain its audit" from
  // archive_work_item, which the name already says. One token over the old text,
  // so the ceiling does not move and Pi sits ON it again.
  // Rebased for `engine`, `profile` and `model` on compact_session (a session moves itself
  // through its compaction) and the description clause ", optionally on another
  // engine/profile/model". Measured with this tokenizer: +28 on every wrapper (Pi 4371 ->
  // 4399). Buying 16 of it back by cutting "Omit for a plain session or if no employee fits."
  // from spawn_session's `employee` and "without deleting its record" from stop_session
  // proved wrong: neither was dead (the first says when to leave the field out, the second
  // that a stop keeps the session's record). Both are restored, +16 on every wrapper (rpc
  // 4048 -> 4064, Pi 4383 -> 4399, OpenAI 4187 -> 4203), so the ceiling moves by the whole
  // 28, to 4399, and Pi sits ON it again. The tool count is unchanged. The list of valid
  // targets rides on the gateway's refusal and costs nothing here; two new tools for the
  // same job measured +168.
  // Reattested for `interrupt` on send_to_session: a bare `{"type":"boolean"}`
  // that cuts the target's running turn between two tool calls, 7 tokens and not
  // one word of prose (the gateway's reply teaches the rest). It buys them back
  // rather than moving the ceiling: `list_sessions.scope` said "Which sessions
  // (default children)." where the enum already says which, and spawn_session's
  // `fallbackMode` said "for the new session" about a field of spawn_session.
  // One token under the old totals; the ceiling and the tool count are unchanged.
  // Rebased for `end_voice_call`, the tool that lets the assistant hang up the voice call it is in. A new public
  // capability with no prose to buy it back from, and it cannot be offered only during a call: an engine's manifest
  // is fixed when its server starts, before any call exists. It takes no arguments and its description is one
  // line ("Hang up your voice call; the chat stays. Only on a clear request."), the least that says what it ends and
  // when to use it. +36 on the JSON-RPC wrapper, +45 on Pi, +40 on OpenAI, so the ceiling moves by 44 (4450 -> 4494)
  // and Pi, 45 over its old total, sits ON it again (4449 -> 4494).
  // Rebased for session detach: `notifyParent` on spawn_session and delegate_task (a bare boolean each, the result hint
  // teaches the rest), `detach` on stop_session, and the clause that says what it does (it stops nothing; true stops a child's
  // reports waking you, your own id means all children; false re-attaches). The operator chose the creation flag at the
  // design gate, and no tool is added, so the count stays 52. "for the new session" came off delegate_task's `fallbackMode`
  // (the tool only ever starts one) and bought 4 back. Measured with this tokenizer: +44 on every wrapper (rpc 4099 -> 4143,
  // Pi 4494 -> 4538, OpenAI 4242 -> 4286), so the ceiling moves by exactly the Pi 44, and Pi sits ON it again.
  // Rebased for `idempotencyKey` on send_to_session (a bare string, the error text and result hint teach the rest). It cost
  // 11 tokens and was bought back by cutting three dead clauses: "without deleting its record" on stop_session, "in full" on
  // read_session, and "or if no employee fits" on spawn_session's `employee`. Net -1 on every wrapper (rpc 4143 -> 4142,
  // Pi 4538 -> 4537, OpenAI 4286 -> 4285); the ceiling stays, and Pi sits 1 under it.
  // Rebased for `move_work_item_department`, the operator's department move: a new public capability, not prose growth,
  // and the web pen's edit had no tool at all (edit_work_item cannot carry it, since the operator's chat alone may make
  // it). One description line (what it moves, that `includeSubtasks` takes the tree, who may ask) and three bare properties;
  // the gateway's refusal and the result's own fields teach the rest. Measured: +89 rpc, +98 Pi, +92 OpenAI (rpc 4142 -> 4231,
  // Pi 4537 -> 4635, OpenAI 4285 -> 4377), so the ceiling moves by the Pi 97 and Pi sits 0 under it. The tool count is now 53.
  // Rebased for `sprint` on create_work_item: a new top-level Todo now joins the active sprint unless told otherwise, so the
  // property takes null (the opt-out, a type array like edit_work_item's) and a one-line description, the only place an agent
  // learns the default. Measured: +23 on every wrapper (rpc 4231 -> 4254, Pi 4635 -> 4658, OpenAI 4377 -> 4400); the ceiling
  // moves by exactly the Pi 23 and Pi sits 0 under it.
  // Reattested for blocking by comment: update_work_item no longer takes a note for `blocked`, and its description says
  // to post the blocker with comment_work_item first. The note's description lost "Required for ... and blocked" and the
  // tool's lost "reason in note" (said again by the note's own description); the note's own text is cut to
  // "in_review summary (posted as comment); done/send-back reason." to pay for the rest. Net 0 on every wrapper on top of
  // the sprint rebase above (rpc 4254, Pi 4658, OpenAI 4400); the ceiling stays and Pi sits ON it.
  // Reattested for `blockKind`'s new wording: `dependency` now waits in blocked and is released when its blockers are done,
  // which takes 5 more tokens than "re-queues it". Bought back by cutting "only" from the search description, "derived"
  // from the tree's, "storage" from the attachment list's, "local" from attach_to_work_item's (restored below) and "its" from the move's. Net 0 on every wrapper
  // (rpc 4254, Pi 4658, OpenAI 4400); the ceiling stays and Pi sits ON it.
  // Reattested to put "local" back on attach_to_work_item (the path it takes is on the session's own machine), paid for by
  // "the rest" -> "others" in `blockKind`'s description. Net 0 on every wrapper (rpc 4254, Pi 4658, OpenAI 4400).
  // Rebased for the sprint scope of agent Todo reads: list_work_items takes `sprint` as a name, a list or "all" (it took one
  // bare string before) and search_work_items gains it, one shared one-line description, plus a clause on each tool saying
  // that a sprint is the default and where the scope is reported. A new public capability, not prose growth: an agent that
  // does not know the default reads a scoped page as the whole board. Measured: +102 on every wrapper (rpc 4254 -> 4356,
  // Pi 4658 -> 4760, OpenAI 4400 -> 4502), so the ceiling moves by exactly the Pi 102 and Pi sits 0 under it.
  // Rebased for send-later messages on send_to_session (rung 1: fields on the existing tool, no new tool). `at` (a string,
  // or null to cancel) and `scheduledId` (edit or cancel that send), and the clause that says so: "at (ISO) sends later;
  // scheduledId edits that send, at:null cancels." `message` leaves `required`, since cancelling a send names no text; the
  // handler asks for it whenever there is no scheduledId. Measured +33 on every wrapper; "Reuse employees for parallel
  // sessions." came off spawn_session (the operating prompt says it, and the `employee` property already teaches
  // selection) and bought 7 back. Net +26 (rpc 4254 -> 4280, Pi 4658 -> 4684, OpenAI 4400 -> 4426), so the ceiling moves by
  // exactly the Pi 26 and Pi sits ON it again. Nothing else on this surface is dead prose.
  // Rebased for `at` on dispatch_work_item: starting a Todo's Dispatcher at a later time, which has to be on the tool, since
  // the route reads it from the body and a caller that cannot say it can only start now. The property and the description's
  // "now or at `at` (ISO)" cost 17 on each wrapper (rpc 4271, Pi 4675, OpenAI 4417), and the ceiling moves by exactly that;
  // Pi sits ON it again. No dead prose was found to buy it back with: the one clause that repeats its own schema field,
  // "Choose employee by role/persona fit." on delegate_task, is pinned by that tool's own test.
  // The three rebases above landed together, so the attested values carry all three: +102, +26 and +17 (rpc 4399,
  // Pi 4803, OpenAI 4545).
  // Rebased for `ask_decision`, the one tool that lets any session put a choice to the operator in its own chat or on a Todo
  // and withdraw it (rung 5 of the footprint ladder, justified in specs/012-decision-prompts/plan.md). Measured: rpc +135,
  // Pi +142, OpenAI +137 (rpc 4356 -> 4491, Pi 4760 -> 4902, OpenAI 4502 -> 4639), under the 180-token cap the spec sets.
  // The ceiling moves by exactly Pi's 142 and Pi sits 0 under it.
  // Re-measured after merging main (it brought the three rebases above; this branch brought `ask_decision`): the combined
  // manifest is rpc 4534, Pi 4945, OpenAI 4682. That is main's rpc 4399, Pi 4803, OpenAI 4545 plus `ask_decision`'s own
  // +135, +142 and +137, so the ceiling is Pi's measured 4945 and Pi sits 0 under it.
  // Re-pinned for the "employee" to "agent" rename of the tools' descriptions: the words are one token each, so no count moves (rpc 4475,
  // Pi 4877, OpenAI 4620) and only the hashes change.
  // Rebased for Todo attachment removal and replacement. `remove_work_item_attachment` is rung 5 and the one new tool:
  // the DELETE route existed, but no MCP tool or other tool had a hand for it, and a bare `id` + `attachmentId` is the
  // least it can take (no id patterns in the schema, no permission prose: the handler and the gateway's 403 say both).
  // Replace is rung 1 instead of a second tool: `replaces` on attach_to_work_item, one bare string, since a replace is an
  // upload that names its target and every other rule (local read, vetting, department scope, 25 MB) is the upload's.
  // Measured: +74 rpc, +83 Pi, +77 OpenAI (rpc 4475 -> 4549, Pi 4877 -> 4960, OpenAI 4620 -> 4697), so the ceiling moves by
  // exactly Pi's 83 and Pi sits ON it again. The tool count is 54. Nothing on this surface is dead prose to buy it back with.
  // Reattested for "sub-task" reading "sub-Todo" in the tools' descriptions, which costs 2 more on each wrapper. Bought back by
  // cutting "sub-task " from get_work_item_tree's ("a Todo's tree"), which saves 3, so every total is 1 lower and Pi sits 1 under.
  // Re-pinned for projects (specs/018-todo-projects): move_work_item_department says it takes department:project, and
  // drops the clause the `includeSubtasks` name already says. No count moves, only the hashes.
  rpc: { tokens: 4548, sha256: "453366386022af0a26e7f39ca179826bd6153413bb0bdf073325790474176b91" },
  pi: { tokens: 4959, sha256: "b7c8d93497f7d2a00c8f7bda1ae34f88fd721dfdc7007ee274d1a2f45c5aa596" },
  openai: { tokens: 4696, sha256: "9ebbd3345096fd5a23769f96d99f94ebf5fc742b43426bb382c58bd4bd652a2a" },
} as const;

// The belt an instance serves unless `calendar.enabled` is false: one tool more (specs/013-todo-calendar, research R4). Its ceiling is the
// measured total and nothing over it: whatever grows `calendar` is measured here first, and the belt without it is the
// one above, unchanged. `args` shapes live in the shipped `calendar` skill, so the schema names only what every op
// shares, and `ranges`, which reads as easily as the hours kept as the hours taken out.
// Up 4 on every wrapper for `kind` and `note` on blocked time, the words "unless kind is event" in the description. Up 2 on every wrapper for `settings`, the op that reads and changes a calendar's settings and the operator's limits: one
// enum value and nothing else. It is an op and not `args` on `run` or `read` because those two mean "start a run" and "show the
// calendar", and an agent told to turn runs off should not have to find that under either. The reply's words (what each setting is,
// where its file is) come from the gateway and the shipped skill, so none of them is in the schema.
// Up 2 on every wrapper for `repeat`, the op that lists, makes, changes, pauses and ends a user's repeating Todos: one enum value. The time zone,
// the default schedule and the work-hour schedules are `args` of `settings`, which the schema does not list, so they cost nothing.
// Up 2 on every wrapper for `changes`, the op that reads what changed on a calendar lately and one run's record (why a block moved):
// one enum value. Which run is `args.runId`, which the schema does not list, so it costs nothing.
const WITH_CALENDAR = { rpc: 4730, pi: 5147, openai: 4881 } as const;

// `memory` costs 149 on Pi, 143 on JSON-RPC and 146 on OpenAI, alone or beside the calendar (specs/017-memory-stores).
// 14 of each are `pin` and `unpin`, and the sentence that says what a pin does.
const WITH_MEMORY = { rpc: 4691, pi: 5108, openai: 4842 } as const;
const WITH_BOTH = { rpc: 4873, pi: 5296, openai: 5027 } as const;

async function measured(tools: ManifestTools): Promise<Record<string, number>> {
  const [{ Tiktoken }, ranks] = await loadPinnedTokenizer();
  const encoder = new Tiktoken(ranks.default);
  return Object.fromEntries(Object.entries(wrappersOf(tools)).map(([name, wrapper]) => [name, encoder.encode(JSON.stringify(wrapper)).length]));
}

const manifestOf = (opts?: Parameters<typeof buildTools>[0]): ManifestTools =>
  buildTools(opts).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

type TokenizerLoader = () => Promise<[{ Tiktoken: typeof import("js-tiktoken/lite").Tiktoken }, { default: typeof import("js-tiktoken/ranks/o200k_base").default }]>;
const loadPinnedTokenizer: TokenizerLoader = () => Promise.all([
  import("js-tiktoken/lite"),
  import("js-tiktoken/ranks/o200k_base"),
]);

async function exactOrAttested(name: keyof typeof ATTESTED, payload: string, loadTokenizer: TokenizerLoader = loadPinnedTokenizer): Promise<number> {
  try {
    const [{ Tiktoken }, ranks] = await loadTokenizer();
    return new Tiktoken(ranks.default).encode(payload).length;
  } catch {
    const hash = crypto.createHash("sha256").update(payload).digest("hex");
    if (hash !== ATTESTED[name].sha256) throw new Error(`tokenizer unavailable and ${name} manifest is not the attested golden payload (${hash})`);
    return ATTESTED[name].tokens;
  }
}

function collectEnums(value: unknown, path: string[] = []): Array<[string, string[]]> {
  if (!value || typeof value !== "object") return [];
  const schema = value as Record<string, unknown>;
  const own = Array.isArray(schema.enum) ? ([[path.join("."), schema.enum as string[]]] as Array<[string, string[]]>) : [];
  return [
    ...own,
    ...Object.entries(schema).flatMap(([key, child]) => collectEnums(child, [...path, key])),
  ];
}

type ManifestTools = Array<Pick<ReturnType<typeof buildTools>[number], "name" | "description" | "inputSchema">>;

const wrappersOf = (tools: ManifestTools) => ({
  rpc: { jsonrpc: "2.0", id: 1, result: { tools } },
  pi: { tools: projectPiToolManifest(tools) },
  // Pinned provider fixture: OpenAI Responses API function tool shape (2026-07-12).
  openai: { tools: tools.map(({ name, description, inputSchema }) => ({ type: "function", name, description, parameters: inputSchema })) },
} as const);

describe("tool manifest budget", () => {
  it(`keeps exact JSON-RPC, owned Pi, and pinned OpenAI wrapper manifests under ${MAX_MANIFEST_TOKENS} o200k_base tokens`, async () => {
    const tools = buildTools().map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    const wrappers = wrappersOf(tools);
    for (const [name, wrapper] of Object.entries(wrappers) as Array<[keyof typeof wrappers, unknown]>) {
      expect(await exactOrAttested(name, JSON.stringify(wrapper))).toBeLessThanOrEqual(MAX_MANIFEST_TOKENS);
    }
  }, 15_000);

  it("is the attested belt, byte for byte, with the calendar and memory off", () => {
    for (const opts of [undefined, {}, { calendarEnabled: false }, { memoryEnabled: false }]) {
      const tools = buildTools(opts).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
      for (const [name, wrapper] of Object.entries(wrappersOf(tools)) as Array<[keyof typeof ATTESTED, unknown]>) {
        expect([name, crypto.createHash("sha256").update(JSON.stringify(wrapper)).digest("hex")]).toEqual([name, ATTESTED[name].sha256]);
      }
    }
  });

  it("adds exactly the calendar tool with the calendar on, at its measured total", async () => {
    const off = buildTools();
    const tools = buildTools({ calendarEnabled: true }).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    expect(tools.map((tool) => tool.name)).toEqual([...off.map((tool) => tool.name), "calendar"]);
    const [{ Tiktoken }, ranks] = await loadPinnedTokenizer();
    const encoder = new Tiktoken(ranks.default);
    const measured = Object.fromEntries(Object.entries(wrappersOf(tools)).map(([name, wrapper]) => [name, encoder.encode(JSON.stringify(wrapper)).length]));
    expect(measured).toEqual(WITH_CALENDAR);
  }, 15_000);

  it("adds exactly the memory tool with memory on, at its measured total, alone and with the calendar", async () => {
    const off = manifestOf();
    expect(manifestOf({ memoryEnabled: true }).map((tool) => tool.name)).toEqual([...off.map((tool) => tool.name), "memory"]);
    expect(await measured(manifestOf({ memoryEnabled: true }))).toEqual(WITH_MEMORY);
    expect(await measured(manifestOf({ calendarEnabled: true, memoryEnabled: true }))).toEqual(WITH_BOTH);
  }, 15_000);

  it("fails closed when a 350-character manifest mutation exceeds the cap", async () => {
    const tools = buildTools().map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    const sentence = " This ordinary manifest mutation adds realistic English guidance for a workflow tool without changing its schema contract.";
    const prose = sentence.repeat(4).slice(0, 350);
    expect(prose).toHaveLength(350);
    const mutated = { tools: projectPiToolManifest(tools), mutation: prose };
    expect(await exactOrAttested("pi", JSON.stringify(mutated))).toBeGreaterThan(MAX_MANIFEST_TOKENS);
  });

  it("uses attestation only for the unchanged golden when the pinned tokenizer is unavailable", async () => {
    const unavailable: TokenizerLoader = async () => { throw new Error("simulated unavailable tokenizer"); };
    const tools = buildTools().map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    const golden = JSON.stringify({ tools: projectPiToolManifest(tools) });
    expect(await exactOrAttested("pi", golden, unavailable)).toBe(ATTESTED.pi.tokens);

    const sentence = " This ordinary manifest mutation adds realistic English guidance for a workflow tool without changing its schema contract.";
    const changed = JSON.stringify({ tools: projectPiToolManifest(tools), mutation: sentence.repeat(4).slice(0, 350) });
    await expect(exactOrAttested("pi", changed, unavailable)).rejects.toThrow(/not the attested golden payload/);
  });

  it("keeps tool names, required arrays, and enum arrays stable", () => {
    const tools = buildTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOL_NAMES].sort());
    expect(tools).toHaveLength(54);

    const required = Object.fromEntries(tools.map((t) => [t.name, t.inputSchema.required ?? []]));
    expect(required).toEqual(EXPECTED_REQUIRED);

    const enums = Object.fromEntries(
      tools
        .map((t) => [t.name, collectEnums(t.inputSchema)] as const)
        .filter(([, entries]) => entries.length > 0),
    );
    expect(enums).toEqual(EXPECTED_ENUMS);
  });
});
