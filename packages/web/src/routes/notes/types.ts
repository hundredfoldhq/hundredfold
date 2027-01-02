export interface NoteSummary {
  path: string
  title: string
  preview: string
  folder: string
  updatedAt: string
  revision: string
  /** On a search's result: the words round the match. */
  found?: { snippet?: string }
}
export interface NoteDocument extends NoteSummary {
  body: string
  /** This reader may copy it into their own notes. */
  copy?: true
}

export interface NoteFolder {
  path: string
  name: string
  count: number
}

export interface NotesListResponse {
  notes: NoteSummary[]
  folders: NoteFolder[]
}

export interface NoteDocumentResponse {
  note: NoteDocument
}

export interface CreateNoteInput {
  title: string
  body?: string
  folder?: string
}

export interface UpdateNoteInput {
  path: string
  expectedRevision: string
  title?: string
  body?: string
  append?: string
}

/** A person's note as `GET /api/human-notes` lists it: the reader's own, or one shared with them. */
export interface HumanNote {
  id: string
  title: string
  /** The owner's folder, "" at the top. */
  folder: string
  updatedAt: string
  /** The first lines. */
  preview: string
  hasCanvas: boolean
  /** What the reader may do. */
  role: "owner" | "editor" | "viewer"
  /** Whose it is, for a note shared with the reader. */
  owner?: { id: string; name: string }
  locked?: boolean
  /** The company's agents cannot read it. */
  closedToAgents?: boolean
  /** Set on the owner's own note while it sits in Deleted. */
  deletedAt?: string | null
}
