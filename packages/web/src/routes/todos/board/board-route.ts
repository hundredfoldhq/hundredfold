import type { RowAnchor } from "@/lib/scroll-anchor"

// Todos v2 board routing (slice 6, design-doc §1 + implementation notes).
// Pure helpers: the /todos/b/:board param ⇄ BoardId mapping and the per-board
// scroll cache the board restores on POP/breadcrumb return. No React in here.

/** The board kinds. All but the last are the ones the switcher serves (design-doc §1.1) and the URL can name.
 *  Several departments or several projects are filters on a board, never a kind of their own.
 *  A subtree is one Todo's sub-Todos as a board: only a location that holds it in memory or in a tab's own
 *  state can ask for it, so `parseBoardParam` never produces one and no route addresses it. */
export type BoardId =
  | { kind: "attention" }
  | { kind: "everything" }
  | { kind: "department"; slug: string }
  | { kind: "project"; ref: string }
  | { kind: "subtree"; rootId: string; depth: SubBoardDepth }

/** `children`: the Todo's direct sub-Todos, each carrying its own tray. `all`: every level, flattened. */
export type SubBoardDepth = "children" | "all"

export const DEFAULT_BOARD_PATH = "/todos/b/everything"

const EVERYTHING: ReadonlySet<string> = new Set(["", "home", "my", "everything"])

/** The names a department's own link and tab can hold. */
const LINKABLE = /^[a-z0-9][a-z0-9._-]*$/i

/** Parse the :board route param. Unknown/empty values fall back to Everything
 *  rather than erroring — a stale department link should land somewhere sane,
 *  not on a dead page. `home` and `my` name boards that no longer exist; they
 *  fall through to Everything too, so every link and bookmark written before
 *  the Home board was removed keeps working.
 *
 *  A segment with a colon is a project's (a department slug holds none). It never
 *  falls back to Everything: one that names nothing says so on its own page.
 *  `known` holds the slugs and refs there are, so an exact match is taken before
 *  the lower-cased one. */
export function parseBoardParam(param: string | undefined | null, known?: ReadonlySet<string>): BoardId {
  const exact = (param ?? "").trim()
  const value = exact.toLowerCase()
  if (EVERYTHING.has(value)) return { kind: "everything" }
  if (value === "attention") return { kind: "attention" }
  const name = known?.has(exact) ? exact : value
  if (name.includes(":")) return { kind: "project", ref: name }
  if (!LINKABLE.test(name)) return { kind: "everything" }
  return { kind: "department", slug: name }
}

/** A department's board. One whose name a link cannot hold (a space, a colon) has none: it is reached through Everything. */
export const departmentBoard = (slug: string): BoardId => (LINKABLE.test(slug) ? { kind: "department", slug } : { kind: "everything" })

/** The canonical key a BoardId serializes to: the URL for the route boards, and the cache keys, scroll memory and
 *  optimistic-move tag of every board. A subtree's key can never be a department slug (it holds a colon). */
export function boardKey(id: BoardId): string {
  if (id.kind === "department") return id.slug
  if (id.kind === "project") return id.ref
  if (id.kind === "subtree") return `sub:${id.rootId}:${id.depth}`
  return id.kind
}

/** The root Todo of a sub-board key (`fromBoard` on a card's route state), or null for any other key. */
export function subBoardRootOf(key: string | undefined): string | null {
  const match = /^sub:([A-Za-z0-9]+-[1-9][0-9]*):(?:children|all)$/.exec(key ?? "")
  return match ? match[1] : null
}

/** The route of a board. A subtree has none: asking for it lands on the default board. */
export function boardPath(id: BoardId): string {
  if (id.kind === "subtree") return DEFAULT_BOARD_PATH
  // The colon of a ref may stand in a path as it is, and reads better that way.
  return `/todos/b/${encodeURIComponent(boardKey(id)).replaceAll("%3A", ":")}`
}

export function isSameBoard(a: BoardId, b: BoardId): boolean {
  return boardKey(a) === boardKey(b)
}

// ── Per-board scroll cache (design-doc implementation notes) ────────────────
// Module-level so it survives route unmounts within one app session; POP or a
// breadcrumb return restores the exact scrollTop, a fresh PUSH starts at 0.
const scrollByBoard = new Map<string, number>()

export function rememberBoardScroll(key: string, top: number): void {
  if (!Number.isFinite(top) || top < 0) return
  scrollByBoard.set(key, top)
}

// The phone's strip scrolls sideways, so the column the reader was on is remembered too.
const scrollLeftByBoard = new Map<string, number>()

export function rememberBoardScrollLeft(key: string, left: number): void {
  if (!Number.isFinite(left) || left < 0) return
  scrollLeftByBoard.set(key, left)
}

export function recallBoardScrollLeft(key: string): number {
  return scrollLeftByBoard.get(key) ?? 0
}

export function recallBoardScroll(key: string): number {
  return scrollByBoard.get(key) ?? 0
}

// The card the reader was on, where it stood, and its column and neighbours (a card that moved to
// another column while the board was out of view is not followed). Layout settles after a board is
// shown again (cards are sized by estimate until they are measured), so the pixel offset alone can land
// on another card.
export type BoardScrollAnchor = RowAnchor
const anchorByBoard = new Map<string, BoardScrollAnchor>()

export function rememberBoardAnchor(key: string, anchor: BoardScrollAnchor | null): void {
  if (anchor && Number.isFinite(anchor.offset)) anchorByBoard.set(key, anchor)
  else anchorByBoard.delete(key)
}

export function recallBoardAnchor(key: string): BoardScrollAnchor | null {
  return anchorByBoard.get(key) ?? null
}

/** Test-only: reset the module cache between cases. */
export function clearBoardScrollCache(): void {
  scrollByBoard.clear()
  scrollLeftByBoard.clear()
  anchorByBoard.clear()
}
