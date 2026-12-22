---
name: software-team-review
description: Ask for or carry out a review of a code change in the software team. Use it when a change is ready to be checked, or when a colleague asks you to check one.
---

# Review in the software team

Every change is reviewed before the operator sees it. The author keeps the Todo from start to finish.

## Who reviews

| Who wrote it | Who reviews it |
|---|---|
| Junior Developer or Senior Developer | Code Reviewer |
| Principal Developer | Principal Reviewer |
| Anyone, when it touches security, stored data or releases | Principal Reviewer |

A reviewer never runs on a lighter model than the author. If you change somebody's model, check that this still holds.

## Ask for a review

1. Finish first. Run it yourself.
2. Start a chat with the reviewer using `spawn_session`. Do not use `delegate_task`: that gives them the Todo.
3. Tell them:
   - what was asked, and the Todo's id;
   - where the change is: the folder, the branch and the commit;
   - how to run it, and what you saw when you did;
   - what worries you.
4. End your turn. Their answer wakes you.
5. Fix what they found, then go back to **the same chat** with `send_to_session`. Say what changed. They already know the rest.
6. After a pass, move the Todo to review. In the note, name the reviewer and the commit they passed.

After two rounds of the same problem, stop. Take it to the Principal Developer.

## Carry out a review

1. Read the request before the change.
2. Read the whole change.
3. Run it. Do what a user would do, then try to break it.
4. Answer in this shape:

```text
Pass, or Changes needed (commit abc1234)

1. What goes wrong, where, and how to see it
2. ...

I ran: the command, and its result
I did not check: ...
```

Report only what you can show. Mark matters of taste as suggestions. Don't edit the change, and don't move the Todo.
