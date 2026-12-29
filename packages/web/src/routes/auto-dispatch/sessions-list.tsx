import { useMemo, useState } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Link } from "react-router-dom"
import { Badge } from "@/components/ui/badge"
import { STARTED_BY_LABEL, type StartedSession } from "@/lib/api-auto-dispatch"
import { engineDisplayName } from "@/lib/engine-names"
import { agoLabel } from "./format"
import { NEUTRAL_CHIP, SURFACE } from "./parts"

/**
 * Every session started on an engine, newest first, whatever started it — the
 * board walk, the dispatch button, cron, a delegation or a chat. Read from the
 * session registry, so there is no second record of a start to disagree with
 * the sessions themselves. One engine at a time; Claude first.
 */

const SHOWN = 50

function engines(sessions: readonly StartedSession[]): string[] {
  const names = [...new Set(sessions.map((session) => session.engine))]
  return names.sort((a, b) => (a === "claude" ? -1 : b === "claude" ? 1 : a.localeCompare(b)))
}

function SessionRow({ session, now }: { session: StartedSession; now: number }) {
  const walk = session.startedBy === "board-walk-dispatch"
  return (
    <li className="border-t border-[var(--separator)] first:border-t-0" data-testid="session-row">
      <Link
        to={`/chat/${session.id}`}
        className="focus-outline flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 outline-none transition-colors duration-150 ease-[var(--ease-smooth)] hover:bg-surface-tertiary focus-visible:bg-surface-tertiary focus-visible:outline-offset-[-2px]!"
      >
        <span className="flex min-w-0 flex-1 basis-60 flex-col">
          <span className="truncate text-[length:var(--text-footnote)] text-[var(--text-primary)]">{session.title ?? session.id}</span>
          <span className="flex flex-wrap gap-x-2 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
            <span title={new Date(session.createdAt).toLocaleString()}>{agoLabel(Date.parse(session.createdAt), now)}</span>
            {session.employee && <span>· {session.employee}</span>}
            {session.model && <span>· {session.model}</span>}
            <span>· {session.status}</span>
          </span>
        </span>
        <Badge variant={walk ? "success" : "default"} className={walk ? undefined : NEUTRAL_CHIP}>{STARTED_BY_LABEL[session.startedBy]}</Badge>
      </Link>
    </li>
  )
}

function SessionsTitle({ count }: { count: number }) {
  return (
    <h2 id="sessions-heading" className="flex items-baseline gap-2 text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
      Sessions started this week
      <span className="text-[length:var(--text-footnote)] font-[var(--weight-regular)] tabular-nums text-[var(--text-secondary)]">{count}</span>
    </h2>
  )
}

export function SessionsList({ sessions, now, unread = false }: { sessions: StartedSession[]; now: number; unread?: boolean }) {
  const available = useMemo(() => engines(sessions), [sessions])
  const [picked, setPicked] = useState<string | null>(null)
  const engine = picked && available.includes(picked) ? picked : available[0]
  const rows = sessions.filter((session) => session.engine === engine)
  const title = <SessionsTitle count={sessions.length} />
  const list = (
    <div className={SURFACE}>
      {rows.length === 0 ? (
        <p className="px-4 py-4 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{unread ? "The sessions could not be read." : "No sessions started in the last week."}</p>
      ) : (
        <ul>
          {rows.slice(0, SHOWN).map((session) => <SessionRow key={session.id} session={session} now={now} />)}
        </ul>
      )}
      {rows.length > SHOWN && (
        <p className="border-t border-[var(--separator)] px-4 py-3 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">and {rows.length - SHOWN} more</p>
      )}
    </div>
  )
  return (
    <section aria-labelledby="sessions-heading" data-testid="sessions" className="scroll-mt-24">
      {available.length < 2 ? (
        <>
          <div className="px-2 pb-2">{title}</div>
          {list}
        </>
      ) : (
        // One engine at a time, in the app's in-page tabs.
        <Tabs value={engine} onValueChange={setPicked}>
          <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)] px-2 pb-2">
            {title}
            <TabsList aria-label="Engine">
              {available.map((name) => (
                <TabsTrigger key={name} value={name}>
                  {engineDisplayName(name)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent key={engine} value={engine}>{list}</TabsContent>
        </Tabs>
      )}
    </section>
  )
}
