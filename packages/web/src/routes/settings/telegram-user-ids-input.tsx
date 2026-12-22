import { DraftInput, EMPTY_ALLOW_LIST, listText, parseList } from "./draft-input"

/** The IDs in `text`, or null when it holds something that is not one. */
function parse(text: string): number[] | null {
  if (text === "") return []
  const entries = parseList(text)
  const isId = (entry: string) => /^[1-9]\d*$/.test(entry) && Number.isSafeInteger(Number(entry))
  return entries.length > 0 && entries.every(isId) ? entries.map(Number) : null
}

/**
 * A Telegram allow list. It saves only a list of IDs: an empty list lets anyone message the bot, so words that are not
 * IDs must not turn into one. Emptying the field is the way to say anyone may.
 */
export function TelegramUserIdsInput({ value, onCommit }: { value: number[] | string | undefined; onCommit: (ids: number[]) => void }) {
  return (
    <DraftInput
      value={listText(value)}
      refusal={(text) => (parse(text) === null ? "Not saved: user IDs are numbers, separated by commas." : null)}
      onCommit={(text) => onCommit(parse(text)!)}
      placeholder="Telegram user IDs, comma-separated (optional)"
      emptyNote={EMPTY_ALLOW_LIST.anyone}
    />
  )
}
