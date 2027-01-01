/**
 * Records a change to a note's Yjs document, and undoes exactly that change later, after others have
 * edited. The document has BlockSuite's shape: a map `blocks`, each block a map of `sys:id`, `sys:flavour`,
 * `sys:children` (child ids) and `prop:*` values, with text as `Y.Text`. It may run with `gc` on: everything
 * an undo needs is in the record, and Yjs is only asked where things are.
 *
 * A change is one or more transactions by one author. Undo has two ways, and takes one of them for the whole
 * change.
 *
 * Where everything the change altered is still as it left it, exactly what was there is put back
 * (`change-put-back.ts`): every block, text, format, setting and order, and undoing that undo gives the change
 * back just as exactly. Nothing is matched or guessed, so this needs no mark. What it altered is judged one
 * thing at a time: a text, a table cell, a shape's setting, a block's prop. What others do to anything else,
 * in the same block too, is neither looked at nor touched. Still as it left it means:
 * - each thing it wrote holds the same characters, not merely the same words, formatted the same, or the same
 *   value. A character an undo, a restore or a repair copied counts as itself;
 * - a block it removed is still gone, and one it made has nothing in it but what it was given;
 * - each child it listed is still listed where it put it. Others may add, move and remove other children: a list
 *   is undone entry by entry;
 * - nobody else wrote, while the change was being made, in anything it wrote, also what it took out again before it
 *   was over: a line added and deleted leaves no trace, but what somebody else typed on it went with it;
 * - putting it all back would leave the tree sound, and nothing hanging on what goes (below).
 * Texts and lists are edited where they are, so what somebody is still typing there stays, unless the undo
 * removes what holds it.
 *
 * Otherwise the change is undone by the rules below. Others' work is never lost or changed, and where the two
 * cannot both hold, the change stays:
 *
 * Text
 * - Characters the change put in are removed wherever they are now. Characters others typed stay.
 * - Characters it took out come back after what stood before them, wherever that is now; failing that, where
 *   they were; failing that, before what stood after them; failing that, at the end of their block, or of the
 *   block it was converted to. If all of those are gone, they stay gone.
 * - Split, join, a change of kind and a restore copy characters into new ones. The record says which became
 *   which, so an undo is given the records made after it and follows them. A character the change copied
 *   comes back only if its copy is still there, so what others deleted from the copy stays deleted. The copy
 *   goes only once the original is back: if its old home is gone, the text stays where it is.
 * - Text the change took out that is in the note again, as a restore or an undo since leaves it, is not brought back a
 *   second time, and the rest goes in around it. Where one change took out the same words twice, with a restore or
 *   an undo between, only what it took last comes back. A change with any such text is not put back exactly.
 * - Text the change took out of a block and ended by putting back into it, as a split and a join do, has not
 *   moved: it is neither brought back nor taken out, and whoever moved it since keeps it where they put it.
 * - A text the change replaced with another goes back while the new one is as the change left it, in its words
 *   and its characters. Otherwise the old words go back in front, and what is there stays.
 * - Where text the change took out, or replaced, has nowhere to go back to, a run of the change's own text
 *   that could be what is left of it stays, all of it, and nothing brings any of it back a second time.
 * - Words the change took out unseen, and that were copied on since (`carried`), are not the change's own. Undoing
 *   it brings the originals back and takes the copies out; where a copy has been taken out since, the original stays
 *   out too, so a record with such copies is never put back as it was. The write that made them is kept out of
 *   history and is not undone, like a repair.
 * - Formatting and settings go back only where they are still as the change left them. One the change set
 *   more than once goes back to what it was before the change, and only from what the change left it at.
 *
 * Which text is a copy
 * - A copy is looked for only in a transaction its caller marks as one action: what one thing a person did
 *   made, and nothing else. Without the mark nothing is taken for a copy. What the gateway writes itself
 *   states what it copied.
 * - Only the shapes the editor makes are copies, each unbroken and character for character, in the places the
 *   shape needs (`change-match.ts`). Where two could be the source, or two the copy, neither is taken. A
 *   change of kind may also be two marked transactions, one straight after the other, with the same text in
 *   the same place. Nothing is guessed from likeness, and nothing else is carried between transactions.
 * - A copy that is not taken can cost an undo its exactness and never anybody's words: what others deleted
 *   from it comes back, or the change's own text stays. `back` says where that may have happened.
 * - No copy is taken where typing, or several pasted paragraphs, replace a selection that spans blocks: what
 *   was kept of the last block arrives in one piece with what is new.
 * - A mark on a transaction that holds more than one action is believed. Edits can then spell out a shape that
 *   nobody made, and the harm falls on the text written in that transaction, with one exception: if it also
 *   moves another person's words to where they read as a copy of a third text, undoing that text takes them.
 *
 * Blocks
 * - A block the change took out and put back, as the editor's own undo does, was never gone: what was done to
 *   it on the way counts, and nothing else.
 * - A block the change added is removed only if it then holds nothing: no text, no child, and every setting
 *   as the change made it. Otherwise it stays with what others put in it, set as the change left it. One that
 *   only took another's place, in a change of kind, is that block still: a text replaced in it goes back.
 * - A block the change removed comes back, unless a block with its id is there again. If its parent is gone,
 *   it goes to the nearest parent above that is left, at the end, the children of one old parent together and
 *   in the order they stood in. A parent whose kind has been changed since is not gone: its replacement is the
 *   parent.
 * - A block the change moved goes back only if it is still where the change put it. If somebody else moved or
 *   removed it, or its old parent is gone, or going back would put it inside itself, it stays. A block somebody
 *   has since changed the kind of is still that block: its replacement goes back.
 * - A restored or returned block goes after the nearest earlier sibling it had that is there, else before the
 *   nearest later one, else first or last as it was.
 * - Where the change took a block's words into a new one and then removed that, and somebody else removed the old one,
 *   the words have no home left: Enter at the start of a paragraph, another deletes the empty line above, and the
 *   paragraph is deleted. The undo cannot put it back, and says `gone`.
 * - An undo repairs the tree only if it was sound before. What was broken is repaired by the gateway once it
 *   has stayed broken (`repair.ts`).
 * - A change of kind made by putting a new block in the old one's place is turned back with the text and
 *   children the new block has now. If somebody has since changed a setting of the new block, or changed its
 *   kind again, the new kind stays.
 * - An empty block put exactly where the change takes away an empty block of another kind reads as a change of
 *   kind, because that is how the editor makes one.
 * - A removed block that others removed concurrently is brought back: the record cannot tell the two apart.
 *
 * What hangs on an added thing, whichever way it is undone. A thing the change added goes only if nothing of
 * anybody else's hangs on it; otherwise it stays and is reported as `kept` (`change-hanging.ts`):
 * - a table's row or column, while any cell of it has words in it. Empty cells, a colour and a width go with it;
 * - a shape or other block on the canvas, while a connector ends on it or a group or mind map lists it;
 * - a mind map's node, while another hangs under it;
 * - if the change took such a thing out again itself, or a text in it, with others' words there, those words come
 *   back, and the thing with them as it was when it went, but for the change's own words. A row whose words sit
 *   only in a column that has gone since stays out and is reported as `kept`, and so the other way round: nobody
 *   would see them;
 * - a shape that stays keeps the size, colour and ends the whole change left it with, as a block does its
 *   settings: the editor adds a shape with no size and gives it one when the drag ends;
 * - what a later change of the same person hung on it counts too, so undoing last first always works.
 * What already named a thing before the change put it there counts as well, so that where something was removed
 * with a connector left pointing at it, undoing that and then undoing the undo leaves it in place, as `kept`. The
 * editor makes no groups here, and takes the connectors on a shape out with it, but not those on what lies in a
 * frame that is deleted: one person alone meets this by deleting a frame with a connector from outside to a shape
 * in it, undoing that and redoing it. The shape stays, and nothing is lost.
 * A frame is the exception: it takes in what lies inside it by itself, so what goes is taken off its list, and
 * undoing that undo puts it back on.
 * Words or a connector that arrive from somebody who had not seen the undo, for a row or shape already gone, are
 * kept in the note and not seen. The gateway is to set those right. A value put back may also name a shape that
 * somebody has removed since, as a connector's end can.
 *
 * Words that can come back out of place: what was taken out goes after the character that stood before it. If
 * that character was copied elsewhere and somebody has erased it there, what stood beside is used, which can be
 * inside a word. Somebody erases "repo" from the second word of "and report report " and presses Enter before
 * the first is finished, and another erases the letter just before the gap and joins the lines: undo gives "and
 * rerepoportrt ". The block is then reported as `kept`.
 *
 * Words the document cannot keep: what somebody types into a block while another person, who has not seen it,
 * removes the block, or puts a new one in its place (a join, a paragraph made a list item or back, a list made
 * numbered). Yjs drops a removed block's content with it. A record keeps the order of the ids in each text its change
 * took out (`gone`), by which the gateway can put such words beside the copies of that text; where they were already
 * there when the change arrived, its copies are looked for without them, and it holds them whole. What cannot be
 * placed, as after a plain removal, is for the page, which still has the words, to offer back. A change of a
 * paragraph's own type (a heading, a quote) keeps the block.
 *
 * A split or a change of kind made on a block somebody else removes at the same moment reaches the document as
 * a new block with nothing taken from anywhere, so undoing it takes the new block and its copied text away:
 * the other person's removal stands.
 *
 * Not followed: text somebody else brings back with their editor's own undo is new text to this module, so
 * undoing an earlier change leaves it.
 */
import * as Y from "yjs"
import type { ChangeRecord, Left } from "./change-types.js"
import { UndoContext, wordsBack, type Walked } from "./change-context.js"
import { refuseLarge } from "./change-cost.js"
import { ChangeRecorder, type Stated, UNLIMITED } from "./change-record.js"
import { append } from "./change-values.js"
import { planPutBack, relisted, type PutBack } from "./change-put-back.js"
import { findBreaks, repairTree } from "./repair.js"
import { removeAdded, undoKindChanges, undoTree } from "./change-undo-blocks.js"
import {
  keepStranded,
  noteReformatting,
  noteReturned,
  reformatRestored,
  removeCopies,
  returnLines,
  revertFormatting,
  revertSettings,
  undoContent,
} from "./change-undo-content.js"

export { UndoTooLarge } from "./change-cost.js"
export { ChangeRecorder, NotRecorded, type Stated } from "./change-record.js"
export { findBreaks, repairOrigin, repairTree, stillBroken, type Break } from "./repair.js"
export type { ChangeRecord, Left } from "./change-types.js"

function apply(context: UndoContext): void {
  // Before anything is moved: what others have deleted is read off the note as they left it.
  noteReturned(context)
  revertFormatting(context)
  const swapped = undoKindChanges(context)
  undoTree(context, swapped)
  const settled = revertSettings(context)
  keepStranded(context)
  for (const step of [...context.record.steps].reverse()) undoContent(context, step, settled)
  reformatRestored(context)
  removeCopies(context)
  returnLines(context)
  removeAdded(context, swapped)
}

export interface Undone {
  /** The record of the undo, which can itself be undone, and belongs in `later` for any other. */
  record: ChangeRecord
  /** What could not be undone, for the page to say so. */
  left: Left[]
  /** Nobody else had touched what the change altered, and it was put back exactly as it was. */
  exact: boolean
}

/** Runs `work` in one transaction with `origin`, and answers with the record of what it did. */
function recorded(doc: Y.Doc, origin: object, stated: Stated, work: () => void): ChangeRecord {
  // What is taken back has been held to a size already, and stopping in the middle would leave part of it written.
  const recorder = new ChangeRecorder(stated, UNLIMITED)
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === origin) recorder.add(tr)
  }
  doc.on("afterTransaction", listen)
  let record: ChangeRecord | undefined
  try {
    doc.transact(work, origin)
    return (record = recorder.close())
  } finally {
    doc.off("afterTransaction", listen)
    // Only to stop it watching: closing again would answer with a copy of the record.
    if (!record) recorder.close()
  }
}

function putBack(doc: Y.Doc, plan: PutBack, origin: object): Undone {
  const stated: Stated = { copies: [], replaced: plan.replaced }
  const record = recorded(doc, origin, stated, () => plan.write(stated))
  return { record, left: [], exact: true }
}

/** The second way: by the rules above, leaving what others have done since. */
function carefully(doc: Y.Doc, context: UndoContext, origin: object): Undone {
  // A tree that is already broken may be halfway through a change of kind, which is not for an undo to judge.
  const sound = findBreaks(doc).length === 0
  // An undo knows what it copies, so nothing is read off the text it writes.
  const stated: Stated = { copies: [], replaced: context.swapped }
  const undone = recorded(doc, origin, stated, () => {
    apply(context)
    append(stated.copies, context.lasting())
  })
  if (undone.steps[0]) noteReformatting(context, undone.steps[0])
  const repaired = sound ? repairTree(doc).copies : []
  relisted(undone.before, repaired)
  const inverse = { ...undone, copies: [...undone.copies, ...repaired], returned: { ids: [], was: [] } }
  return { record: inverse, left: context.left, exact: false }
}

/** What a record says was copied. Its trace says the same. */
export type Copied = Pick<ChangeRecord, "copies" | "carried">

/** How many texts and lists hold what the change put in, by what the note has now. */
function holding(doc: Y.Doc, { steps }: ChangeRecord): number {
  const seen = new Set<unknown>()
  for (const [client, clock, length] of steps.flatMap((step) => step.puts)) {
    // A stored record is data from outside this run: no further than the note has anything.
    const end = Math.min(clock + length, Y.getState(doc.store, client))
    for (let at = clock; at < end; ) {
      const item = Y.getItem(doc.store, Y.createID(client, at))
      if (item instanceof Y.Item) seen.add(item.parent)
      at = item.id.clock + item.length
    }
  }
  return seen.size
}

/**
 * Undoes `record` in one transaction with `origin`, then repairs the tree if it was sound before. `later` is
 * every record made to the document since, oldest first: changes, undos, restores, repairs and a change still
 * being made. `earlier` is what was copied before it, by which words that are in the note again are known.
 * Must not be called from inside a transaction, or from a listener or observer of one. Throws `UndoTooLarge` for a
 * change that would take too long: mostly before anything is written, and where that only shows as it goes, part way
 * through, so `doc` is then one to throw away. Records taken back one after another share one `origin.walked`, and
 * are then held to what is gone past in all of them together.
 */
export function undoChange(
  doc: Y.Doc,
  record: ChangeRecord,
  later: readonly ChangeRecord[],
  origin: { walked?: Walked },
  earlier: readonly Copied[] = [],
): Undone {
  // While one is being told of, the undo's own would be queued behind it, and its record left empty.
  if (doc._transaction || doc._transactionCleanups.length) {
    throw new Error("A change cannot be undone from inside a transaction, or from a listener to one")
  }
  // Before the note is read, and again once it is known which way this goes.
  refuseLarge(record, later)
  const plan = planPutBack(doc, record, later)
  if (!plan) refuseLarge(record, later, false, record.before ? undefined : holding(doc, record))
  // What was taken out may be in the note again by another way, which putting back exactly would not see.
  const back = wordsBack(doc, record, later, earlier)
  if (plan && !back.standing.size && !back.twice.size) return putBack(doc, plan, origin)
  // Words already back send a change that could have been put back exactly the other way.
  if (plan) refuseLarge(record, later, false)
  return carefully(doc, new UndoContext(doc, record, later, back, origin.walked), origin)
}
