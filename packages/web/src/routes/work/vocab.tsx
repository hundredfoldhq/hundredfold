import { Link } from "react-router-dom"
import { AlertTriangle, Ban, CheckCircle, CircleAlert, Eye, Loader2, Moon, Queue, ShieldCheck, X, type IconComponent } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { useOrg } from "@/hooks/use-employees"
import type { Grant, GrantState, WorkHost } from "@/lib/api-work-grants"
import { cn } from "@/lib/utils"
import { HOST_STATE_LABEL, STATE_LABEL } from "./model"

/** The words and marks of hosts and grants. A state is always an icon and a word, never a colour alone. */

type Tone = "default" | "accent" | "success" | "warning" | "destructive"

export const STATE_LOOK: Record<GrantState, { icon: IconComponent; tone: Tone; bar: string }> = {
  queued: { icon: Queue, tone: "default", bar: "border border-dashed border-[var(--text-secondary)] bg-transparent text-[var(--text-primary)]" },
  running: { icon: Loader2, tone: "accent", bar: "bg-[var(--accent)] text-[var(--accent-contrast)]" }, // hundredfold-shell: ok a status fill on a chart bar, not a page action
  finished: { icon: CheckCircle, tone: "success", bar: "bg-[var(--fill-secondary)] text-[var(--text-primary)]" },
  failed: { icon: CircleAlert, tone: "destructive", bar: "border border-[var(--danger-soft-foreground)] bg-danger-soft text-[var(--danger-soft-foreground)]" },
  cancelled: { icon: Ban, tone: "default", bar: "border border-[var(--separator)] bg-surface text-[var(--text-secondary)] line-through" },
  "timed-out": { icon: AlertTriangle, tone: "warning", bar: "border border-[var(--warning-soft-foreground)] bg-warning-soft text-[var(--warning-soft-foreground)]" },
  "gave-up": { icon: X, tone: "default", bar: "border border-dashed border-[var(--separator)] bg-surface text-[var(--text-secondary)]" },
  lost: { icon: AlertTriangle, tone: "warning", bar: "border border-dashed border-[var(--warning-soft-foreground)] bg-warning-soft text-[var(--warning-soft-foreground)]" },
}

export function StateChip({ state }: { state: GrantState }) {
  const { icon: Icon, tone } = STATE_LOOK[state]
  return (
    <Badge variant={tone}>
      <Icon aria-hidden />
      <span className="chip__label">{STATE_LABEL[state]}</span>
    </Badge>
  )
}

/** How a host holds heavy work. An enforced host that is not working is shown as that, never as enforced. */
export function HostChip({ host }: { host: WorkHost }) {
  if (host.backend === "command") {
    return (
      <>
        <Badge className="outline outline-1 outline-dashed outline-[var(--text-secondary)]" title="Agents are asked to keep to the limit and an outside command runs the work. Hundredfold sees starts, ends and results, not that machine's CPU.">
          <Eye aria-hidden />
          <span className="chip__label">Asked, not enforced</span>
        </Badge>
        {host.state !== "ready" ? <StateBadge state={host.state} /> : null}
      </>
    )
  }
  if (host.backend === "enforced" && host.state === "ready") {
    return (
      <Badge title="The machine holds the limit, and Hundredfold reads its CPU.">
        <ShieldCheck aria-hidden />
        <span className="chip__label">Enforced</span>
      </Badge>
    )
  }
  return <StateBadge state={host.state} />
}

export function StateBadge({ state }: { state: WorkHost["state"] }) {
  const bad = state === "not-working" || state === "unreachable"
  const Icon = state === "ready" ? CheckCircle : state === "unreachable" ? Moon : bad ? AlertTriangle : CircleAlert
  return (
    <Badge variant={state === "ready" ? "success" : bad ? "warning" : "default"}>
      <Icon aria-hidden />
      <span className="chip__label">{HOST_STATE_LABEL[state]}</span>
    </Badge>
  )
}

export function useAgentName(): (slug: string) => string {
  const { data } = useOrg()
  return (slug) => {
    const found = data?.employees?.find((employee) => typeof employee !== "string" && employee.name === slug)
    return (typeof found === "object" && found?.displayName) || slug
  }
}

/** Who asked: the agent, a chat with no agent, or a person. */
export function whoName(grant: Grant, nameOf: (slug: string) => string): string {
  if (grant.employee) return nameOf(grant.employee)
  return grant.session === null ? "A person" : (grant.sessionTitle ?? "A chat")
}

/** Whose grant it is: the agent and its Todo, a chat with no agent, a person, and whether another gateway asked. */
export function Who({ grant, linkTodo = false }: { grant: Grant; linkTodo?: boolean }) {
  const nameOf = useAgentName()
  const name = whoName(grant, nameOf)
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {grant.employee ? <EmployeeAvatar name={grant.employee} size={20} fontSize={11} className="bg-[var(--fill-secondary)]" /> : null}
      <span className="min-w-0 truncate">{name}</span>
      {grant.todo ? <TodoId id={grant.todo} link={linkTodo && grant.mine} /> : null}
      {!grant.mine && grant.session !== null ? <Badge variant="secondary">Another gateway</Badge> : null}
    </span>
  )
}

function TodoId({ id, link }: { id: string; link: boolean }) {
  const className = "font-[family-name:var(--font-code)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]"
  return link ? (
    <Link to={`/todos/${id}`} className={cn(className, "focus-outline inline-flex min-h-11 items-center underline sm:min-h-0")}>{id}</Link>
  ) : (
    <span className={className}>{id}</span>
  )
}
