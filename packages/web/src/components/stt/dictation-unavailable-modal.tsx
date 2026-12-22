import { useState } from "react"
import { api } from "@/lib/api"
import type { DictationProblem } from "@/hooks/use-stt"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

/**
 * Shown when a dictation mic (Notes) is tapped while voice mode's speech engine is off or
 * not ready. Dictation has no engine of its own: it runs on the one voice mode is set up with. Where that
 * engine only needs installing, the dialog starts the same install the voice button in a chat does.
 * A transient notice, so it is the app's dialog.
 */

interface DictationUnavailableModalProps {
  open: boolean
  problem: DictationProblem | null
  onClose: () => void
}

type Install = "idle" | "asking" | "started" | "failed"

const STARTED = "Installing local speech. Tap the mic again once it has finished."
const FAILED = "The install could not be started. Try again."

export function DictationUnavailableModal({ open, problem, onClose }: DictationUnavailableModalProps) {
  const [install, setInstall] = useState<Install>("idle")
  const close = () => {
    setInstall("idle")
    onClose()
  }
  const start = () => {
    setInstall("asking")
    api.installVoice().then(() => setInstall("started"), () => setInstall("failed"))
  }
  const installable = (problem?.fix === "install" || problem?.fix === "retry") && install !== "started"
  const described = install === "started" ? STARTED : problem?.reason ?? "Dictation uses voice mode's speech engine."
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent showCloseButton={false} className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{problem?.fix === "voiceOff" ? "Dictation needs voice mode" : "Dictation isn't ready"}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{described}</DialogDescription>
        </DialogHeader>
        {install === "failed" && <p role="alert" className="text-[length:var(--text-footnote)] text-[var(--system-red)]">{FAILED}</p>}
        <DialogFooter>
          <Button variant={installable ? "secondary" : "default"} onClick={close}>
            Close
          </Button>
          {installable && (
            <Button disabled={install === "asking"} onClick={start}>
              {problem?.fix === "retry" ? "Try the install again" : "Install speech"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
