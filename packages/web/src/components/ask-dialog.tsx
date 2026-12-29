import { useLayoutEffect, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { markAskDrawn, usePendingAsk, type AskRequest } from "@/lib/ask"

function Field({ request, value, onChange }: { request: AskRequest; value: string; onChange: (value: string) => void }) {
  if (!request.field) return null
  if (request.field.readOnly) {
    return <Textarea aria-label={request.title} readOnly autoFocus rows={8} value={value} onFocus={(e) => e.currentTarget.select()} />
  }
  return <Input aria-label={request.title} autoFocus value={value} onFocus={(e) => e.currentTarget.select()} onChange={(e) => onChange(e.target.value)} />
}

function AskForm({ request }: { request: AskRequest }) {
  const [value, setValue] = useState(request.field?.value ?? "")
  const readOnly = request.field?.readOnly === true
  useLayoutEffect(() => markAskDrawn(request.id), [request.id])
  const blank = request.field !== undefined && !readOnly && value.trim() === ""
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!blank) request.settle(true, value)
  }
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <DialogTitle className="break-words leading-snug">{request.title}</DialogTitle>
      <Field request={request} value={value} onChange={setValue} />
      <div className="flex justify-end gap-2">
        {readOnly ? null : (
          <Button type="button" variant="ghost" size="sm" onClick={() => request.settle(false)}>
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" variant={request.destructive ? "destructive" : "default"} autoFocus={!request.field} disabled={blank}>
          {request.action}
        </Button>
      </div>
    </form>
  )
}

/** The box for `lib/ask.ts`'s questions. `AskHost` loads it. */
export default function AskDialog() {
  const request = usePendingAsk()
  // While the dialog fades out the request is already gone, so it goes on showing the last one asked.
  const [asked, setAsked] = useState(request)
  if (request && request !== asked) setAsked(request)
  const shown = request ?? asked
  return (
    <Dialog open={!!request} onOpenChange={(next) => { if (!next) request?.settle(false) }}>
      <DialogContent
        className="border-0 sm:max-w-[420px]"
        overlayClassName="bg-[var(--scrim)]"
        showCloseButton={false}
        role="alertdialog"
        dismissable={false}
        // An Escape that ends an input method's composition is not a Cancel.
        onEscapeKeyDown={(event) => { if (event.isComposing) event.preventDefault() }}
        data-testid="ask-dialog"
      >
        {shown ? <AskForm key={shown.id} request={shown} /> : null}
      </DialogContent>
    </Dialog>
  )
}
