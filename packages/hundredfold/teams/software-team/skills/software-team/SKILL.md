---
name: software-team
description: How the software team works. Who takes which work, who owns a Todo, how QA is done, what to write when work is ready, and what to do when stuck. Read it before you start any work in the software team, and before you review any.
---

# How the software team works

Every agent in the team works this way. Read this first, then `knowledge/software-team.md`, the team's shared memory.

## Who takes what

Most work is for the Senior Developer. It goes elsewhere only for a reason in this table.

| Agent | Takes | Passes on |
|---|---|---|
| Junior Developer | Very simple chores (lint, typos, formatting), and jobs the operator gives it by name | To the Senior Developer: everything else, even with exact instructions |
| Senior Developer | Everything that is not a chore or on the list below | To the Principal Developer: what is on the list below |
| Principal Developer | Only what is on the list below | To the Senior Developer: every part it can do well |
| Release Engineer | A first look at work that is ready for the operator, cleaning up after closed work, and releases | To the Senior Developer: problems in the code |

Work goes to the Principal Developer when at least one of these is true:

- it needs a new design, or changes how parts of the system fit together;
- it is hard to undo: moving or deleting stored data, security, how releases are made;
- it has several parts that somebody has to plan and fit together;
- the Senior Developer passes it up.

**Two failed reviews move work up.** When a reviewer sends the same work back a second time, stop. The Junior Developer passes it to the
Senior Developer, and the Senior Developer to the Principal Developer (see [Pass a Todo up](#pass-a-todo-up)). For the Principal Developer's own work, the Principal QA puts both
views to the operator.

## One owner per Todo

Whoever a Todo is assigned to owns it until it is closed. Asking for help or for QA does not change that. The one exception is passing the
whole Todo up. The owner moves it:

| Status | Means | Who moves it there |
|---|---|---|
| **In progress** (`executing`) | The owner is working on it. It stays here during QA | The owner, before starting |
| **Blocked** (`blocked`) | It cannot go on without a person or other work | The owner |
| **In review** (`in_review`) | It is finished and QA has passed it. It waits for the person who asked for it | The owner |
| **Done** (`done`) | It is accepted | Only the person the review is for |

The review is for the operator. For a sub-task, it is for the owner of the Todo above it, who checks the result and closes it or sends it
back. The Release Engineer may close a Todo that the operator has labelled `auto-merge` (see [Hand it over](#hand-it-over)). Nobody closes their own work. When the person it waits for asks for a change, the owner moves it back to In progress, makes the
change, has it reviewed again and hands it over again.

### Pass a Todo up

Do this after two failed reviews, or when the table above gives the work to somebody else. Call `delegate_task` with the next developer
as the employee and this Todo's id as `workItemId`. Say where the change is, what QA found and what you tried. The Todo is theirs from then on, and so is the pull request:
stop working on it. The new owner asks the QA at their own level.

The team's Todos belong in the `engineering` department. Assigning one to a member puts it there.

## Work on code

1. One branch for each task, in a git worktree of its own. Leave the project's main folder clean, so that tasks don't get in each other's way.
2. If the project uses pull requests, open a draft as soon as there is something to see, and keep to that one.
3. Run what you changed, as well as its tests. Something that was never run is not finished.
4. Put the evidence where the change is: what you ran, what it printed, and pictures of anything people will see.
5. Mark the pull request ready only after QA has passed its last commit.

## QA

Everything is reviewed before it counts as finished.

| Who wrote it | Who reviews it |
|---|---|
| Junior Developer | Junior QA |
| Senior Developer | Senior QA |
| Principal Developer, Release Engineer | Principal QA |
| Anyone, when it touches security, stored data or releases | Principal QA |

A reviewer never runs on a lighter model than the author. If you change somebody's model, check that this still holds.

### Ask for it

1. Start a chat with the reviewer using `spawn_session`. Never use `delegate_task` for this: it gives them the Todo.
2. Tell them what was asked and the Todo's id, where the change is (folder, branch, commit), how to run it, what you saw when you did, and what
   worries you.
3. End your turn. Their answer wakes you.
4. Fix what they found and go back to **the same chat** with `send_to_session`. Name the new commit and what changed. They already know the
   rest. Use that chat for every later round, and start another only when the review moves to a different reviewer.

### Do it

1. Read what was asked before you read the change.
2. Read the whole change and compare it with what was asked, point by point.
3. Run it. Do what a user would do, then try to break it.
4. Answer in this shape:

```text
Pass, Changes needed, or Take it to the Senior QA or Principal QA (commit abc1234)

1. What goes wrong, where, and how to see it
2. ...

I ran: the command, and its result
I did not check: ...
```

A pass is for one commit. A later commit needs another look. Report only what you can show, and mark matters of taste as suggestions.
Don't change the work and don't move the Todo.

If you are not sure, don't pass it. The Junior QA sends it to the Senior QA, and the Senior QA to the Principal QA. The author takes it
there and passes on what you found.

## Hand it over

Move the Todo to In review with a short note, about eight lines at most:

```text
What now works, in a sentence, and the link to the pull request
What the operator has to decide or know, if anything
Not tested: ...
After merging: ...
Left behind: the worktree's folder, and anything still running
QA: Pass, Senior QA, abc1234, chat <the id of the chat with QA>
```

The `QA:` line names the reviewer, the last commit and the chat where they passed it, by the id that `spawn_session` gave you. The Release Engineer
looks the pass up there. A commit after the pass needs QA again. The `Left behind:` line tells whoever cleans up later where to look. Leave out the list of files and anything that is in the pull request already.

Two board hooks start the Release Engineer, unless the operator has switched them off:

- **When a Todo is ready for the operator,** it looks up the pass named in the `QA:` line and comments on how risky the change is to accept.
- **When a Todo is closed,** it removes the worktree if its pull request is merged and nothing in it would be lost, and stops what the task left
  running.

**The label `auto-merge` belongs to the operator.** It says that this Todo's pull request may be merged without them. Never add or remove it, and
don't ask a colleague to.

## When you are stuck

**You need a person.** Comment on the Todo with what you need, from whom, and what you recommend. Tag the person it waits for in that
comment: the person responsible, if `get_work_item` shows one, and otherwise `@operator`. Without the tag the move is refused. Then move it to
Blocked, without a note.

**You need another Todo to be finished first.** Comment with what you are waiting for, and tag nobody. Link the two with `link_work_items` (the
other Todo is `srcId`, yours is `dstId`, and `kind` is `blocks`). Then move yours to Blocked with `blockKind: "dependency"`. It goes back to
To do by itself once the other one is done.

Don't guess about money, deleting data, making something public or what the product is for.

## Work you find on the way

If this Todo would not be finished without it, it is part of this Todo. Anything else goes into one new Todo for all of it, with what you saw
and how to see it again. Look first whether there is one already.

## Hand out parts

For the Principal Developer. Read the code, write the plan and the hard choices into the Todo, then make a sub-task for
each part with `create_work_item` (`parentId` is your Todo) and give it to a colleague with `delegate_task` (`workItemId` is the sub-task).
Don't pass your own Todo's id there: that would hand over the whole Todo. Say what done means for each part. End your turn while they work. Accept a part once its QA has passed, and check that the parts work together. What you write yourself goes to
the Principal QA.

## The team's memory

`knowledge/software-team.md` is what one chat leaves for the next. Read it before you start. Add what somebody would otherwise have to find out
again, in a line or two. When a line is wrong, correct it instead of adding a second one that disagrees.
