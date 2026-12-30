import { waitFor } from "@testing-library/react"
/** What the mounted `<Notices />` is showing, read back by its titles, oldest first. */
export const noticeTitles = (): string[] =>
  [...document.querySelectorAll("[data-notice]")].map((card) => card.querySelector("p")?.textContent ?? "")

export const latestNotice = (): string | undefined => noticeTitles().at(-1)

/** The latest title, once there is one. */
export const findNotice = (): Promise<string> =>
  waitFor(() => {
    const title = latestNotice()
    if (title === undefined) throw new Error("no notice yet")
    return title
  })
