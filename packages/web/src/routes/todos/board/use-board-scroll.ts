import { useCallback, useEffect, useRef } from "react"
import type { NavigationType } from "react-router-dom"
import { ANCHOR_ATTRIBUTE, useScrollAnchor } from "@/hooks/use-scroll-anchor"
import { placeRow } from "@/lib/scroll-anchor"
import {
  type BoardScrollAnchor,
  recallBoardAnchor,
  recallBoardScroll,
  recallBoardScrollLeft,
  rememberBoardAnchor,
  rememberBoardScroll,
  rememberBoardScrollLeft,
} from "./board-route"

/** Attribute a board card is identified by; `BoardCard` stamps it. */
const BOARD_CARD_ATTRIBUTE = "data-board-card"
/** Attribute a board column carries (`BoardColumn` and the closed column stamp it). */
const BOARD_COLUMN_ATTRIBUTE = "data-board-column"

/** How long a placed card is held while the board settles around it. */
const SETTLE_HOLD_MS = 1500
/** What the reader does that ends the hold: from then on the position is theirs. */
const READER_INPUT_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const

/**
 * A board just shown again lays out with the cards it has not drawn yet at an estimated height, and
 * the estimate gives way to the real one as the reader's side of the board is drawn: the board
 * shrinks or grows under a card that was placed correctly, without a render to correct it. Put the
 * card back each time the board's content resizes, until the reader first touches it or the board
 * has settled. Returns the release.
 */
function holdPlacedRow(node: HTMLElement, anchor: BoardScrollAnchor): () => void {
  const content = node.firstElementChild
  if (!content || typeof ResizeObserver === "undefined") return () => {}
  const observer = new ResizeObserver(() => { placeRow(node, anchor.attribute, anchor.id, anchor.offset) })
  observer.observe(content)
  const release = () => {
    window.clearTimeout(timer)
    observer.disconnect()
    for (const type of READER_INPUT_EVENTS) node.removeEventListener(type, release)
  }
  const timer = window.setTimeout(release, SETTLE_HOLD_MS)
  for (const type of READER_INPUT_EVENTS) node.addEventListener(type, release, { passive: true })
  return release
}

/**
 * Where the reader is on a board, in both directions: remembered per board and
 * put back on POP, and held steady across the reflow a status change causes.
 *
 * The grouped board is columns side by side under one scroller. The anchor is a card in view and
 * is held within its column: an agent moving the card the reader is looking at to another column
 * (a dispatch) must not carry the reader to wherever that column's top is.
 *
 * Anchoring is off while a card is lifted — the drag reorders the column under
 * the pointer, and correcting for that is fighting the reader, not helping.
 *
 * The same container serves the attention inbox and the grouped board, which
 * identify their rows by different attributes. Anchoring the grouped board only
 * became safe once its cards were given a real `contain-intrinsic-size`: while
 * the estimate was `auto 160px` against a 45px card, the browser revised every
 * skipped card's height as the reader travelled, and a correction measured at a
 * commit boundary chased that phantom to an edge.
 */
export function useBoardScroll(
  key: string,
  navigationType: NavigationType,
  { dragging, attention }: { dragging: boolean; attention: boolean },
) {
  const boardScrollRef = useRef<HTMLDivElement>(null)
  const listScrollRef = useRef<HTMLDivElement>(null)
  const reanchorBoard = useScrollAnchor(
    boardScrollRef,
    !dragging,
    attention ? ANCHOR_ATTRIBUTE : BOARD_CARD_ATTRIBUTE,
    attention ? null : BOARD_COLUMN_ATTRIBUTE,
  )
  const reanchorList = useScrollAnchor(listScrollRef, !dragging)

  const onBoardScroll = useCallback(() => {
    const el = boardScrollRef.current
    if (el) {
      rememberBoardScroll(key, el.scrollTop)
      rememberBoardScrollLeft(key, el.scrollLeft)
    }
    const anchor = reanchorBoard()
    // Not while a card is lifted: no anchor is taken then, and the last one is still where they were.
    if (anchor?.id) rememberBoardAnchor(key, { attribute: anchor.attribute, id: anchor.id, offset: anchor.offset })
  }, [key, reanchorBoard])
  const onListScroll = useCallback(() => {
    const el = listScrollRef.current
    if (el) rememberBoardScroll(key, el.scrollTop)
    reanchorList()
  }, [key, reanchorList])

  useEffect(() => {
    const scrollTop = navigationType === "POP" ? recallBoardScroll(key) : 0
    let release: (() => void) | undefined
    if (boardScrollRef.current) {
      boardScrollRef.current.scrollTop = scrollTop
      // Back on a board: the card the reader was on goes where it stood, whatever the pixel offset now means.
      const anchor = navigationType === "POP" ? recallBoardAnchor(key) : null
      if (anchor && placeRow(boardScrollRef.current, anchor.attribute, anchor.id, anchor.offset)) {
        release = holdPlacedRow(boardScrollRef.current, anchor)
      }
      // On a phone the strip is the sideways scroller: back from a card, it is on the column it was on.
      boardScrollRef.current.scrollLeft = navigationType === "POP" ? recallBoardScrollLeft(key) : 0
    }
    if (listScrollRef.current) listScrollRef.current.scrollTop = scrollTop
    return release
  }, [key, navigationType])

  return { boardScrollRef, listScrollRef, onBoardScroll, onListScroll }
}
