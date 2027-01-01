/**
 * Who has a note open (specs/025-notes-canvas: contracts/gateway.md, "Who is here"), by the gateway's own knowledge: the
 * people its connections are, and an agent for 6 seconds after it saves. No page says who it is.
 */
import type { NotePresence } from "../../shared/gateway-events.js"

const AGENT_HERE_MS = 6_000

export interface Present {
  readonly noteId: string
  /** Who the connection is, the same for every connection of one person. */
  readonly who: NotePresence["who"]
  here(people: NotePresence[]): void
}

interface Open {
  pages: Set<Present>
  agents: Map<string, NotePresence & { leaves: NodeJS.Timeout }>
}

const has = (open: Open, id: string): boolean => [...open.pages].some((page) => page.who.id === id)

function people(open: Open): NotePresence[] {
  const byId = new Map([...open.pages].map((page) => [page.who.id, { who: page.who }]))
  return [...byId.values(), ...[...open.agents.values()].map(({ who, blocks }) => ({ who, ...(blocks && { blocks }) }))]
}

function tellAll(open: Open): void {
  const list = people(open)
  for (const page of open.pages) page.here(list)
}

export class Presence {
  private readonly notes = new Map<string, Open>()

  /** The one who joins is told who is here, and the others if that has changed. */
  join(page: Present): void {
    let open = this.notes.get(page.noteId)
    if (!open) this.notes.set(page.noteId, open = { pages: new Set(), agents: new Map() })
    const known = has(open, page.who.id)
    open.pages.add(page)
    if (known) page.here(people(open))
    else tellAll(open)
  }

  leave(page: Present): void {
    const open = this.notes.get(page.noteId)
    if (!open?.pages.delete(page)) return
    if (!open.pages.size) return this.forget(page.noteId, open)
    if (!has(open, page.who.id)) tellAll(open)
  }

  /** Nobody is told of a note nobody has open. */
  agent(noteId: string, name: string, blocks?: readonly string[]): void {
    const open = this.notes.get(noteId)
    if (!open) return
    const id = `agent:${name}`
    clearTimeout(open.agents.get(id)?.leaves)
    const leaves = setTimeout(() => {
      open.agents.delete(id)
      tellAll(open)
    }, AGENT_HERE_MS)
    leaves.unref()
    open.agents.set(id, { who: { id, name, kind: "agent" }, leaves, ...(blocks?.length && { blocks: [...blocks] }) })
    tellAll(open)
  }

  private forget(noteId: string, open: Open): void {
    for (const agent of open.agents.values()) clearTimeout(agent.leaves)
    this.notes.delete(noteId)
  }
}
