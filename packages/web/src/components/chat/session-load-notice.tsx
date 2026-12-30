import { Banner } from "@/components/ui/banner"
/**
 * Says so when a conversation could not be fetched, instead of leaving a blank
 * transcript that reads as "this chat has no history". It sits above the
 * transcript (not in its footer, which turns off virtualization) and goes away
 * the moment a load succeeds. The hook retries by itself; the button only
 * brings the next attempt forward. It makes no claim about the history: the
 * client cannot know it is saved, only that this fetch failed.
 */
export function SessionLoadNotice({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <Banner
      level="error"
      data-testid="session-load-notice"
      className="shrink-0 rounded-none py-2"
      action={<button type="button" onClick={onRetry} className="underline underline-offset-2">Retry now</button>}
    >
      {retrying
        ? "Couldn't refresh this conversation. Retrying."
        : "Couldn't load this conversation."}
    </Banner>
  )
}
