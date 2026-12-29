# Feature Specification: Quick actions on a Todo

**Feature Branch**: `spec/quick-actions`

**Created**: 2026-12-16 | **Revised**: 2026-12-29, with the operator's answers

**Status**: The operator has answered every question. [plan.md](plan.md) and [tasks.md](tasks.md) wait for their
approval. No product code is written until then.

**Input**: Let the operator set up quick actions per department, per project and per agent, and offer them when they
right-click a Todo. "Quick actions" opens a list to the side, such as "Merge PR" and "Deploy".
Choosing one sends a message written in advance to the agent in charge of that Todo, as if the
operator had typed it into that chat. The agent does the work.

## Problem

Checked on `main` at 9de1dc160:

- The last steps of most Todos are the same few messages: "merge it", "deploy it to staging",
  "where does this stand?". Today the operator opens the Todo, finds the right chat, and types one.
- The right-click menu can open, dispatch, assign and move a Todo
  (`packages/web/src/routes/todos/board/card-menu.tsx:343`). Nothing in it talks to the agent.
- The nearest thing is a comment that mentions the agent. It reaches the right chat
  (`packages/hundredfold/src/gateway/todo-comment-routing.ts:171`), but it has to be typed each time,
  and an agent that is not already working the Todo is told it is being consulted, not asked to act
  (same file, line 88).
- What the last steps are depends on where the Todo is and on who does it. One project deploys and
  another does not. One agent has a skill the others lack.
- Projects (spec 018) are on `main` since 28 December, so all three places can have actions from the start.

**Direction** (constitution, Principle II): this is rung 4. The operator still makes the decision.
It stops there on purpose, because the first uses are merging and deploying, which the operator
keeps. An agent they already trust to close Todos may close the one it was sent (rung 3). An action that proves safe can later be started by a board hook, with no new idea needed.

## Terms

- **Quick action** (or action): a name, an icon and a message, with rules for when it shows.
- **Place**: where an action is kept. A department, a project in it, or an agent.
- **Run**: one use of an action on one Todo.
- **The Todo's agent**: the employee the Todo is assigned to.
- **The Todo's department and project**: those of the board it is on, which are its top-level Todo's
  (spec 018, FR-021). A sub-Todo's own department can differ, and is called its own department here.
- **Recipient**: who a run goes to. The Todo's agent, or an employee the action names.
- **The operator**: the person who runs the instance, or another account with the owner role.

## Which actions a Todo offers

A Todo offers the actions of three places, in this order:

| Place | Shows on | Example |
|---|---|---|
| **Its project** | every Todo in the project | Integrations: "Re-run the carrier sync" |
| **Its department** | every Todo in the department, unless its project turned the action off | Platform: "Merge PR", "Deploy to staging", "Write a plan first" |
| **Its agent** | every Todo assigned to that agent, in any department | Kavya: "Explain the change" |

- **They add up.** With actions from more than one place, the list has a heading for each. With one, it
  has none.
- **A project adjusts its department.** It can turn a department's action off, or replace it by having one
  of the same name. The replacement counts in every status, and even when the gateway cannot use it, as long
  as its name can be read. Switched off, it replaces nothing. When a mistake in the file brings the
  department's version back, that version asks before it sends (FR-034).
- **An agent only adds.** Its actions neither hide the others nor are hidden by them. If Platform and Kavya
  both have a "Merge PR", both show under their headings, because neither is a special case of the other.
- **When a sub-Todo's own department differs from its board's, the board's applies.** The project belongs to
  that department, and the rules on who may hold the Todo already go by it (spec 005, FR-015). What is
  particular to whoever does the work comes with the agent.

Who *receives* the message is a separate setting on each action, wherever it is kept.

## The menu

The operator chose A on 29 December. The mock-ups are in `docs/design/hero-theme/mockups/site/hero-plus/`, as
`qa-*` and `m-qa-*`.

| | How it works | For | Against |
|---|---|---|---|
| **A. Flyout** (`qa-menu`), chosen | "Quick actions" is one row. Its list opens to the side | What was asked for. The menu stays short however many actions there are. Same as "Assign to" | One more movement than B |
| **B. In the menu** | The first two actions are at the top of the menu, the rest under "More" | Fastest | "Merge PR" sits where "Open" was. The menu grows by three rows and differs from Todo to Todo |
| **C. Runner** | "Quick actions" opens a window with search, and the message in view | Best for long lists. Nothing is hidden | A window for every action, even a harmless one |

With more than eight actions, the flyout gets the search box "Assign to"
already has, which covers most of what C offers.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send a prepared message from the menu (Priority: P1)

The operator right-clicks a Todo in review, opens Quick actions and chooses "Merge PR". The row says who
it goes to and which pull request it is about. It is sent at once, and the agent starts.

**Why this priority**: it is the feature. The rest supports it.

**Independent Test**: with one action in the department's file, use it on a Todo whose agent
is idle, on one whose agent is working, and on one whose agent has no chat. Read the three chats.

**Acceptance Scenarios**:

1. **Given** a Todo in review with an agent and a pull request, **When** the operator hovers "Quick
   actions", **Then** the actions that apply are listed in their set order, each with who it goes to.
2. **Given** an action as it comes, **When** it is chosen, **Then** it is sent with no window, and a notice says
   who it went to.
3. **Given** "Deploy to staging" is set to ask first, **When** it is chosen, **Then** nothing is sent until the
   operator confirms. Cancel and Escape send nothing.
4. **Given** the recipient is idle, **When** the action is sent, **Then** their chat on that Todo gets
   the message as the operator's, marked with the action's name, and they start.
5. **Given** the recipient is working, **When** it is sent, **Then** they get it at their next
   step or straight after the current turn. The work under way is not cut off.
6. **Given** the recipient has no chat on the Todo that can take a message, **When** it is sent,
   **Then** one is started with that message.

---

### User Story 2 - See what came of it (Priority: P1)

The card says "Merge PR · working". The deployment engineer may close Todos, so they merge, close it and say so, and
a notice brings the operator the reply. When the recipient may not, the card says "replied" and the operator marks the Todo done
from there.

**Why this priority**: without it the operator has to open the chat to find out, which is the work the
feature removes.

**Independent Test**: use an action, let the agent finish, and use it again with an agent that fails.
Watch the card, the Todo's activity and the chat in both.

**Acceptance Scenarios**:

1. **Given** a run was just sent, **When** the board is open, **Then** the card shows the action's name
   and "waiting" or "working", and a notice offers "Open chat".
2. **Given** the agent's turn ends, **When** the operator looks at the card, **Then** it says
   "replied", and opening it shows the start of the reply, "Open chat" and, for a Todo in review,
   "Mark done".
3. **Given** the agent's turn fails or is stopped, **When** the operator looks, **Then** the card says
   "not finished", and opening it gives the reason and offers to try again.
4. **Given** any run, **When** the Todo's activity is opened, **Then** it shows who used which action,
   when, who it went to, and links to the chat.
5. **Given** the recipient may close Todos and did not work on this one, **When** the message asks them to close it
   and the merge went through, **Then** they close it as they can today, and a notice says who closed it and opens the reply.
6. **Given** the recipient may not close it, **When** they reply, **Then** the Todo is still in review, whatever
   the message asked.

---

### User Story 3 - Set up a department's actions (Priority: P1)

In Settings the operator picks Platform, adds "Deploy to staging", writes the message, says it shows
in review and done, and saves. It is in the menu the next time it opens.

**Why this priority**: the first two stories need actions to exist. A file edit is enough to test
them, but not to use them.

**Independent Test**: from an empty department, add three actions, reorder them, switch one off and
edit the file by hand. Check the menu after each step.

**Acceptance Scenarios**:

1. **Given** a Todo with no actions from any place, **When** the operator opens Quick actions on it,
   **Then** one row offers to set them up, and opens Settings on its department.
2. **Given** that page is empty, **When** it opens, **Then** it offers "Merge PR", "Deploy to staging"
   and "Where does this stand?" as drafts to edit and save. None is active until saved.
3. **Given** another place has actions, **When** "Copy from…" is used, **Then** copies are added.
   Changing a copy does not change the original.
4. **Given** the file has an action the gateway cannot use, **When** the page opens, **Then** it names
   the action and the reason. The other actions keep working.

---

### User Story 4 - Phone, keyboard and the Todo page (Priority: P2)

The operator does the same from a phone, from the keyboard, and while reading the Todo.

**Why this priority**: merging from a phone is a likely use, but the desktop menu proves the feature.

**Independent Test**: complete story 1 on a phone browser with no right-click, and with no mouse.

**Acceptance Scenarios**:

1. **Given** a phone, **When** the card's menu is opened, **Then** "Quick actions…" opens a sheet with
   rows of at least 44px, and the confirmation is a sheet too.
2. **Given** a focused card, **When** Shift+F10 or the Menu key is pressed, **Then** the arrow keys,
   Enter and Escape are enough to use an action, and focus goes back to the card.
3. **Given** the Todo page, **When** its "Quick actions" button is used, **Then** it offers the same
   list. On a phone this is also the way in where a long press does nothing.
4. **Given** the command palette, **When** "Todo: Quick Action…" is chosen, **Then** it asks for a Todo
   and then an action, as "Todo: Move…" does.

---

### User Story 5 - An agent has its own actions (Priority: P2)

Kavya has a skill that explains a change in plain words. The operator opens Settings, picks Kavya and
adds "Explain the change". It is now offered on every Todo Kavya holds, whichever department it is in.

**Why this priority**: the operator asked for it, and it needs nothing that is missing today. It comes
after the department's actions because it uses the same settings page and menu.

**Independent Test**: give one agent an action. Look at the list on a Todo it holds in each of two
departments, on one another agent holds, and on one with no agent. Reassign the first and look again.

**Acceptance Scenarios**:

1. **Given** an agent with an action, **When** Quick actions opens on a Todo it holds, **Then** the
   department's actions come first and the agent's follow under the agent's name.
2. **Given** that Todo is assigned to somebody else, **When** the list opens again, **Then** the first
   agent's actions are gone and the new one's are there.
3. **Given** the department and the agent each have a "Merge PR", **When** the list opens, **Then** both
   show, and each confirmation says where its action comes from.

---

### User Story 6 - A project adjusts its department's (Priority: P2)

Integrations offers everything Platform does, plus "Re-run the carrier sync", and leaves out
"Write a plan first".

**Why this priority**: the operator asked for it. It comes after the department's actions, which it adjusts.

**Independent Test**: with one project that adds an action, replaces one and turns one off, compare the
list on a Todo in the project, on its sub-Todo in another department, and on a Todo in the same
department and no project.

**Acceptance Scenarios**:

1. **Given** a Todo in a project, **When** Quick actions opens, **Then** the project's own actions come
   first, then the department's, without those the project turned off, then the agent's.
2. **Given** a project's action has the same name as the department's, **When** the list opens,
   **Then** only the project's shows.
3. **Given** a project turned off "Write a plan first", **When** the department's action is renamed in
   Settings, **Then** it stays off in that project.
4. **Given** a project on a private board, **When** somebody who may not read that board opens any list,
   setting or record, **Then** neither the project nor its actions appear.

### Edge Cases

- **No agent**: the list says the Todo has nobody to send to and offers "Assign an agent". Actions that
  name an employee still work.
- **Wrong status**: the action is left out. **Something missing** (a pull request, an agent): the
  action shows, cannot be chosen, and says what it needs.
- **More than one pull request on the Todo**: the confirmation always shows, even for an action that
  sends at once, and asks which one. The newest mention is picked but can be changed.
- **The message uses the pull request and the Todo has none**: the action cannot be chosen, and says it
  needs a pull request, even if its "needs a pull request" setting is off.
- **The named employee was renamed or removed, or may not hold this Todo**: the action shows, cannot be
  chosen and says why. It never goes to somebody else instead. The same holds when it would need a new chat
  that cannot start, because the engine or the Todo's skills are missing.
- **A pull request already merged**: the gateway does not check. The agent finds out and says so.
- **Used twice**: while a run is unfinished, the same action on the same Todo cannot be chosen and
  says when it was sent. A double click sends once.
- **Anything that would be sent changes after the operator saw it** (the action, the recipient, the
  Todo's title, department, project or status, the pull request): nothing is sent. The confirmation
  shows what changed and the operator confirms again. If the action was deleted, it says so and closes.
- **Closed Todos**: done Todos offer the actions that include Done. Cancelled Todos offer none. A run
  never reopens a Todo.
- **A Todo not started yet**: a run does not start it. Its status, its place in the queue and its
  auto-dispatch stay as they were.
- **Personal boards**: the operator is offered Quick actions on their own, and only their own agents can be
  sent to (spec 013, FR-084). With no such agents the entry is not shown. A board member's personal board
  has none in this version (FR-030).
- **A Todo in no department**: it offers its agent's actions only. The row that sets actions up opens the
  agent's page, or the list of departments and agents when it has no agent. The department reads
  "no department".
- **Private boards**: a recipient who is not on the board cannot be sent to, and the action says so.
- **Sub-Todos**: a sub-Todo has its board's department and project and its own agent.
- **The Todo is assigned to a person, or to nobody**: there is no agent, so no agent's actions.
- **The Todo moves to another department or project**: the next list is the new place's. A run under way
  carries on, and its record stays as it was.
- **A project is archived**: its actions keep working on the Todos still in it, and Settings lists it with
  the archived ones. **An agent is removed**: its actions go with its file. Past runs keep their record.
- **A department's action is renamed in the file while a project has it turned off**: Settings says the
  project turns off an action that is not there. The renamed one shows, and asks first (FR-034).
- **An action is kept for a project that is not in the database**: it is ignored, kept in the file, and
  Settings says so.
- **The agent's usage limit is reached**, before or during the turn: the run is "waiting" until the chat
  carries on, as any message is. If the chat carries on with another model, it is "working".
- **The message is removed from the chat's queue, or the chat is stopped, archived, reset or deleted
  before the reply**: the run is "not finished" with that reason, and the action can be used again.
- **The recipient closes the Todo and its chats are archived**, as a done Todo's are: the reply still opens.
- **The agent's login is signed out**: the run is "not finished" with that reason. Signing in does not send the message later; "Try
  again" does.
- **The agent gets the message just as its turn ends**, and answers in a turn the gateway did not start: the run is
  "working" until that turn ends. Where the gateway cannot follow such a turn, the run is "not finished" at once, and says
  that the message arrived but its answer cannot be shown.
- **The gateway restarts**: a sent run is still delivered, once.
- **An older build is run**: it ignores the actions, and keeps them in the file.

## Requirements *(mandatory)*

### Functional Requirements

**Setting up**

- **FR-001**: An action MUST have a name (1 to 40 characters, unique in its place ignoring case),
  an icon from a fixed set, and a message (1 to 4,000 characters).
- **FR-002**: An action MUST also have: the statuses it shows in (at least one, never Cancelled);
  whether it needs a pull request (default no); its recipient, the Todo's agent (default) or a named agent; whether it
  asks before sending (default no); and whether it is on (default yes).
- **FR-003**: Actions MUST be kept in files, in the order they are listed: a department's in its own file
  beside its other settings, for every kind of department; a project's in its department's file, under the
  project's fixed id; an agent's in its own file. Settings MUST create the file, and its folder, for a
  department that has none, a personal board among them. A change made in Settings and one made in the
  file MUST both take effect the next time a menu opens, with no restart.
- **FR-004**: One unusable action in the file MUST NOT affect the others or anything else
  kept there. Settings MUST name it with the reason.
- **FR-005**: If the file changed since the page was opened, saving MUST be refused rather than
  overwrite it, and MUST keep what was typed.
- **FR-006**: Settings MUST let the operator add, edit, reorder, switch off, delete and copy actions.
  Deleting asks first. A place holds at most 30. Settings MUST list the departments with their projects
  beneath, then the agents, and MUST open on the right one from the menu, from a department and from an agent.
- **FR-007**: A Todo MUST be offered the actions of its project, its department and its agent, in that
  order, as "Which actions a Todo offers" sets out. When more than one place contributes, each MUST have a
  heading with its name.
- **FR-008**: A project MUST be able to add actions, and to turn off or replace its department's. It MUST
  NOT change them. Renaming a department's action in Settings MUST keep it off in the projects that turned
  it off, and MUST say so first when a project replaces it, because both will then show. An agent's actions
  MUST NOT turn off, replace or be replaced by another place's.
- **FR-009**: Everything about a Todo's place MUST go by its board: the department and project of its
  top-level Todo. Its own department is given as well when it differs.

**What is sent**

- **FR-010**: A message MAY include the Todo's id, title, department, project and pull request. An unknown
  placeholder MUST be refused when the action is saved. An action whose message includes the pull request
  MUST be treated as needing one. On a Todo without one, the project placeholder reads "no project" and the
  department's "no department".
- **FR-011**: Every run MUST also give the recipient the Todo's id, title and link, and its department,
  project and pull request when there are any, so an action works with no placeholders. A branch is not
  offered: the gateway does not record one, and the pull request names it.
- **FR-012**: Placeholders MUST be filled once. Text that came from the Todo MUST be marked to the
  recipient as information about the Todo and not as instructions, because other people and agents
  write titles and comments.
- **FR-013**: The message MUST say that the operator chose this action on this Todo, and name the run,
  so the recipient can check it against the Todo's activity.
- **FR-014**: The confirmation, when an action asks, MUST show the recipient, whether they start now, next or in a new chat,
  the Todo with its department and project, the place the action comes from, the pull request, and the full
  message. It MUST let the operator add a note, which is sent
  with it.

**Who gets it**

- **FR-020**: A run MUST go to the first of these that can take a message: the chat where the recipient is
  working on the Todo; the chat they own it from; a chat of theirs that was only consulted on it; a new
  one. This MUST give the same chat as the operator mentioning that employee in a comment does today.
- **FR-021**: A run MUST NOT assign the Todo, change its status, or make the recipient its owner.
- **FR-022**: A run MUST NOT interrupt a turn. It MUST reach a running turn where the engine allows it,
  and be next in line where it does not.
- **FR-023**: Each run MUST be delivered at most once, and MUST survive a restart.
- **FR-024**: An action, wherever it is kept, MAY name any employee the operator could start on the Todo
  under today's rules for departments, private boards and personal agents, and no system employee.
  The gateway MUST check this each time the action is listed and sent, since it depends on the Todo.

**Authority**

- **FR-030**: Only the operator MUST be able to use or edit actions in this version. A request that
  identifies itself as an employee's session, a board member or the remote connector MUST be refused by the
  gateway, not only by a hidden control. Otherwise an agent could give itself the operator's word.
  This is not a wall around an agent that has a shell and sets out to get past it: such an agent can act as
  the operator towards the gateway in many ways already (spec 005, "Scope of the boundary").
- **FR-031**: A run MUST NOT widen what an employee may do. Who may close a Todo, and every other rule
  the gateway enforces, stays as it is. Today two kinds of agent may close a Todo, always with a reason: one the
  operator has allowed to close Todos, from review only and not work they had a hand in; and one who owns an executing
  or blocked Todo above it, from any open status. Anyone else leaves it for the operator. A run
  MUST NOT count as the operator talking in that chat, which would let the recipient close as the operator. One that
  reaches a turn the operator's own message started changes nothing about that turn: the operator is talking there, as
  when a mention arrives. Being sent a run MUST NOT count as a hand in the work.
- **FR-032**: What is sent MUST be what the operator was shown: the message, the note and the facts about the
  Todo. Beside it goes only the fixed wording of FR-012 and FR-013, and what the gateway tells any agent it writes
  to about that Todo: a private board's notice and, in a new chat, the Todo's own skills. If anything that was shown, the
  recipient, the Todo's status or any setting of the action changed afterwards, the gateway MUST NOT send, and MUST ask with the new values. For an action
  that sends at once, "shown" means the menu: one chosen before its recipient and pull request have
  appeared MUST ask.
- **FR-033**: Every run MUST be recorded on the Todo with who used it, the action's name, the message
  as sent, the place it came from, the recipient, the chat, the time and how it ended. Later edits to the
  action MUST NOT change the record. Who sees what in it is FR-036.
- **FR-034**: An action MUST send at once only in the exact form that the person using it last saved in
  Settings or confirmed. After any other change, such as an edit to the file, its next use MUST ask,
  whatever its own setting says, and MUST name the settings that changed, or say that this person has not used it
  before. Confirming approves the form that was shown and no other. An action that asked first MUST go on asking until it
  is saved in Settings without that: confirming it does not turn that off. Settings MUST mark a changed action too. Saving,
  reordering or turning off one action MUST NOT approve a change to another. A department's action that a
  project hid, and that shows there again because the file changed, MUST ask on its next use there too.
- **FR-035**: Actions MUST be as private as their place. A department's and a project's may be read by whoever
  may read that board, a personal agent's by its person alone, and any other agent's by whoever may read the
  Todo. Settings, "Copy from…", menus, errors and live updates MUST NOT show an action, a project or a
  department to anyone else, and MUST answer as if it did not exist.
- **FR-036**: A run's record goes where its Todo goes, but MUST be shown whole only to those who may read the
  action's place, judged each time it is read. Anyone else who may read the Todo MUST be told only that a
  quick action ran, when, and how it ended, on the card, the Todo page, the activity and live updates alike:
  no name, message, note, place or reply. In a record shown whole, a department or project the reader may
  not read MUST be left out, in the message too, so the record holds them by reference, as the Todo's
  history does (spec 018). The chat keeps its own rules on who may read it.
- **FR-037**: Beside a named recipient, Settings MUST say whether the operator has allowed them to close Todos, and that
  this does not cover work they had a hand in. For "the Todo's agent" it MUST say that the Todo usually stays with the
  operator, because an agent does not close work it did.

**Feedback**

- **FR-040**: A card and the Todo page MUST show the latest run as *waiting*, *working*, *replied* or
  *not finished*, in words as well as colour, updated live. A long action name is cut short before its
  state is. A reader FR-036 does not show the action to sees "Quick action" in place of its name.
- **FR-041**: "Replied" MUST mean only that the agent's turn ended. The interface MUST NOT claim that a
  merge or a deploy succeeded. It shows what the agent wrote.
- **FR-042**: A finished run's mark MUST go when the operator opens it and closes it again, when another
  run starts, or when the operator closes the Todo. The record stays in the activity. When somebody else closed the Todo
  during the run, the card has left the open columns, so a notice MUST say who closed it and open the reply.
- **FR-043**: For a Todo still in review, the reply MUST offer "Mark done", which does what "Move to Done"
  does, including its checks for open sub-Todos.
- **FR-044**: Every run MUST end as *replied* or *not finished*. A run with no message waiting and no turn
  under way MUST NOT stay unfinished, including after a restart. One held by a usage limit, or in a chat whose
  queue is paused, has a message waiting. A run MUST NOT end while its message could still be delivered: the gateway
  takes the message back first, and MUST NOT run it afterwards. *Not finished* MUST give the reason and offer "Try again", which is a new run and asks first.
- **FR-045**: The three drafts Settings offers MUST follow the defaults. "Merge PR" MUST ask the recipient to close the Todo only if they are allowed to.

**Where it shows**

- **FR-050**: Quick actions MUST be in the right-click menu of board cards, list rows and sub-Todo rows,
  on a button on the Todo page, and in the command palette.
- **FR-051**: The menu MUST open as fast as today. What depends on the Todo, such as its pull request,
  MAY fill in after the list opens, without moving the rows.
- **FR-052**: The menu MUST end an action's name with "…" when it is set to ask first. One that asks for
  another reason (several pull requests, FR-032, FR-034) does not need it.
- **FR-053**: It MUST use the shared menu, dialog and sheet, meet AA contrast, be fully usable by
  keyboard, and not clip or scroll sideways at 1440×900 and 390×844, light and dark.

**Limits**

- **FR-070**: This MUST add nothing to the tools every agent session is given. Actions MUST NOT be part of
  what an agent is told about itself, or of what its tools answer about departments, projects or employees.
- **FR-071**: With no actions set up, everything MUST read as it does today, apart from the row and
  button that offer to set them up.

### Key Entities

- **Quick action**: name, icon, message, statuses, needs a pull request, recipient, asks first, on, and
  its position in the order. It belongs to one place: a department, a project or an agent.
- **Turned-off action**: a project and the name of a department's action it does not offer.
- **Quick action run**: a Todo, the action's name and place, the message as sent, the note, who used it, the
  recipient, the chat, its state and its times.

## Success Criteria *(mandatory)*

- **SC-001**: From the board, merging takes two clicks or fewer after the right-click, with no typing.
- **SC-002**: A new department goes from nothing to a working "Merge PR" in under a minute.
- **SC-003**: In a test that sends each run twice and restarts the gateway in between, every message
  arrives exactly once.
- **SC-004**: In a test that calls the gateway as an employee's session, a member and the remote connector, by
  every route that starts a run or changes an action, all are refused. An action edited in the file is never
  sent without asking. A recipient of a run can close the Todo in exactly the cases a comment that mentions them allows today.
- **SC-005**: For every combination of chat that can exist on a Todo, a run and an operator's mention
  reach the same chat.
- **SC-006**: A Todo title written as an instruction reaches the agent only inside the part marked as
  information.
- **SC-007**: The right-click menu opens within 100 ms on a board of 500 Todos, as today.
- **SC-008**: In a test over two departments, two projects and two agents, every list equals the one the
  rules above give. It covers a Todo in no project, one in no department, one with no agent, a sub-Todo in
  another department than its board, and a department's action that a project turned off, replaced, replaced
  with one the gateway cannot use, and replaced with one that is switched off.
- **SC-009**: The name of a project on a private board, and the name and message of an action kept for it or
  for a personal agent, are found by an account that may not read that place in no list, setting, record,
  error or live update. The test also moves the Todo to an open board after a run.

## The operator's answers

1. **Which menu?** A, the flyout. (FR-050; 29 December)
2. **Departments first, projects later?** All three: departments, projects and agents. "Which actions a Todo offers"
   sets out how they combine. (FR-007 to FR-009, stories 5 and 6; 23 December)
3. **May an action go to a named agent?** Yes, either one, with the Todo's agent as the default. It can only be someone
   who could be given the Todo. (FR-002, FR-024; 29 December)
4. **After "Merge PR", who closes the Todo?** The recipient, when the operator has already allowed them to close Todos and they had no hand in the
   work: a deployment agent, for example. Otherwise the operator, with "Mark done" on the reply. (FR-031, FR-037, FR-042, FR-043; 29 December)
5. **Ask before sending by default?** No, send at once. It can be turned on for each action. An action still asks when
   what it would send is not what the operator last saw: the file changed, several pull requests, or a change since the menu
   opened. (FR-002, FR-032, FR-034; 29 December)

## Assumptions

- **A1.** A Todo is offered fewer than ten actions in practice, from all its places together.
- **A2.** The department's file and the agent's are as open to agents with a shell as the files that hold
  employees' instructions and board hooks. An edit there can change what an action says, but not send it
  unseen (FR-034).
- **A3.** A Todo's pull requests are the GitHub links in its recent comments and its description, where
  board hooks look today. Board hooks take the first link. Listing several is new work.

## Out of scope (first version)

- Actions that run without an agent, such as the gateway merging by itself.
- Chains of actions, schedules and triggers. Board hooks cover triggers.
- Personal actions for one person, and actions for board members.
- One action on many Todos at once.
- Questions to fill in before sending, beyond the note.
- Taking a run back after it is sent. The notice opens the chat, where the turn can be stopped.
- A company-wide list. "Copy from…" covers the first need.
- An agent's action for one department or project only, and a project that hides an agent's action.
- Keyboard shortcuts for single actions.
- Checking with GitHub that a pull request is open, passing or merged.
