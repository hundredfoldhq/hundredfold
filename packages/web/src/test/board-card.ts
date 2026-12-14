/** The control that opens a board card: the card's title, the one focus stop the card has, stretched over the whole card.
 *  A card is a plain container, so a press, a focus or a key on "the card" in a test goes to this. */
export function titleOf(card: HTMLElement): HTMLElement {
  const control = card.querySelector<HTMLElement>("[data-board-card-open]")
  if (!control) throw new Error(`board card ${card.dataset.boardCard ?? ""} has no title control`)
  return control
}
