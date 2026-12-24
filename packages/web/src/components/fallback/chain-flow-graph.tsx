import "@xyflow/react/dist/style.css"
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react"
import { Handle, MarkerType, Position, ReactFlow, type NodeProps } from "@xyflow/react"
import { buildChainFlow, collapseGroups, type ChainFlowInput, type FlowMember, type FlowOrientation, type FlowTargetData } from "./chain-flow-model"

/** A horizontal chain needs about this much room per target to stay readable. */
const ROOM_PER_TARGET_PX = 150

/** Left to right while the room the diagram has allows it, top to bottom otherwise: a
 *  phone, or a narrow column on a wide screen. Before the first measurement (and where
 *  nothing can be measured) it is horizontal. */
function useOrientation(count: number): [RefObject<HTMLDivElement | null>, FlowOrientation] {
  const ref = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => setWidth(el.getBoundingClientRect().width))
    observer.observe(el)
    setWidth(el.getBoundingClientRect().width)
    return () => observer.disconnect()
  }, [])
  return [ref, width > 0 && width < count * ROOM_PER_TARGET_PX ? "vertical" : "horizontal"]
}

const DOT_COLOR: Record<FlowTargetData["health"], string> = {
  ok: "var(--system-green)",
  degraded: "var(--system-yellow)",
  exhausted: "var(--system-orange)",
  unknown: "var(--text-quaternary)",
}

const HEALTH_WORD: Record<FlowTargetData["health"], string> = {
  ok: "Healthy",
  degraded: "Degraded",
  exhausted: "At its limit",
  unknown: "No reading",
}

/** The marks a target can carry besides its name. */
function Badges({ data }: { data: FlowTargetData }) {
  const marks = [
    data.current ? "now" : null,
    data.servedLast ? "served last" : null,
    data.legacy ? "from another chain" : null,
  ].filter((m): m is string => m !== null)
  return (
    <>
      {marks.map((mark) => (
        <span key={mark} data-chain-flow-badge={mark} className="shrink-0 rounded-[5px] bg-[var(--fill-secondary)] px-1 text-[length:var(--text-caption2)] text-[var(--text-secondary)]">
          {mark}
        </span>
      ))}
    </>
  )
}

function nodeStyle(target: FlowTargetData): CSSProperties {
  return {
    width: "100%",
    height: target.height,
    opacity: target.skip ? 0.5 : 1,
    border: `1px ${target.skip ? "dashed" : "solid"} ${target.current ? "var(--accent)" : "var(--separator)"}`,
    boxShadow: target.current ? "0 0 0 1px var(--accent)" : undefined,
  }
}

function nodeName(target: FlowTargetData): string {
  if (target.members) return [target.label, ...target.members.map(memberName)].join(". ")
  return [target.label, HEALTH_WORD[target.health], target.skipText, target.startNote].filter(Boolean).join(". ")
}

function memberName(member: FlowMember): string {
  return [member.label, member.detail, member.skipText].filter(Boolean).join(", ")
}

/** One account of a balanced group: its name, a health dot, then its headroom and share of new sessions. */
function MemberRow({ member }: { member: FlowMember }) {
  const marks = [member.current ? "now" : null, member.servedLast ? "served last" : null].filter((m): m is string => m !== null)
  return (
    <li
      data-chain-flow-member={member.label}
      data-current={member.current || undefined}
      data-skipped={member.skip ?? undefined}
      title={member.skipText ?? undefined}
      className="flex min-w-0 flex-col"
      style={{ opacity: member.skip ? 0.5 : 1 }}
    >
      <span className="flex min-w-0 items-center gap-[6px]">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: DOT_COLOR[member.health] }} />
        <span title={member.label} className="min-w-0 flex-1 truncate text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-primary)]">{member.label}</span>
        {marks.map((mark) => (
          <span key={mark} data-chain-flow-badge={mark} className="shrink-0 rounded-[5px] bg-[var(--fill-secondary)] px-1 text-[length:var(--text-caption2)] text-[var(--text-secondary)]">{mark}</span>
        ))}
      </span>
      {member.detail && <span data-chain-flow-member-detail className="pl-[12px] text-[length:var(--text-caption2)] leading-tight text-[var(--text-tertiary)] [overflow-wrap:anywhere]">{member.detail}</span>}
    </li>
  )
}

/** A balanced group as one node: its accounts in the order a limit walks them, each with its headroom and share. */
function GroupNode({ target }: { target: FlowTargetData }) {
  const vertical = target.orientation === "vertical"
  return (
    <div
      data-chain-flow-node={target.label}
      data-chain-flow-group
      data-current={target.current || undefined}
      aria-label={nodeName(target)}
      className="flex flex-col justify-center gap-[2px] rounded-[var(--radius-md)] bg-[var(--fill-secondary)] px-[var(--space-3)]"
      style={nodeStyle(target)}
    >
      <Handle type="target" position={vertical ? Position.Top : Position.Left} isConnectable={false} className="!opacity-0" />
      <div className="text-[length:var(--text-caption2)] uppercase tracking-[var(--tracking-wide)] text-[var(--text-quaternary)]">{target.label}</div>
      <ul className="m-0 flex list-none flex-col gap-[2px] p-0">
        {(target.members ?? []).map((member) => <MemberRow key={member.label} member={member} />)}
      </ul>
      <Handle type="source" position={vertical ? Position.Bottom : Position.Right} isConnectable={false} className="!opacity-0" />
    </div>
  )
}

/** One target: its label, a health dot, and what the limits reading says. A link
 *  that would be passed over is dimmed, with the reason on hover and to a screen reader. */
export function ChainTargetNode({ data }: NodeProps) {
  const target = data as FlowTargetData
  if (target.members) return <GroupNode target={target} />
  const vertical = target.orientation === "vertical"
  const detail = [target.used, target.resets].filter(Boolean).join(" · ")
  return (
    <div
      data-chain-flow-node={target.label}
      data-current={target.current || undefined}
      data-skipped={target.skip ?? undefined}
      title={target.skipText ?? undefined}
      aria-label={nodeName(target)}
      className="flex flex-col justify-center gap-[2px] rounded-[var(--radius-md)] bg-[var(--fill-secondary)] px-[var(--space-3)]"
      style={nodeStyle(target)}
    >
      <Handle type="target" position={vertical ? Position.Top : Position.Left} isConnectable={false} className="!opacity-0" />
      <div className="flex min-w-0 items-center gap-[6px]">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: DOT_COLOR[target.health] }} />
        <span title={target.label} className="min-w-0 flex-1 line-clamp-2 [overflow-wrap:anywhere] text-[length:var(--text-footnote)] leading-tight font-[var(--weight-medium)] text-[var(--text-primary)]">
          {target.label}
        </span>
      </div>
      <div className="flex min-h-[16px] min-w-0 items-center gap-[4px]">
        <Badges data={target} />
        {detail && <span title={detail} className="line-clamp-2 min-w-0 text-balance text-[length:var(--text-caption2)] leading-tight text-[var(--text-tertiary)]">{detail}</span>}
      </div>
      {target.startNote && <div data-chain-flow-start-note title={target.startNote} className="line-clamp-2 [overflow-wrap:anywhere] text-[length:var(--text-caption2)] leading-tight text-[var(--text-secondary)]">{target.startNote}</div>}
      <Handle type="source" position={vertical ? Position.Bottom : Position.Right} isConnectable={false} className="!opacity-0" />
    </div>
  )
}

const nodeTypes = { chainTarget: ChainTargetNode }

/** The chain as a flow: the own target, then each link, joined by "on limit" edges. */
export default function ChainFlowGraph(input: ChainFlowInput) {
  const [ref, orientation] = useOrientation(collapseGroups(input.links).length)
  const graph = useMemo(() => buildChainFlow(input, orientation), [input.links, input.position, input.servedBy, input.startPick, input.now, orientation])
  const edges = useMemo(() => graph.edges.map((edge) => ({
    ...edge,
    markerEnd: { type: MarkerType.ArrowClosed },
    style: { stroke: "var(--separator-opaque)", strokeWidth: 1.25 },
    labelStyle: { fontSize: 10, fill: "var(--text-tertiary)" },
    labelBgStyle: { fill: "var(--fill-quaternary)" },
  })), [graph])
  return (
    <div ref={ref} data-chain-flow={orientation} style={{ height: Math.min(graph.height, 560), minHeight: 96 }}>
      {/* Keyed by orientation: fitView runs when the flow mounts, and a layout that turns the chain on its side needs the fit again. */}
      <ReactFlow
        key={orientation}
        nodes={graph.nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.08 }}
        minZoom={0.3}
        maxZoom={1}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag={false}
        zoomOnScroll={false}
        zoomOnPinch={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: true }}
        style={{ background: "transparent" }}
      />
    </div>
  )
}
