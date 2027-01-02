# Threads: messages between chats, Todo comments and activity

The web UI should show three things in the chosen "Threads" design, built on the Hero tokens and primitives (`specs/014-hero-ui/`, `docs/design/hero-theme/`):

1. the messages a chat exchanges with other chats;
2. Todo comments;
3. the Todo activity feed.

This file records the design decisions. Each part's acceptance criteria live with its task.

## Rules for every part

- **No coloured stripe down the side of anything.** That rules out `border-left` accents, inset box-shadow bars and 2–4px rails. Use background, a full border, header bands and type instead. The one exception is Markdown blockquote styling inside a message body, which stays as it is.
- **No box inside a box.** A thread, a comment or an exchange is one surface. Rows within it are separated by a hairline divider, not nested cards. Todo comments are the exception: they are bubbles with no surface around them (section 2).
- Icons come from the web app's icon set (`components/ui/icons`), never Unicode glyphs. Use no gradient text and no glows.
- Light and dark mode, desktop and phone (375px). Nothing clips, overlaps or scrolls sideways. Text and controls meet WCAG AA contrast.
- Reuse the existing session link (`SessionLink`, which opens the chat in the app tabs), the agent chip and avatar, `formatMessage`, and the attachment cards. Don't fork them.

## 1. Messages between chats: one exchange design

Every message between this chat and another chat is drawn by **one component, the exchange card**. It covers each of these, with no separate burst, hop or "replied above" variants:

- relays (`send_to_session`), sent or received;
- delegations and spawns this chat sends;
- child replies and child errors.

The card is a single bordered surface:

- **Header band.** The other chat's tab: its avatar, its title as a `SessionLink`, and an open-in-tab icon. Then a state pill: **Replied**, **Waiting**, **Failed** or **Message**. Then one time for each direction, each with its arrow icon (sent ↗, received ↙). A chevron at the right expands and collapses the card.
- **Collapsed body**, the default. One line with the two halves in the order they happened, split by a thin vertical divider. On the left is `↗ You asked` or `↙ <Name> asked`. On the right is the first line of the other half, truncated with an ellipsis.
- **Expanded body.** The two halves as flat rows, one under the other. Each row has a direction icon, a "who · time" caption and the full text rendered with `formatMessage`. A long text is clipped behind Show more, using the existing 480-character / 6-line rule.

**It works both ways.**
- When this chat asks another and gets a reply, the card shows "You asked", then the other chat's reply.
- When another chat asks this one and this chat answers with `send_to_session`, the card shows "<Name> asked", then "You replied".

**Pairing happens in the client, from the transcript.** The gateway has no request id to link a reply to its request, and we do not add one.
- The counterpart is the other chat's session id. For an outgoing half it is the dispatch target. For an incoming half it is `fromSessionId` for a relay, or `childSessionId` for a child reply or error.
- A half pairs with the next half from the opposite direction for the same counterpart, unless another half in the same direction for that counterpart comes between them.
- Each half is used once.
- A child reply or error only answers: it never pairs with a later send.

**Placement.** The card is drawn once, at the transcript position of its later half. The earlier half's own row is not drawn. So a request sits as Waiting where it was sent, and moves down to where the reply landed once the reply arrives, like a quoted reply in a chat app.

**An unpaired half is the same card with one row.**
- An outgoing half still waiting shows Waiting.
- An incoming message nobody answered shows Message.
- A child error, or a dispatch that failed, shows Failed. Mark it with red text, an icon and a red-tinted header band, never a side stripe.

A hop count over 1 goes only in the card's accessible label, not in a pill.

Several callbacks arriving close together are drawn as separate cards. Remove the burst stack (`CallbackBurst`).

### The other rows in the thread

Everything else a chat draws between messages uses one of two looks, so nothing has a treatment of its own.

- **A card** (`thread-card-frame.tsx`), the exchange card's frame across the whole column, for a thing with a state or something to read:
  - a Todo's or a workflow's receipt: the object as a tab on the band, its state as a badge in the board's words and colours, and its facts behind the chevron;
  - several Todos made in one go: the one they belong to on the band, a row for each of the others;
  - a task list;
  - a notice from the gateway with words under its first line (a comment, a mention, children that settled). The first line is the band.
- **A quiet line** (`disclosure-line.tsx`), with no ground at rest, for what the thread folds away or only mentions: a run of tools, a thought, "Worked for", "Show more", and a notice that is a single line.

The gateway leads a notice with an emoji for its kind, because a connector shows it as plain text. The web draws that kind as an icon and leaves the emoji out (`notice-row.tsx`).

A file, a voice clip or a picture looks the same on either side of the thread, on the secondary surface and never on the accent.

## 2. Todo comments

Every comment is a speech bubble, the top-level ones included, and a reply is a bubble under the one it answers, stepped in, to any depth, with a thin grey line from the comment down to each reply. There is no card or border around a thread, no bubble inside another bubble, no divider line, and no coloured bar on the left. The list stands 16px in from the composer's edges on both sides (4px on a phone, where the page already keeps 16px), so a bubble never touches the edge of its column.

Threads run newest first, as main already orders them. A thread sits at the time of its top-level comment. Among siblings, at every level, the newest comes first, and a reply's own replies sit directly under it, before its next sibling. On desktop the composer for a new comment sits above the list, and **a reply is written in a box of its own, directly under the comment it answers** and above that comment's replies. Each box keeps its own draft and files, so starting a reply never takes over a half-written comment, and moving to another comment keeps what was written under the first. The text belongs to the comment it answers, not to the box: it follows the reply across the phone breakpoint, stays if that comment is deleted, and comes back if the send fails. Sending or cancelling gives keyboard focus back to that comment's Reply button. On a phone one comment bar takes both: it is fixed at the bottom, and the list keeps that much room below its last bubble, so the last bubble's controls can always be tapped.

- **The bubble.** A 14px radius with a 4px top-left corner. The author's 20px avatar hangs to its left, outside it. Inside, in this order:
  1. the author's name, a role chip ("Operator", or "Employee" plus the author's session as a link), and the relative time on the right;
  2. the body;
  3. **that comment's attachments, inside the bubble, directly under its body.**

  The actions (Reply, Edit, Delete) sit directly under the bubble, not inside it. Attachments are never separated from their message by replies.
- **Tint.** The operator's bubble has the accent tint (`OPERATOR_TINT` in `comment-header.tsx`). Everyone else's is `--fill-tertiary`. Inside a bubble the role chip has the plain `--bg` background, and a file chip is `--bg` with a hairline, so it stands out from the bubble's own fill.
- **The step.** Each level moves in 24px on desktop and 18px at 700px wide and below, measured from one bubble's edge to the next. A bubble keeps 55% of the list's width, within 215px and 360px, so a long exchange does not narrow to a sliver. When another step would go under that, the step stops growing: from that level down, every reply stands at the same indent. Where the step has stopped, the position no longer says whom a reply answers, so each of those replies shows a "replying to X" line. Above that point the position says it, and the line is there only for a screen reader. The depth itself has no limit, in the data or in the tree.
- **The line.** 1.5px, neutral grey, never a tint. It leaves the middle of a comment's avatar, runs down past the replies, and turns a rounded corner in to the avatar of each direct reply, ending at the last one. Folded, it turns in to the "N replies" toggle instead. Every level has its own, so two replies on the same line answer the same comment. Where the step has stopped there is nothing to turn in to, so there is no line and the "replying to X" text takes over. It is decoration: a screen reader is told in words.
- **Where the depth comes from.** The gateway flattens a reply to its thread root in `parentCommentId` and keeps the comment it really answered in `repliedToId` (`work-items/comment-meta.ts`); nothing changes there. The web client builds the tree from `repliedToId`, falling back to `parentCommentId` when `repliedToId` is missing (an older reply) or names a comment that is not loaded. A reply whose root is not loaded either stands as a top-level comment at its own time. A cycle or a self-reference neither hangs nor drops a comment: the earliest comment in a cycle is lifted out of it. A deleted comment keeps its place, so its replies stay under it.
- **A comment that arrives while the tab is open.** No comment already listed goes missing and no reply changes its place, from the moment it arrives. The Todo detail carries only the last comments, so a new one moves that window on: the page reads the part in front of it again, and shows its last complete list until that lands (`task-page/use-todo-comments.ts`, which the Activity tab shares).
- **The fold.** Replies start folded, behind one toggle per top-level comment, at the step of a first reply, under the comment's actions: overlapping avatars, "N replies · last by X <time>", and a chevron. N counts every level, and X is the author of the newest reply at any level, whatever order the replies are listed in. Opening it shows all levels, each bubble with its author, time, body, its own attachments and its own actions. A link to a reply at any depth opens its thread's fold, scrolls to the reply and lights its bubble; sending a reply opens the fold of the thread it lands in.

## 3. Todo activity

- **One feed.** Activity shows field changes, session links, comments and runs together, oldest first. It has no sub-tabs and no filter bar: Todo detail has one tab row (spec 014, FR-040 and FR-042), and Sessions is already a tab there.
- **Day headings** ("Today", "Yesterday", then dates), each followed by a hairline rule.
- **Grouping.** Consecutive field changes collapse into one expandable row, for example "5 field changes" with "created, assignee, labels, sprint, status" under it. Consecutive comments collapse the same way ("2 comments" with the names). Expanding a group lists its items as flat rows in the same surface.
- **Links.** A session linked to the Todo is a row with the session as a chip link.
- **Runs.** A run is one bordered card. Its header is "<agent> worked on this", the session chip, a status pill (Completed, Failed, Running) and the time. Its body is a key/value list (Summary, then any other fields the run handoff carries) when that data exists.

## Reference

The approved mock-up is the "threads" concept: a static HTML harness on the build host. The changes in this spec override it wherever the two differ:
- no left bar;
- attachments above replies;
- one exchange design.
