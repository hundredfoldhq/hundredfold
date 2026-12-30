import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { PanelRightOpen, Plus, SquareTerminal } from "@/components/ui/icon"
import { useState } from "react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SESSION_MENU_CONTENT_CLASS, SESSION_MENU_ITEM_CLASS, SESSION_MENU_SEPARATOR_CLASS } from "@/components/chat/session-row-menu"
import { terminalsApi, type TerminalHostWire } from "@/lib/api-terminals"
import { focusTerminalWhenMounted } from "@/lib/terminal-focus"
import { queryKeys } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { InlineMessage } from "@/components/ui/inline-message"

/**
 * The machines a console can open on, and the New console menu that opens one. A console is a terminal session
 * (the API and config keep the word "terminal"): the gateway reports its hosts, and creating one is
 * `POST /api/terminals`; everything after that goes through the ordinary session calls.
 */

const TERMINAL_HOSTS_KEY = ["terminal-hosts"] as const

export function useTerminalHosts() {
  return useQuery({
    queryKey: TERMINAL_HOSTS_KEY,
    queryFn: () => terminalsApi.listTerminalHosts(),
    staleTime: 30_000,
    // An older gateway has no route; the menu simply has no hosts.
    retry: false,
  })
}

export function useCreateTerminal() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ hostId, parentSessionId }: { hostId: string; parentSessionId?: string }) =>
      terminalsApi.createTerminal(hostId, parentSessionId),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.sessions.all }),
  })
}

function HostItem({ host, beside, onPick }: { host: TerminalHostWire; beside?: boolean; onPick: (host: TerminalHostWire) => void }) {
  const Icon = beside ? PanelRightOpen : SquareTerminal
  return (
    <DropdownMenuItem className={cn(SESSION_MENU_ITEM_CLASS, "items-start")} onClick={() => onPick(host)}>
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">
        <span className="block truncate text-[length:var(--text-subheadline)]">{host.label}</span>
        {host.detail && !beside ? (
          <span className="block truncate text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">{host.detail}</span>
        ) : null}
      </span>
    </DropdownMenuItem>
  )
}

/** Creates a console on a host and opens it, here or beside the current chat; the error, if it fails. */
function useOpenNewConsole(onOpen: (sessionId: string) => void, onOpenBeside?: (sessionId: string) => void, chatId?: string | null) {
  const createTerminal = useCreateTerminal()
  const [error, setError] = useState<string | null>(null)
  const open = (host: TerminalHostWire, beside: boolean) => {
    setError(null)
    createTerminal.mutate({ hostId: host.id, parentSessionId: chatId ?? undefined }, {
      onSuccess: (session) => {
        const id = typeof session?.id === "string" ? session.id : null
        if (!id) return
        focusTerminalWhenMounted(id)
        if (beside && onOpenBeside) onOpenBeside(id)
        else onOpen(id)
      },
      onError: (err) => setError(err instanceof Error ? err.message : String(err)),
    })
  }
  return { open, pending: createTerminal.isPending, error }
}

function HostMenuItems({ hosts, beside, onPick }: { hosts: TerminalHostWire[]; beside: boolean; onPick: (host: TerminalHostWire, beside: boolean) => void }) {
  return (
    <DropdownMenuContent align="end" className={cn(SESSION_MENU_CONTENT_CLASS, "w-64")}>
      <DropdownMenuLabel className="text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">Open a console on</DropdownMenuLabel>
      {hosts.map((host) => <HostItem key={host.id} host={host} onPick={(h) => onPick(h, false)} />)}
      {beside ? (
        <>
          <DropdownMenuSeparator className={SESSION_MENU_SEPARATOR_CLASS} />
          <DropdownMenuLabel className="text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">Open beside the current chat</DropdownMenuLabel>
          {hosts.map((host) => <HostItem key={host.id} host={host} beside onPick={(h) => onPick(h, true)} />)}
        </>
      ) : null}
    </DropdownMenuContent>
  )
}

/**
 * New console: a menu of the hosts, each opening a shell there. The new console opens with `onOpen`, or, from the
 * menu's second group when `onOpenBeside` is given, beside the current chat.
 */
export function NewConsoleMenu({
  hosts,
  onOpen,
  onOpenBeside,
  chatId,
  className,
}: {
  hosts: TerminalHostWire[]
  onOpen: (sessionId: string) => void
  onOpenBeside?: (sessionId: string) => void
  /** The chat the console is opened from, recorded as its linked session; none when opened from elsewhere. */
  chatId?: string | null
  /** The button's own classes on top of its resting ones: the phone's list makes it a 44px target. */
  className?: string
}) {
  const { open, pending, error } = useOpenNewConsole(onOpen, onOpenBeside, chatId)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={pending || hosts.length === 0}
            data-new-console
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[length:var(--text-footnote)] font-[var(--weight-medium)]",
              "bg-[var(--fill-tertiary)] text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-secondary)] disabled:opacity-50",
              className,
            )}
          >
            <Plus aria-hidden className="size-3.5" />
            New console
          </button>
        </DropdownMenuTrigger>
        <HostMenuItems hosts={hosts} beside={Boolean(onOpenBeside)} onPick={open} />
      </DropdownMenu>
      {error ? <InlineMessage level="error" size="caption" className="basis-full">{error}</InlineMessage> : null}
    </>
  )
}
