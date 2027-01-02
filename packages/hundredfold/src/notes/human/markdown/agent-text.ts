/**
 * The links to notes in the Markdown an agent reads and sends, as far as the text alone says. It takes a reading of the
 * whole Markdown, so it is the notes helper's work. Which titles a chat may be given is the gateway's to say
 * (`link-titles.ts`): it hands that over as data, and puts the words where this leaves room for them.
 */
import { NOTE_MARK, noteFile, personNoteAt } from "./addresses.js"
import { noteLinks, rewriteNoteLinks, type NoteLink } from "./note-links.js"
import { destination } from "./write-inline.js"

/** What is said of a note the chat may not read, and of one whose title it is not given. */
export const PRIVATE_NOTE = "Private note"
export const LINKED_NOTE = "Linked note"

/** Everything Markdown could read as more than itself between a link's brackets. */
const label = (title: string): string => title.replace(/[\\`*_~$&[\]<>|]/g, "\\$&")

/** A link that shows a note's title, as an agent is given it. */
export const chipAs = (words: string, address: string): string =>
  `[${label(words)}](${destination(noteFile(address))} "${NOTE_MARK}")`

/** The same link in a note's export: an ordinary link with those words. */
export const linkWith = (words: string, address: string): string => `[${label(words)}](${destination(address)})`

/** A note's Markdown but for the words of the links that show a title, which the gateway puts there. */
export interface UntitledText {
  /** What is before the first of them, between each and the next, and after the last. */
  parts: string[]
  chips: { address: string; inCard: boolean }[]
}

/** A character of the private use area the text does not have. */
const unused = (text: string, from: number): string => {
  let code = from
  while (text.includes(String.fromCharCode(code))) code++
  return String.fromCharCode(code)
}

/** Leaves room at each link that shows a title, and writes every other link to a note as `other` would have it. */
function untitled(markdown: string, other: (link: NoteLink) => string | undefined): UntitledText {
  const [opens, closes] = [unused(markdown, 0xe000), unused(markdown, 0xf000)]
  const found: UntitledText["chips"] = []
  const marked = rewriteNoteLinks(markdown, (link, inCard) => {
    // Only a link that shows a title is given one: words somebody wrote are theirs, and stay.
    if (personNoteAt(link.address) !== undefined && link.title === NOTE_MARK) {
      return `${opens}${found.push({ address: link.address, inCard }) - 1}${closes}`
    }
    return other(link)
  })
  const pieces = marked.split(new RegExp(`${opens}(\\d+)${closes}`))
  return {
    parts: pieces.filter((_, at) => at % 2 === 0),
    chips: pieces.filter((_, at) => at % 2 === 1).map((number) => found[Number(number)]!),
  }
}

/** For an agent, which knows a note by its file. */
export const agentText = (markdown: string): UntitledText => untitled(markdown, (link) =>
  link.title === null ? `[${link.label}](${destination(noteFile(link.address))})` : undefined)

/** For a note's export, whose links keep the app's addresses. */
export const exportText = (markdown: string): UntitledText => untitled(markdown, () => undefined)

const key = (link: NoteLink): string => JSON.stringify([link.address, link.words])

/**
 * What an agent sent, as the note is to read it: the words of a link that shows a title are dropped, and so are words
 * the gateway itself gave, or a title in `titles`, which is of the notes the chat carries and may still read. A link
 * that stands in what the chat read is left with the words it has, so that a line sent back unchanged changes nothing.
 */
export function sentText(sent: string, was: string, titles: Readonly<Record<string, string>>): string {
  const held = new Set(noteLinks(was).map(key))
  const gateways = (noteId: string, words: string): boolean => words === PRIVATE_NOTE || words === LINKED_NOTE
    || (Object.hasOwn(titles, noteId) && words === titles[noteId])
  return rewriteNoteLinks(sent, (link) => {
    const noteId = personNoteAt(link.address)
    if (noteId !== undefined) {
      const chip = `[](${destination(link.address)} "${NOTE_MARK}")`
      if (link.title === NOTE_MARK) return chip
      // `label` and not `words`: a picture between the brackets has no words, and is not to be lost.
      if (link.title === null && (link.label === "" || (!held.has(key(link)) && gateways(noteId, link.words)))) return chip
    }
    return link.title === null ? `[${link.label}](${destination(link.address)})` : undefined
  })
}
