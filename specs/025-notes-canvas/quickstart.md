# Quickstart: proving it works

Use a throwaway instance with its own home and port. Never the instance you work with.

1. **Upgrade** (SC-004). Copy an instance home that has notes. Record a checksum of every file in `knowledge/`, start the new
   version on the copy, and compare.
2. **Write** (SC-001). Make a note with a heading, a checklist and a picture, with no Markdown. Restart the gateway. Find the
   note by a word in it.
3. **Together** (SC-002, SC-003). Open it in two browsers. Type in one while an agent runs `read_note` and `update_note` on
   the same paragraph. Both browsers end the same, with everyone's words. Undo the agent's change.
   `scripts/verify-notes-page.sh together.spec.ts` drives this, except that its agent adds a line of its own while both
   type. To time an agent's saves, on a quiet machine:
   `HUNDREDFOLD_VERIFY_MEASURE=1 scripts/verify-notes-page.sh together.spec.ts -g SC-002`. It says the load it ran under.
4. **Canvas**. Have an agent add two cards and an arrow. They appear. Go back: the page reads as before, and ends with a row
   that names the cards.
5. **Kinds** (SC-011). Try each filter, with the overview open. Open one note of each kind. Ask an agent, in a new chat, for "a
   page in my notes" with a table and tasks: it finds the way from the skill alone, and the page has both.
6. **Tabs** (FR-043). Open three notes, drag one beside a chat, and reload: the same tabs, in the same places, with the
   sidebar's icons. Take back access to one from its owner's app: its tab says it is not available, and not its title.
7. **Private** (SC-009). With a second owner account and a board member: neither finds the note by list, search, link, id,
   picture address or the chat that read it. Share it to read, then to edit, then take it back with the page open.
8. **Who is behind it** (FR-031). Have the member comment on a Todo. An agent on that Todo cannot reach the operator's note,
   and the Todo says so. On a Todo only the operator wrote, it can. Then have the
   member describe that Todo's project: it cannot.
9. **Old jobs**. A cron job from before the upgrade cannot reach a note until the operator takes it on. Change its
   prompt in the file: it cannot again.
10. **Nothing calls out** (SC-006). Record the browser's requests through all of the above.
11. **Speed** (SC-005). Compare the start-up download with `main`, and time a note's first text on a cold cache.
