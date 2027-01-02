/** Said where a page of Notes would be, while Notes is switched off on the gateway (FR-026). */
export function NotesOff() {
  return (
    <div role="status" className="flex flex-1 items-center justify-center p-8 text-center text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
      Notes are turned off.
    </div>
  )
}
