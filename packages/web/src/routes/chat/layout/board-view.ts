/*
 * Which view draws each board tab. Every tab has its own, so selecting another board tab draws another board, with its
 * own scroll and whatever else was open in it. A tab swapped for another, because its board changed, hands its view on:
 * it is the same board moved on, and what is open in it stays open. Held for the page's life, like the scroll memory.
 */
const views = new Map<string, number>()
let made = 0

export function boardViewOf(tabId: string): string {
  let view = views.get(tabId)
  if (view === undefined) views.set(tabId, (view = ++made))
  return `board-view:${view}`
}

/** `toId` is drawn by the view `fromId` was. */
export function handOnBoardView(fromId: string, toId: string): void {
  boardViewOf(fromId)
  views.set(toId, views.get(fromId)!)
}

/** The tab closed, so the next one opened for its board gets a view of its own. */
export function forgetBoardView(tabId: string): void {
  views.delete(tabId)
}
