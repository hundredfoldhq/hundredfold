// A link from one person's note to another. The note holds the other's address and never its title: what is read in the
// link's place is asked of the reader's own list each time, so it follows a rename and says no more than that reader
// may know. Nothing here is the editor's, so the first drawing of a note draws its links without fetching it.

const ADDRESS = /^\/notes\/people\/([A-Za-z0-9_-]{1,128})(?:#([A-Za-z0-9_-]{1,128}))?$/

export interface LinkTarget {
  id: string
  /** The block of it the link is to, where it is to one. */
  block?: string
}

/** The note a link's address names; null for every other address. */
export function noteLinkAt(address: unknown): LinkTarget | null {
  const found = typeof address === "string" ? ADDRESS.exec(address) : null
  return found ? { id: found[1]!, ...(found[2] ? { block: found[2] } : {}) } : null
}

export const noteLinkAddress = ({ id, block }: LinkTarget): string => `/notes/people/${id}${block ? `#${block}` : ""}`

/** A link drawn by its note's title holds no words of its own: spaces alone stand where they would be. */
export const isBareLink = (words: string, address: unknown): boolean => /^ +$/.test(words) && noteLinkAt(address) !== null

/** An icon's two drawings, as the app's own icons have them. */
export interface IconPaths {
  layer?: string
  line: string
}

/** A link's address as it is copied or dragged out of a note: whole, so that it says where it leads anywhere. */
export const wholeAddress = (address: string): string => new URL(address, window.location.origin).href

/** A link that is dragged carries its address and nothing else: never the title it was read by. */
export function dragAddress(data: DataTransfer | null, address: string): void {
  if (!data) return
  data.clearData()
  for (const type of ["text/plain", "text/uri-list"]) data.setData(type, wholeAddress(address))
}

/** What a pasted address of one of the app's notes puts in a note: a link with these words, or with none of its own. */
export interface PastedLink {
  address: string
  words?: string
}

/** What a link is shown as to this reader, now. */
export interface LinkLook {
  words: string
  /** Said of it to a screen reader. */
  label: string
  /** There is no note to read behind it, or none yet known. */
  muted: boolean
  icon: IconPaths
}

/** A note that may be linked to. */
export interface NoteChoice {
  id: string
  title: string
  icon: IconPaths
}

/** What the note's screen gives for its links. */
export interface NoteLinks {
  look(id: string): LinkLook
  /** Every note the reader may open and has not deleted, the newest first. */
  choices(): NoteChoice[]
  /** The link a pasted text makes, where it is the address of one of this app's notes and nothing else. */
  pasted(text: string): PastedLink | null
  /** Opens the note in its tab, or in a pane beside this one. */
  open(target: LinkTarget, beside: boolean): void
  /** Told whenever an answer may have changed. Returns what stops the telling. */
  subscribe(listener: () => void): () => void
}

/** How a link is drawn, by the editor and by the first drawing alike. */
export const LINK_CLASSES = {
  link: "cursor-pointer select-none whitespace-normal break-words rounded-[4px] py-px pr-0.5 text-[var(--text-primary)] no-underline hover:bg-[var(--fill-tertiary)] data-[selected=true]:bg-[var(--accent-fill)]",
  muted: "!text-[var(--text-secondary)]",
  icon: "mr-1 inline-block size-[1.05em] align-[-0.16em] text-[var(--text-secondary)]",
  words: "border-b border-[color-mix(in_oklab,var(--muted)_65%,var(--surface))]",
}

/** The key, with a press, that opens a link beside the note instead of over it. */
export const wantsBeside = (event: { metaKey: boolean; ctrlKey: boolean; button: number }): boolean => event.metaKey || event.ctrlKey || event.button === 1
