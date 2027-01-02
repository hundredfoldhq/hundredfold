# Contract: human notes as agents see them

The four note tools and `search_knowledge` keep their names, descriptions and schemas, to the byte. What changes is what they
accept as values, and what they answer.

## Finding them

| Call | Answer |
| --- | --- |
| `list_notes {}` or `{ query: "launch" }` | as today, plus the fixed line |
| `list_notes { query: "people:" }` | the human notes this chat may read |
| `list_notes { query: "people: launch" }` | those that match |
| `search_knowledge { query: "people: launch" }` | matching human notes only, with snippets |

The fixed line, in `hint`:

> People's own notes are left out. Start the query with "people:" to list the ones you may read.

It never changes: not with the reader, not with whether any note exists. A search that finds none answers an empty list and
does not say whether something was held back. Only the `people:` form marks the chat, and only with the notes it returned.

## Reading

`read_note { path: "people/k3f9a0c2d4e6b8a1.md" }`

- `note.body` is Markdown. `note.revision` is the SHA-256 of that text. `note.locked` is there when it is locked.
- A note the chat may not read answers as one that does not exist: 404, with the words a missing agent note gets.
- The reply carries the private notice that a private Todo's does.
- What Markdown cannot say is kept in the note and left out of the text: colours, card positions, picture sizes.

## Markdown in, rich note out

An agent only ever writes Markdown. The gateway turns it into the rich note as it saves, for `create_note`, for `update_note`
with `body` or `append`, and when an agent note is copied to a person's notes. There is no converter to call and no second
format to ask for.

| Markdown | In the note |
| --- | --- |
| `#` to `######` | headings. Only when a note is made, by `create_note` or by copying an agent note, a first `#` line that repeats the title is left out. `update_note` keeps it |
| `-`, `1.`, `- [ ]`, nested | bullets, numbers and tasks that can be ticked |
| table | a table. Bold, code and links in cells are kept |
| `>` | a quote |
| fenced code | a code block in its language |
| `---` | a divider |
| bold, italic, struck, code, link | the same |
| `[words](people/<id>.md)` or `[words](knowledge/<path>.md)`, a person's note also with `#<block>` | a link with those words to that note. A read gives the link back by the file's address |
| `[](people/<id>.md)`, or a link to a person's note with the title `"note"` | a link that shows the note's title. See "Links that show a title" |
| `![text](address)` | a picture from the internet, which loads when clicked (FR-020). With the address `read_note` gave for a picture or an attached file in this note, that picture or file, and the text is its caption or name. `read_note` writes both this way, an attached file's address ending in `#file` |
| a picture with any other address, such as a file's path, or one in a table cell | the same characters, as plain text. The gateway never opens the path |
| a list, code or a table inside a quote or a list item | stays inside it where the editor can hold it. Otherwise the whole quote or item is kept as written, in a code block, and never split |
| a footnote mark, maths or a tag such as `<br>` within a sentence | the same characters, as plain text, where they were |
| the `canvas` block | cards, arrows and apps on the canvas |
| a fenced block in the language `app`, with one line that names an app | that custom app, running in the note. See "Custom apps" |
| any other block: HTML, a footnote's text, maths, front matter | kept as it was written, in a code block. Never dropped (FR-013) |

Read back, every word is there and in the same order, but not always letter for letter. Spacing between lists and a code
language's short name may differ, and a block with no rich form comes back inside a code fence. Sending back what `read_note`
gave, unchanged, changes nothing in the note. The revision always stands for the text `read_note` gave, not for the text that was sent.

## Links that show a title

The note holds one space that carries the other note's address, and never its title. A read gives it as
`[words](people/<id>.md "note")`, asked again for each linked note in the turn that marks the chat:

| The linked note | The words | Mark |
| --- | --- | --- |
| the chat may not read it, it is deleted, or it was never there | `Private note` | none |
| the chat already carries it, or a mark with it would shut out nobody who can open the chat now | its title | made, with the note read |
| the chat may read it otherwise | `Linked note` | none. Reading that note marks as usual |

Who can open the chat is the people the chat's own checks let in. Agents' chats are not counted. One read is given the
titles of at most 200 linked notes; the others it names read `Linked note`.

A link to an agents' note may also be written by its address in the app (`/notes/all/n/<path>`).

A save drops what stands between the brackets of a `"note"` link. It drops them too from a link to a person's note
with no title where the words are `Private note`, `Linked note` or the title of a note the chat already carries and may
still read, unless that link stood so in what the chat read. Any other words are the writer's, and are saved.

## Where two readings were possible

Each takes the one that loses nothing.

| Case | What happens |
| --- | --- |
| a quote of several paragraphs | a quote for each, so that each has the bar. A list or code in a quote goes under the paragraph before it, where the editor draws it below the bar |
| a quote or list item holding a table | kept whole as code. The editor holds tables in a card only; lists, code, quotes, headings, dividers, pictures and files it holds, so this is the only case |
| a picture within a sentence | the characters, so that the sentence stays whole. A picture alone on its line is a picture |
| a link with a title | the characters, so that the title's words stay. The title `"note"` on a link to a person's note is the exception |
| a bare web or email address | a link, as other Markdown readers take it |
| a line break within a paragraph | kept as a line break |
| a numbered item that is also a task | a task |
| a canvas block with more text after it | still the canvas block, when the note had one and the text holds just one, in a body or in appended text |
| a block the agent removed that somebody has written in since, captioned, or put something new under | kept with everything under it, empty lines and what the agent removed with it, and the save says so (`broughtBack`) |
| a block the agent removed that somebody has since moved something else under | removed. What was moved there takes its place |
| empty blocks, which Markdown does not show, under one the agent removed | removed with it |
| a new line | after the nearest line written before it that is still there, under what it was written under, and never at the end of the note unless that line is there. Where the line it was written under has gone, under the nearest one over that. A line somebody turned into another kind counts as still there, as what it became, while it says the same: where it stood, or, where no other line says the same, wherever it is. With no line before it, before the next one, or else first. Of two lines that say exactly the same, where somebody has turned one, it may come after either |
| a block the agent moved, whose new holder somebody has removed, or with no line left to go by | stays where it is. One written first, with nothing after it to go by, goes first |
| a block, table row or column, or card the agent reworded that somebody has removed | put back with the agent's words, and the save says so (`broughtBack`), for the answer to the agent and the page. One the agent only emptied stays removed |
| a canvas text or an arrow's label reworded after it was removed, with nothing left to draw it on | its words as a card, and said the same way |
| the words of a block that was split or has changed kind | changed where they are now only if they stand exactly so: 16 characters or more, the same in what was read once and in the note once, all the text of a block made since the read, and that block straight after the one they were split from, or of another kind than the one it replaced, wherever it stands. Otherwise the block counts as removed, which at worst leaves words twice |
| one of several blocks that say the same, rewritten | the one that stood there |
| a block rewritten from end to end | the same block, when it is the only one of its kind that could be it, so that what is being typed in it stays. It goes where a new line written there would. Where somebody has taken the old one out or turned it, and the new words are not in its place, they are only new. In code that somebody made of it, formatting and links are written out as Markdown |
| words changed by the agent | replaced a whole word at a time, so that what somebody is still typing lands beside a new word and not inside it |
| a caption or file name changed by both | both changes, as in running text |
| an arrow labelled by both | both labels |
| a table row with more cells than the header, often from a pipe nobody escaped | the table is widened. No cell is dropped |
| a reference definition | left out only where a link or picture carries its address. Of two of one name the first counts, and the other is kept as code |
| a link with no words | the characters, so that the address stays. One to a person's note shows that note's title |
| a link to one of the note's own files | `[name](address)` is always a link, on a line of its own too. A file is written as `![name](address#file)`: the `#file` says it is a file and not a picture, where one source is both. A server never sees it. A link may have it or not. A file's line written without it is plain text, and the file stays |
| a file or picture of this note whose line the agent removed, its address (without `#file`) still anywhere in what was sent | stays, and the save says so (`broughtBack`), unless another picture or file block of the same source stands in the note once the save is done. So one can be moved between the page and a card, one of two copies removed, and a file removed while a picture of the same source stays. A link does not count as another one |
| a file or picture of this note the agent removed, its address nowhere in what was sent | taken out |
| a picture from the internet whose line the agent removed or gave another address | taken out like any other line: nothing is stored for it |
| a table found under a list item or a quote, where the editor puts none | written after it |
| the note's blocks do not form a tree just then, after two changes that did not fit | neither read nor saved by this module, and nothing changes. It does not repair: the gateway does, and answers `busy` meanwhile |
| words that look like a task box or a picture | written escaped, so they read back as words |
| a card the agent removed that somebody has moved something into or captioned something in, or that holds the last block of a file of this note whose address is still sent | kept |
| somebody moved the line a block was written after | a new block follows it there. One that was there already does not, and goes by a line nobody has moved. A line moved once the one it hung under was gone cannot be told from one left behind, and counts as not moved |
| an arrow to a card the agent removed | removed, unless somebody has written on it since |

Words that are still on their way from a page when the agent's save removes their block, or makes it again as another kind,
are not placed by the save. That is T026 and T031.

## Custom apps

````text
```app
meal-prep
```
````

- The line is the app's id, as `hundredfold app list` gives it. A page inside the app comes after it, as in
  `meal-prep/freezer`. With ` panel` at the end, the app's sidebar panel is shown in place of its page.
- To add one, add the block. To move it, move the block: within the page, or within one card, it is the same app in the
  same size. Moved between the page and a card, or from card to card, it is a new block, as wide as the note. To remove it,
  take the block out. To open it at another page, change the line.
- Its size is left out of the text, as a picture's is, and kept in the note. A new one is as wide as the note.
- An app at any page but its first waits for the reader to press Start, and the reader sees which page it is.
- Whether there is such an app is not checked. If there is none, the reader sees that.
- Nothing of what the app shows is in the text. To read or use an app, use its own commands (`hundredfold app <id> help`).

| Case | What happens |
| --- | --- |
| a line that is not written in this way: a web address, a name with spaces, `..`, a `?`, two lines, no line | stays code, as it was written |
| the block inside a quote or a list item | the app, inside it, as a picture would be |
| somebody's code in a language they called `app`, whose text could be such a line | written with the language `app code`, so that it is read back as code |
| two blocks for the same app, one removed or moved | told apart by the page they open at, then by where they stand |
| the agent changes the line to another app | a new app in its place, and the old one is removed |

## The canvas block

If the note has cards of its own, the body ends with one block. The page itself is the card `page`.

````text
```canvas
card a7: Ask three customers first
card b2: Price\nKeep the old plan for a year
arrow page -> a7
arrow a7 -> b2: if they say yes
```
````

- `card <name>: <text>` is one line. `\n` is a line break and `\\` a backslash. The text is Markdown.
- To add a card, add a line with a new name of letters and digits. The gateway places it beside what it is connected to,
  or in the first free space, and answers with its lasting name.
- `arrow <from> -> <to>`, with `: <label>` if it has one.
- `app <name>: meal-prep/freezer` is a custom app standing straight on the canvas, with the same line after its name as in "Custom apps". A new
  one is placed as a card is. Arrows can name it. A line that names another app or page changes that one: it keeps its name,
  place, size and arrows.
- Changing a card's text changes the card. Removing a line removes that card, app or arrow.
- A body with no `canvas` block at all leaves the canvas as it is.
- A line it cannot read refuses the whole save with that line's number, and nothing changes.
- So does an `app` line with the name of a card or a text, and a `card` line with the name of an app.
- Shapes, frames and pen strokes that hold text are listed as `text <name>: ...`, and can be reworded. So is the label of an
  arrow with a loose end.
- Cards and texts come in the order a reader sees them, row by row from the top and along a row from the left, then the
  arrows. So moving one can change the text, and its revision, with no word changed.
- A note has one canvas block. A second one with a card, app, text or arrow line in it refuses the save, whether or not its other
  lines can be read. A `canvas` code sample the page already held stays code, as does one inside a list item or a quote, and
  so does one followed by an empty block. Anywhere else, a longer fence around it keeps it as code.

## Changing

`update_note { path, expectedRevision, title?, body? | append? }`

The gateway compares `body` with the text that `expectedRevision` stands for, and merges only the difference. `append` adds
at the end of the page, before the canvas block. A `canvas` block in the appended text only adds: its cards and arrows join
the ones there, and nothing is removed. Its arrows may name cards already there. A `card` or `app` line with a name already there
refuses the save, as a line that cannot be read does: to change a card or an app, send `body`. So does a `text` line. An arrow that is
already there is left as one.

| Case | Answer |
| --- | --- |
| merged | 200 with the note as it is now and its new revision. Others' changes are in it. It says what was kept or put back (`broughtBack`) and which files and pictures went (`removed`): those whose source now stands in no block, so not one only moved, or one of two copies |
| the revision is no longer held | 409, "read the note again", nothing changed |
| locked | 403, "its owner has locked this note" |
| this agent was stopped in this note | 403, saying so |
| more than 30 saves in a minute | 429, with when to try again |
| may read but not change | 403 |
| the save adds more than one save may, counting what was not in the text read: 2,000 lines, 5,000 table cells, 200 lines of the canvas block or 10,000 formatting marks, each a share of one save and the shares coming to no more than one; or more than 100 KB. A table counts as its rows times its widest row; a line with a pipe that is in no table counts by its cells too | 413, nothing changed: send it in parts with `append`, and not the same again. The same for a new note's body |
| what is written would stand deeper, one block under another, than a note's blocks go | 413, nothing changed, and not the same again: write it with less standing under one another |
| `body` changes so much at once that the blocks, rows or columns read cannot be told apart from those sent (about 500 reworded paragraphs or table rows) | 413, nothing changed: change less at a time, and not the same again |
| a save the notes helper could not make within its limits, or that the note can grow no further for | 413, nothing changed, and not the same again: with `append` or a new note, send smaller parts; with `body`, change less of the text at a time, and keep `append` for text that is new |
| the same, with `body`, into a long note (over 1,000 lines, 100 KB, 400 lines of the canvas block or 5,000 table cells) | 413, nothing changed, and not to be sent again. It says text added with `append` may still be taken unless the note is full, and to tell the person what could not be changed |
| the same, with anything else, into a long note | 413, nothing changed, and not to be sent again |
| a save stopped by something else, the helper being busy or ended from outside | 503, try again |

Not built: changing one passage of a note without sending the whole of it. That is what would let an agent change a note too
long to be saved whole; until then such a note can be added to.

## Making one

`create_note { title, body?, folder: "people:" }` makes a human note for the person the chat acts for with full access. For
anybody else it is refused: "This chat acts for nobody, so it cannot make a person's note. Every owner and agent can read an
agent note." Without that folder it makes an agent note, as today. `people:` cannot be a real folder's name on Windows; a real one elsewhere can still be written to by its files.

## Never for an agent

Sharing, locking, unlocking, deleting, restoring a deleted note, and opening or closing one. No tool offers them, and the
routes refuse them (FR-036).

## Taught by

The shipped `notes` skill, whose new text is in [notes-skill.md](notes-skill.md), and the replies above.
