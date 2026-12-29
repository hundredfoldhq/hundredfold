import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { AlertTriangle, CheckCircle, Copy, RefreshCw } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { checkHost, type CheckItem } from "@/lib/api-work-grants"
import { copyText } from "@/platform"

/** What each check is about. An id this build does not know is shown as it is. */
const CHECK_LABEL: Record<string, string> = {
  "linux-systemd": "Linux with systemd",
  "cgroup-v2": "Control groups, version 2",
  "cpu-delegation": "CPU limits for your user",
  "limits-hold": "A limit holds",
  lingering: "Services stay up after the last logout (lingering)",
  "containers-limited": "Containers share a CPU limit",
  "command-found": "The command is there",
}

function Commands({ commands }: { commands: string[] }) {
  const [copied, setCopied] = useState<boolean | null>(null)
  const copy = () => {
    void copyText(commands.join("\n")).then((result) => setCopied(result.status === "performed"))
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <pre tabIndex={0} aria-label="Commands to run" className="focus-outline w-full whitespace-pre-wrap break-all rounded-[var(--radius-md)] bg-surface-secondary px-3 py-2 font-[family-name:var(--font-code)] text-[length:var(--text-caption1)] text-[var(--text-primary)]">
        {commands.join("\n")}
      </pre>
      <Button variant="secondary" className="min-h-11" onClick={copy}>
        <Copy size={14} aria-hidden />
        {copied ? "Copied" : "Copy commands"}
      </Button>
      {copied === false ? <p role="alert" className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">Not copied. Select the commands and copy them by hand.</p> : null}
    </div>
  )
}

const WARNING = "flex gap-2 rounded-[var(--radius-md)] bg-warning-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--warning-soft-foreground)]"

/** Who a step is for, in words that hold whether or not there are commands to show. */
function whoRuns(admin: boolean, commands: boolean): string {
  if (admin) return commands ? "Needs an administrator of this machine, to be run by a person. Hundredfold never runs it." : "Needs an administrator of this machine. Hundredfold never does it."
  return commands ? "Run this on the machine. Hundredfold does not run it." : "To be done on the machine. Hundredfold does not do it."
}

function DockerCost({ commands }: { commands: boolean }) {
  return (
    <p className={WARNING}>
      <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
      <span>
        <b>{commands ? "Read before running." : "What it costs."}</b> Limiting containers applies to every container on this machine, including ones that have nothing to do with Hundredfold. Docker restarts once, which stops the containers that are running.
      </span>
    </p>
  )
}

function Fix({ item }: { item: CheckItem }) {
  const fix = item.fix!
  const containers = item.id === "containers-limited"
  const commands = fix.commands.length > 0
  return (
    <div className="flex flex-col gap-2 rounded-[var(--radius-md)] bg-surface p-3">
      <p className="text-[length:var(--text-footnote)] text-[var(--text-primary)]">
        <b>{containers ? "Optional: limit containers. " : ""}</b>
        {whoRuns(fix.admin, commands)}
      </p>
      {commands ? <Commands commands={fix.commands} /> : null}
      {containers ? <DockerCost commands={commands} /> : null}
      {fix.note ? <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{fix.note}</p> : null}
    </div>
  )
}

/** Asks the host what it can enforce. Only when asked: it opens a connection to the host and starts a test unit there. */
export function HostCheck({ host, label }: { host: string; label: string }) {
  const check = useMutation({ mutationFn: () => checkHost(host) })
  return (
    <div className="flex flex-col gap-3 border-t border-[var(--separator)] py-[var(--space-3)]">
      <Button variant="secondary" className="min-h-11 self-start" disabled={check.isPending} onClick={() => check.mutate()} aria-label={`Check ${label}`}>
        <RefreshCw size={14} aria-hidden className={check.isPending ? "animate-spin" : ""} />
        {check.isPending ? "Checking" : check.data ? "Check again" : "Check this machine"}
      </Button>
      {check.isError ? <p role="alert" className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">Not checked: {check.error.message}</p> : null}
      {check.data ? (
        <>
          <p role="status" className="text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
            {check.data.ok ? "This machine can do what is asked of it." : "This machine cannot do what is asked of it yet."}
          </p>
          <ul aria-label={`Checks of ${label}`} className="flex flex-col gap-3">
            {check.data.items.map((item) => (
              <li key={item.id} className="flex flex-col gap-2">
                <p className="flex gap-2 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
                  {item.ok ? (
                    <CheckCircle size={14} aria-label="Passed" className="mt-0.5 shrink-0 text-[var(--success-soft-foreground)]" />
                  ) : (
                    <AlertTriangle size={14} aria-label="Failed" className="mt-0.5 shrink-0 text-[var(--warning-soft-foreground)]" />
                  )}
                  <span className="min-w-0 break-words">
                    <b>{CHECK_LABEL[item.id] ?? item.id}.</b> {item.detail}
                  </span>
                </p>
                {!item.ok && item.fix ? <Fix item={item} /> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  )
}
