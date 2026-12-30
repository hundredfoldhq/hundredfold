import { useState } from "react"
import { api } from "@/lib/api"
import type { DictationProblem } from "@/hooks/use-stt"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { InlineMessage } from "@/components/ui/inline-message"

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

/** The install this dialog can start: how far it has got, and whether it is still on offer. */
function useInstall(problem: DictationProblem | null) {
  const [install, setInstall] = useState<Install>("idle")
  const retry = problem?.fix === "retry"
  return {
    install,
    offered: (retry || problem?.fix === "install") && install !== "started",
    label: retry ? "Try the install again" : "Install speech",
    start: () => {
      setInstall("asking")
      api.installVoice().then(() => setInstall("started"), () => setInstall("failed"))
    },
    reset: () => setInstall("idle"),
  }
}

function words(problem: DictationProblem | null, install: Install): { title: string; description: string } {
  return {
    title: problem?.fix === "voiceOff" ? "Dictation needs voice mode" : "Dictation isn't ready",
    description: install === "started" ? STARTED : problem?.reason ?? "Dictation uses voice mode's speech engine.",
  }
}

export function DictationUnavailableModal({ open, problem, onClose }: DictationUnavailableModalProps) {
  const { install, offered, label, start, reset } = useInstall(problem)
  const { title, description } = words(problem, install)
  const close = () => {
    reset()
    onClose()
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent showCloseButton={false} className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{description}</DialogDescription>
        </DialogHeader>
        {install === "failed" && <InlineMessage level="error">{FAILED}</InlineMessage>}
        <DialogFooter>
          <Button variant={offered ? "secondary" : "default"} onClick={close}>
            Close
          </Button>
          {offered && (
            <Button disabled={install === "asking"} onClick={start}>
              {label}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
