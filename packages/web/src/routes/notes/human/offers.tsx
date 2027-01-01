// Words the person typed that are not in the note and will not get there by themselves. They are held in the page's
// memory only, so each stays until it is copied or put away.
import { Banner } from "@/components/ui/banner"
import { Button } from "@/components/ui/button"
import { raiseNotice } from "@/lib/notices"
import { copyText } from "@/platform"
import type { Offer } from "./session"

export function copyWords(words: string): void {
  void copyText(words).then((result) => {
    raiseNotice(result.status === "performed"
      ? { key: "copy", level: "success", title: "Words copied" }
      : { key: "copy", level: "error", title: "Couldn't copy the words" })
  })
}

export function NoteOffers({ offers, onDismiss }: { offers: readonly Offer[]; onDismiss(key: string): void }) {
  if (!offers.length) return null
  const all = offers.map((offer) => offer.words).join("\n")
  return (
    <Banner
      level="warning"
      data-note-offers
      title="These words are not in the note"
      action={<Button variant="secondary" size="sm" onClick={() => copyWords(all)}>Copy</Button>}
    >
      <ul className="m-0 max-h-32 list-none overflow-y-auto p-0">
        {offers.map((offer) => (
          <li key={offer.key} className="flex items-start gap-2">
            <span className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words py-1">{offer.words}</span>
            <Button variant="ghost" size="sm" onClick={() => onDismiss(offer.key)}>Dismiss</Button>
          </li>
        ))}
      </ul>
    </Banner>
  )
}
