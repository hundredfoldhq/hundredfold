/**
 * A link to a person's note that shows the note's title is one space in the note, carrying the note's address: the
 * title is never in the text. In Markdown it is `[](/notes/people/<id> "note")`, and whatever stands between the
 * brackets of a link marked `"note"` is not read.
 */
import type { Link, Root, RootContent } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { mathFromMarkdown } from "mdast-util-math"
import { gfm } from "micromark-extension-gfm"
import { math } from "micromark-extension-math"
import { linkAddress } from "./addresses.js"
import { mapCards } from "./canvas.js"

/** One link of a text to a note. */
export interface NoteLink {
  /** The app's address for what it leads to, with its block where it names one. */
  address: string
  /** What is read between its brackets. */
  words: string
  /** Those characters as written. */
  label: string
  title: string | null
}

const wordsIn = (node: Root | RootContent): string => {
  if ("value" in node) return String(node.value)
  return "children" in node ? (node.children as RootContent[]).map(wordsIn).join("") : ""
}

const linksIn = (node: Root | RootContent): Link[] => {
  if (node.type === "link") return [node]
  return "children" in node ? (node.children as RootContent[]).flatMap(linksIn) : []
}

const isNote = (address: string): boolean => address.startsWith("/notes/")

function noteLink(markdown: string, node: Link): NoteLink | undefined {
  const address = linkAddress(node.url)
  if (address === null || !isNote(address)) return undefined
  const [first, last] = [node.children[0], node.children.at(-1)]
  const label = first ? markdown.slice(first.position!.start.offset, last!.position!.end.offset) : ""
  return { address, words: wordsIn(node), label, title: node.title ?? null }
}

/** What could name a note, and so is worth a reading of the Markdown. */
const MAY_NAME_A_NOTE = /\/notes\/|people\/|knowledge\//

type Rewrite = (link: NoteLink, inCard: boolean) => string | undefined

function inOneText(markdown: string, rewrite: (link: NoteLink) => string | undefined): string {
  if (!MAY_NAME_A_NOTE.test(markdown)) return markdown
  const root = fromMarkdown(markdown, {
    extensions: [gfm({ singleTilde: false }), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  })
  let out = ""
  let done = 0
  for (const node of linksIn(root)) {
    const link = node.position && noteLink(markdown, node)
    const written = link && rewrite(link)
    if (written === undefined) continue
    out += markdown.slice(done, node.position!.start.offset) + written
    done = node.position!.end.offset!
  }
  return done ? out + markdown.slice(done) : markdown
}

/**
 * A note's Markdown with each link to a note as `rewrite` would have it, or as it was where that answers with nothing.
 * The cards of the canvas block are read as the texts they are, and `rewrite` is told when a link is in one; a link
 * written as code is not one.
 */
export function rewriteNoteLinks(markdown: string, rewrite: Rewrite): string {
  const page = inOneText(markdown, (link) => rewrite(link, false))
  return mapCards(page, (card) => inOneText(card, (link) => rewrite(link, true)))
}

export function noteLinks(markdown: string): NoteLink[] {
  const found: NoteLink[] = []
  rewriteNoteLinks(markdown, (link) => void found.push(link))
  return found
}
