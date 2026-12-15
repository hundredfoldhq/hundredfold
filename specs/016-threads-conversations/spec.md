# Threads: messages between chats, Todo comments and activity

The web UI should show three things in the chosen "Threads" design, built on the Hero tokens and primitives (`specs/014-hero-ui/`, `docs/design/hero-theme/`):

1. the messages a chat exchanges with other chats;
2. Todo comments;
3. the Todo activity feed.

This file records the design decisions. Each part's acceptance criteria live with its task.

## Rules for every part

- **No coloured stripe down the side of anything.** That rules out `border-left` accents, inset box-shadow bars and 2–4px rails. Use background, a full border, header bands and type instead. The one exception is Markdown blockquote styling inside a message body, which stays as it is.
- **No box inside a box.** A thread, a comment or an exchange is one surface. Rows within it are separated by a hairline divider, not nested cards.
- Icons come from the web app's icon set (`components/ui/icons`), never Unicode glyphs. Use no gradient text and no glows.
- Light and dark mode, desktop and phone (375px). Nothing clips, overlaps or scrolls sideways. Text and controls meet WCAG AA contrast.
- Reuse the existing session link (`SessionLink`, which opens the chat in the app tabs), the employee chip and avatar, `formatMessage`, and the attachment cards. Don't fork them.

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

## 2. Todo comments

Each top-level comment is one card.

Threads run newest first, as main already orders them. A thread sits at the time of its top-level comment, and the replies inside it also run newest first. On desktop the composer sits above the list. On a phone the comment bar is fixed at the bottom, and the list keeps that much room below its last card, so the last card's controls can always be tapped.

- **Header band:** the author's avatar and name, a role chip ("Operator", or "Employee" plus the author's session as a link), and the relative time on the right. An operator comment gets an accent-tinted header band. That tint is the only difference; it has no stripe. Only a top-level comment has a band (see Replies).
- **Below the header, in this order:**
  1. the body;
  2. **that comment's attachments, directly under its body**;
  3. the actions (Reply, Edit, Delete).
  
  Attachments must never be separated from their message by replies.
- **Replies.** They are stepped in under the comment they answer, so they read as replies and not as further items in the card. The step clears the top-level comment's avatar on desktop and is smaller on a phone, and a reply's text hangs under its author's name. Nothing at the replies' level runs the card's full width: no divider, no header band, no nested card, no rail or stripe. The operator's accent tint goes on the role chip of their reply.
- **Replies toggle.** At the same step, under the comment's actions: overlapping avatars, "N replies · last by X <time>", and a chevron. X is the author of the newest reply, whatever order the replies are listed in. Expanding it lists the replies inside the same card. Each reply shows its author, time, body, its own attachments right under its body, and its own actions.

## 3. Todo activity

- **One feed.** Activity shows field changes, session links, comments and runs together, oldest first. It has no sub-tabs and no filter bar: Todo detail has one tab row (spec 014, FR-040 and FR-042), and Sessions is already a tab there.
- **Day headings** ("Today", "Yesterday", then dates), each followed by a hairline rule.
- **Grouping.** Consecutive field changes collapse into one expandable row, for example "5 field changes" with "created, assignee, labels, sprint, status" under it. Consecutive comments collapse the same way ("2 comments" with the names). Expanding a group lists its items as flat rows in the same surface.
- **Links.** A session linked to the Todo is a row with the session as a chip link.
- **Runs.** A run is one bordered card. Its header is "<employee> worked on this", the session chip, a status pill (Completed, Failed, Running) and the time. Its body is a key/value list (Summary, then any other fields the run handoff carries) when that data exists.

## Reference

The approved mock-up is the "threads" concept: a static HTML harness on the build host. The changes in this spec override it wherever the two differ:
- no left bar;
- attachments above replies;
- one exchange design.
