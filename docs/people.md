# People

You can give other people an account and share a Todo board with them. They follow the work, comment on it and add Todos of their
own, without seeing anything else in your instance.

Sharing a board does not let anyone run your company's agents. Only the operator, and any co-operators you make, can do that.

Accounts need sign-in to be on, which it is unless you turned it off. The other person also has to be able to reach your instance, for
example over a private network or [a tunnel](behind-a-proxy.md).

## Set up your own account

Open **Settings > People** and fill in **Set up my sign-in**. You can then sign in with an email and password from any browser. A
password needs at least 12 characters. [Paired browsers](sign-in.md) keep working.

## Share a board

1. Open the board under **Todos** and press **Share board**.
2. Enter the person's email, choose a role and press **Invite**.
3. Copy the link and send it to them yourself. Hundredfold does not send email, and shows the link once.

They open the link and choose a name and a password. It works once, for 7 days. To replace a lost link, invite the same address
again, which cancels the first.

Someone who already has an account gets the board straight away, with no link.

![The Share board dialog, with three members, each with a role, and a form to invite another](../assets/docs/people-share-board.png)

## What each role can do

| | Viewer | Collaborator | Owner |
|---|---|---|---|
| Read the board's Todos, comments and files | Yes | Yes | Yes |
| Comment and attach files | | Yes | Yes |
| Create Todos | | Yes | Yes |
| Edit a Todo, close it or reopen it | | Some, see below | Some, see below |
| Answer an agent's question on a Todo | | | Yes |
| Invite people, change roles, remove people | | | Yes |
| Assign a Todo to an agent, or start one | | | |

**Editing.** A collaborator or board owner can change a Todo only while everything in it was made by people like them, and no agent has
been assigned or has worked on it. After that they can only comment. They can close a Todo that has not been started, and reopen a
closed one.

**Creating a Todo starts nobody.** It waits on the board until the operator assigns it.

**Everything else is closed to them:** chats, agents, cron jobs, files, settings, statistics and other boards. They see their boards
in a simpler app of their own.

What they write is still read. An agent that you start on a Todo reads its comments, so share boards with people you trust not to
mislead it. See [Security](security.md#what-agents-read-can-steer-them).

## What everyone gets of their own

Anyone with an account, a viewer included, can also use:

- A **personal board**, and private boards they make themselves. See [Private boards](private-boards.md).
- Their own [calendar](calendar.md), if the instance has calendars turned on.
- Their own agents, but only after an owner allows it and sets a monthly limit. See
  [Let a board member have agents](private-boards.md#let-a-board-member-have-agents).

## Make a co-operator

An **instance owner** has the same authority as you over everything: every agent, every setting, and anything that spends money. This
is not the same as a board's owner.

In **Settings > People**, under **Invite to the instance**, choose **Owner (co-operator)**. The link lasts 24 hours. You can also
change an existing person with **Roles**.

Before you add a second owner, confirm which account is yours. Otherwise they can read your personal board and calendar. See
[Say which account is the operator](sign-in.md#say-which-account-is-the-operator).

## Manage people

**Settings > People** lists everybody, their boards and when they were last seen. A [private board](private-boards.md) you are not on is left out.

| Button | What it does |
|---|---|
| **Reset link** | Makes a link, good for 24 hours, that sets a new password. Send it to them yourself |
| **Roles** | Changes their role on each board, or makes them an instance owner |
| **Agents** | Allows them agents of their own, with a limit |
| **Sessions** | Shows where they are signed in, and signs them out |
| **Disable** | Locks them out and keeps the account |
| **Remove** | Deletes the account. Their Todos and comments stay, shown as from a former member. Their [notes](notes.md#when-an-account-changes) are deleted, except those they shared |

To take someone off one board only, use **Remove** in that board's **Share board** dialog. A change of role applies on their next click.

## Limits

- You can't share a single Todo, a chat or an agent. You share a board.
- There is no single sign-on. See [Sign-in](sign-in.md#label-chats-with-a-single-sign-on-name).
- There is no way to reset your own password by email. An owner makes a reset link.

## Related

- [Private boards](private-boards.md)
- [Sign-in](sign-in.md)
- [Todos](todos.md)
- [Security](security.md)
