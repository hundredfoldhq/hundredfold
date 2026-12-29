# Detach a chat

Agents normally stay connected: when one finishes work for another, its reply wakes the agent that asked, and every chat on a Todo gets the
Todo's news. Detaching breaks one of those connections. The chat keeps its history and carries on.

There are two kinds, and they do different things.

| | Use it when |
|---|---|
| [Detach a chat from the one that started it](#stop-a-chat-reporting-back) | An agent doesn't need to hear how the work went |
| [Take a chat off a Todo](#take-a-chat-off-a-todo) | A chat has gone stale and you want a fresh start on the Todo |

## Stop a chat reporting back

Every reply that wakes an agent uses a turn of your AI account. If an agent has handed work out and has nothing left to do with the
results, detach the work.

Right-click the chat that was started, in the sidebar or in the **Sessions** panel, and choose **Detach from parent**.

- The detached chat keeps working. Its replies no longer wake the chat above it.
- Anything it handed on further is covered too.
- The row shows **Detached** and counts the updates that were missed.
- The parent can still write to it, and it can still write to the parent on purpose.

To undo it, choose **Re-attach to parent**. Updates that were missed are not sent again.

Agents can do this themselves. Ask when you hand over the work: "Have the writer do this, and don't wait for the answer".

You can't detach work that the agent above is waiting for. If its own Todo is still open and has sub-Todos being done there, the
detach is refused, and the message names them.

## Take a chat off a Todo

An agent keeps one chat for each Todo. Every dispatch, mention and reply for that agent on that Todo goes to the same chat. If the chat has
gone off course, take it off the Todo so that the next start is a new one.

1. Open the Todo and choose the **Sessions** tab.
2. Press **Detach** beside the chat.
3. If the chat is still working, choose whether to stop it as well.
4. Press **Dispatch** to start again with a fresh chat.

After that, the detached chat:

- gets no more news from the Todo;
- can't change the Todo's status, agent or description. It can still comment;
- stays in your sidebar, with a line saying which Todo it was taken off.

The Todo keeps its status, its agent, its comments and what the chat cost.

To put the chat back, open **Detached** under the list and press **Re-attach**. This is refused if the agent has started another chat on the Todo.

## Limits

- Only you can take a chat off a Todo. Agents can detach only from work they started.
- While a chat is detached from a Todo, it can't be deleted.

## Related

- [Delegation](delegation.md)
- [The Todo page](todo-page.md)
- [Stalled work](stalled-work.md)
- For contributors: [chats and their children](internals/session-detach.md), [chats and Todos](internals/todo-session-detach.md)
