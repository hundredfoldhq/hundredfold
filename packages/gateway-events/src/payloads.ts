/**
 * The shapes that travel over the gateway → browser wire. Types only, no
 * behaviour: index.ts owns the event protocol that carries them and the
 * runtime that decodes it.
 *
 * A shape lives here rather than on either side because both sides must agree
 * on it. Declaring it twice is how a gateway and a browser drift apart.
 */

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[]
export interface JsonObject { [key: string]: JsonValue }

export interface MessageMediaWire {
  type: "image" | "audio" | "video" | "file"
  url: string
  name?: string
  mimeType?: string
  size?: number
}

/** A block-start or daily-plan notification (FR-037), told only to the sockets of the calendar's owner (`kind: "notice"`). */
export interface CalendarNotice {
  kind: string
  title: string
  body: string
  /** What the notice is for, so one told twice is shown once. */
  key: string
  at: string
}

export type CompanyChangedEvent =
  | {
    entity: "todo"; action: string; id: string; sessionId?: string
    /** Absent only on a `removed` frame, which tells a board member that a Todo left what they can read and names nothing else. */
    version?: number
    /** The Todo's row. An operator socket is not sent it when the row's own department is a private board its reader is not on. */
    value?: JsonObject
    /** The department the Todo's board was before a write that moved it (a department change, an assignment that derived one, a reparent). A board member's feed uses it to say a card left their board.
     *  An operator socket is not sent it when that board is private and the socket's reader is not on it. */
    fromDepartment?: string | null
    /** The root the Todo was under before a reparent. A board member's feed uses it. Withheld along with `fromDepartment`. */
    fromRootId?: string
  }
  /** A sprint changed: created, renamed, started, completed or deleted, or a
   *  Todo moved in or out of it. Rows embed their sprint, so a listener refetches
   *  Todo lists and details rather than patching one row. `id` is the sprint's,
   *  or the Todo's for a move. */
  | { entity: "sprint"; action: string; id: string }
  /** A department's definition (its `department.yaml` and the scope it carries) was
   *  loaded, changed or refused. A listener refetches the department list. `id` is
   *  the department's slug. A socket whose reader is not on the department's private
   *  board is sent `action: "changed"` with an empty `id`, which names none. An owner's
   *  own sockets are sent the same when they are put on a board, given another role on
   *  it or taken off it, or when another person's grant or account, or a change of
   *  which account is the operator's, changes which private boards they read or own. */
  | { entity: "department"; action: string; id: string }
  /** A department's project was created, renamed, archived or brought back. A listener refetches projects and Todo
   *  lists, which name them. It carries the project's id and department and never its name. */
  | { entity: "project"; action: string; id: string; department: string }
  /** One committed calendar change set: whose calendar, and what kind of thing changed. It names nothing on it. */
  | { entity: "calendar"; owner: string; kind: string; notice?: CalendarNotice }
  /** A memory entry changed in a store the listener may read. It names the entry and that store, and never its text.
   *  A move is one frame for each store, neither naming the other. A change to many entries at once is one frame
   *  for each store with no id. */
  | { entity: "memory"; action: string; id: string | null; store: string }
  /** Sent only to a board member's own sockets: which boards they hold, or as what, has changed. It names no board,
   *  so a listener reads its boards again and drops what it may no longer see. */
  | { entity: "access" }
