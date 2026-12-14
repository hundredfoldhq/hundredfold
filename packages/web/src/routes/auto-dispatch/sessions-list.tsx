import { useMemo, useState } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Link } from "react-router-dom"
import { STARTED_BY_LABEL, type StartedSession } from "@/lib/api-auto-dispatch"
import { engineDisplayName } from "@/lib/engine-names"
import { agoLabel } from "./format"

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
  return (
    <li className="py-[var(--space-2)]" data-testid="session-row">
      <div className="flex flex-wrap items-baseline gap-x-[var(--space-3)] gap-y-[var(--space-1)]">
        <Link to={`/chat/${session.id}`} className="focus-outline min-w-0 flex-1 truncate rounded text-[length:var(--text-footnote)] text-[var(--text-primary)] outline-none hover:text-[var(--accent-soft-foreground)]">
          {session.title ?? session.id}
        </Link>
        <span className={`text-[length:var(--text-caption1)] ${session.startedBy === "board-walk-dispatch" ? "font-[var(--weight-semibold)] text-[var(--success-soft-foreground)]" : "text-[var(--text-secondary)]"}`}>
          {STARTED_BY_LABEL[session.startedBy]}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
        <span title={new Date(session.createdAt).toLocaleString()}>{agoLabel(Date.parse(session.createdAt), now)}</span>
        {session.employee && <span>{session.employee}</span>}
        {session.model && <span>{session.model}</span>}
        <span>{session.status}</span>
      </div>
    </li>
  )
}

export function SessionsList({ sessions, now }: { sessions: StartedSession[]; now: number }) {
  const available = useMemo(() => engines(sessions), [sessions])
  const [picked, setPicked] = useState<string | null>(null)
  const engine = picked && available.includes(picked) ? picked : available[0]
  const rows = sessions.filter((session) => session.engine === engine)
  const title = <h2 className="text-[length:var(--text-body)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Sessions started this week</h2>
  const list = (
    <>
      {rows.length === 0 ? (
        <p className="mt-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">No sessions started in the last week.</p>
      ) : (
        <ul className="mt-[var(--space-3)] divide-y divide-[var(--separator)]">
          {rows.slice(0, SHOWN).map((session) => <SessionRow key={session.id} session={session} now={now} />)}
        </ul>
      )}
      {rows.length > SHOWN && (
        <p className="mt-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">and {rows.length - SHOWN} more</p>
      )}
    </>
  )
  return (
    <section data-testid="sessions" className="rounded-[var(--radius-xl)] bg-surface-secondary p-[var(--space-5)]">
      {available.length < 2 ? (
        <>
          {title}
          {list}
        </>
      ) : (
        // One engine at a time, in the app's in-page tabs.
        <Tabs value={engine} onValueChange={setPicked}>
          <div className="flex flex-wrap items-baseline justify-between gap-[var(--space-2)]">
            {title}
            <TabsList aria-label="Engine">
              {available.map((name) => (
                <TabsTrigger key={name} value={name}>
                  {engineDisplayName(name)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value={engine}>{list}</TabsContent>
        </Tabs>
      )}
    </section>
  )
}
