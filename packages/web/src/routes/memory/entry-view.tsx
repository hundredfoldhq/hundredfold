/* An entry as it stands: its text, how strong it is, where it came from and everything done to it. */
import { Link } from "react-router-dom"
import { sessionPath } from "@/components/chat/chat-route-helpers"
import { Archive, Lock, Pin } from "@/components/ui/icon"
import type { MemoryDetailWire, MemoryEntryWire, MemoryLineWire } from "@/lib/memory-api"
import { actorName, clockTime, excerpt, historyWords, textChange, type NameStore } from "./history"
import { KIND_WORD, shortDate, strengthWords, whoName } from "./labels"
import { StateMark } from "./state-mark"

export function EntryChips({ entry }: { entry: MemoryEntryWire }) {
  return (
    <div className="mem-chips-row">
      <span className="mem-store">{entry.private && <Lock size={11} aria-hidden />}<span>{entry.storeName}</span></span>
      <span className="mem-kind">{KIND_WORD[entry.kind]}</span>
      {entry.pinned && <span className="mem-str"><Pin size={12} aria-hidden /><span>Pinned</span></span>}
      {entry.archivedAt && <span className="mem-str mem-str--archived"><Archive size={12} aria-hidden /><span>Archived</span></span>}
    </div>
  )
}

const TIMES: Record<number, string> = { 1: "once", 2: "twice" }

function used({ recallCount, lastUsedAt }: MemoryEntryWire): string {
  if (recallCount === 0) return "No agent has used it yet."
  const times = TIMES[recallCount] ?? `${recallCount.toLocaleString("en-GB")} times`
  return `Agents have used it ${times}${lastUsedAt ? `, last on ${shortDate(lastUsedAt)}` : ""}.`
}

function Strength({ entry }: { entry: MemoryEntryWire }) {
  if (entry.archivedAt) {
    return (
      <section className="mem-sec" aria-label="Strength">
        <h3>Archived</h3>
        <p className="mem-say"><StateMark entry={entry} /></p>
        <p className="mem-say">Agents do not recall archived entries. Restoring brings it back with the same history, at full strength.</p>
      </section>
    )
  }
  return (
    <section className="mem-sec" aria-label="Strength">
      <h3>Strength</h3>
      <p className="mem-say">
        <StateMark entry={entry} />
        <span>{entry.pinned ? "It never fades or gets archived." : strengthWords(entry.strength).say}</span>
      </p>
      <p className="mem-say mem-say--quiet">{used(entry)} Reading it on this page does not count.</p>
    </section>
  )
}

function Prop({ name, children }: { name: string; children: React.ReactNode }) {
  return <div className="mem-prop"><dt>{name}</dt><dd>{children}</dd></div>
}

/** A session's chat, at the address the viewer has for it: a member's own chats have addresses of their own. */
export const chatAddress = (id: string, member: boolean): string => (member ? `/employees/${encodeURIComponent(id)}` : sessionPath(id))

/** A session, Todo or project the viewer may not read comes back empty, and its row is left out. */
function Provenance({ entry, name, member }: { entry: MemoryEntryWire; name: NameStore; member: boolean }) {
  return (
    <section className="mem-sec" aria-label="Where it came from">
      <h3>Where it came from</h3>
      <dl className="mem-props">
        <Prop name="Written by">{whoName(entry.writer)}</Prop>
        <Prop name="Written">{shortDate(entry.createdAt)}</Prop>
        {entry.sessionId && <Prop name="Session"><Link className="mem-go" to={chatAddress(entry.sessionId, member)}>{entry.sessionTitle ?? "Open chat"}</Link></Prop>}
        {entry.todoId && <Prop name="Todo"><Link className="mem-go" to={`/todos/${entry.todoId}`}>{entry.todoId}</Link></Prop>}
        {entry.project && <Prop name="Project">{entry.project.name}</Prop>}
        <Prop name="Store">{entry.storeName}</Prop>
        {entry.movedFrom && <Prop name="First written in">{name(entry.movedFrom)}</Prop>}
      </dl>
    </section>
  )
}

function Line({ line, name }: { line: MemoryLineWire; name: NameStore }) {
  const whole = textChange(line)
  const change = whole && excerpt(whole, 5)
  return (
    <li>
      <p className="mem-hist__h">
        <span><strong>{actorName(line)}</strong> {historyWords(line, name)}</span>
        <time dateTime={line.at}>{shortDate(line.at)}, {clockTime(line.at)}</time>
      </p>
      {change && (
        <dl className="mem-diff">
          <div><dt>Before</dt><dd>{change.before}</dd></div>
          <div><dt>After</dt><dd>{change.after}</dd></div>
        </dl>
      )}
      {line.action === "deposit" && <p className="mem-say mem-say--quiet">Filed without reading the store.</p>}
    </li>
  )
}

interface FactsProps {
  data: MemoryDetailWire
  name: NameStore
  member: boolean
}

/** Everything about the entry under its text. */
export function EntryFacts({ data, name, member }: FactsProps) {
  return (
    <>
      <Strength entry={data.entry} />
      <Provenance entry={data.entry} name={name} member={member} />
      {data.history.length > 0 && (
        <section className="mem-sec" aria-label="History">
          <h3>History</h3>
          {/* The newest first. */}
          <ol className="mem-hist">{[...data.history].reverse().map((line) => <Line key={line.id} line={line} name={name} />)}</ol>
        </section>
      )}
    </>
  )
}
