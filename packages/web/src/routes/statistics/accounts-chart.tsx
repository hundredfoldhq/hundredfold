import { useId, useState } from "react"
import type { UsageAccount, UsageAccountGroup, UsageAnalytics, UsageGroup, UsageSpend } from "@hundredfold/usage-analytics-wire"
import { USAGE_NONE } from "@hundredfold/usage-analytics-wire"
import { ChevronDownIcon, ChevronRightIcon, Info } from "@/components/ui/icon"
import { engineDisplayName } from "@/lib/engine-names"
import { emptyTokensText, kindValues, shownTotal, statusOf, type Frame } from "./chart-frame"
import { ChartCard, ChartTable, type Series } from "./chart-parts"
import { formatCost, formatExact, formatKind } from "./format"
import { accountIndex, accountName, accountWithEngine, ACCOUNT_NOT_RECORDED } from "./names"
import { figureOf, RowBar, totalOf, useElementWidth, type RankedRow } from "./ranked-bars"
import { TOKEN_KINDS, type TokenKind } from "./usage-view"

type Namer = (kind: "model", value: string) => string

/** How far a row is set in from the card's edge, in px, per level of the tree: engine, login, model. */
const INDENT = 16
/** How far the deepest row is set in: a model, which is in two steps and 2px from the login it is under, itself in one. */
const DEEPEST = 3 * INDENT + 2

const rowOf = (key: string, label: string, spend: UsageSpend): RankedRow => ({ key, label, values: kindValues(spend.tokens) })

/** One engine and its logins, largest first, as the answer gives them. */
export interface EngineBlock {
  engine: string
  /** All the engine's logins together. */
  total: UsageGroup
  logins: UsageAccountGroup[]
}

/** The answer's engines in their order, each with its logins. An engine the accounts do not mention still gets its row. */
export function engineBlocks(data: UsageAnalytics): EngineBlock[] {
  const blocks = data.byEngine.map((total) => ({ engine: total.key, total, logins: data.byAccount.filter((login) => login.engine === total.key) }))
  const named = new Set(blocks.map((block) => block.engine))
  const missing = [...new Set(data.byAccount.map((login) => login.engine))].filter((engine) => !named.has(engine))
  return [...blocks, ...missing.map((engine) => ({ engine, total: sumLogins(data.byAccount.filter((login) => login.engine === engine)), logins: data.byAccount.filter((login) => login.engine === engine) }))]
}

/** The blocks largest first by what is drawn, and the logins in each: a kind switched off in the legend does not count. */
function rankedBlocks(blocks: EngineBlock[], shown: Series[]): EngineBlock[] {
  const largest = (a: UsageSpend, b: UsageSpend) => shownTotal(b.tokens, shown) - shownTotal(a.tokens, shown)
  return blocks.map((block) => ({ ...block, logins: [...block.logins].sort(largest) })).sort((a, b) => largest(a.total, b.total))
}

function sumLogins(logins: UsageAccountGroup[]): UsageGroup {
  const total = (kind: TokenKind) => logins.reduce((sum, login) => sum + login.tokens[kind], 0)
  const costs = logins.map((login) => login.cost).filter((cost): cost is number => cost !== null)
  return {
    key: logins[0]?.engine ?? "",
    tokens: { input: total("input"), output: total("output"), cacheRead: total("cacheRead"), cacheWrite: total("cacheWrite"), total: total("input") + total("output") + total("cacheRead") + total("cacheWrite") },
    cost: costs.length > 0 ? costs.reduce((sum, cost) => sum + cost, 0) : null,
    turns: logins.reduce((sum, login) => sum + login.turns, 0),
    turnsWithoutTokens: logins.reduce((sum, login) => sum + login.turnsWithoutTokens, 0),
    perBucket: null,
  }
}

function AccountsTable({ data, blocks }: { data: UsageAnalytics; blocks: EngineBlock[] }) {
  const index = accountIndex(data.accounts)
  const cells = (spend: UsageSpend) => [...TOKEN_KINDS.map((kind) => formatKind(spend.tokens, kind)), formatExact(spend.tokens.total), formatCost(spend.cost), formatExact(spend.turns)]
  const rows = blocks.flatMap((block) => [
    ...(block.logins.length > 1 ? [[`${engineDisplayName(block.engine)}, all accounts`, ...cells(block.total)]] : []),
    ...block.logins.map((login) => [accountWithEngine(index.get(login.key), login.key, login.engine), ...cells(login)]),
  ])
  return <ChartTable caption="Tokens by account" head={["Account", "Input", "Output", "Cache read", "Cache write", "Total", "Cost", "Turns"]} rows={rows} />
}

interface Layout {
  shown: Series[]
  biggest: number
  /** What the largest row's bar is wide, in px. One figure for every level, so that bars at different indents compare. */
  width: number
}

/** A row's total, said as tokens to a screen reader; the kinds it is made of are its description (`kindsText`, by id). */
function Figures({ row, shown }: { row: RankedRow; shown: Series[] }) {
  return (
    <>
      <span className="shrink-0 font-[var(--weight-semibold)] text-[var(--text-primary)] [font-variant-numeric:tabular-nums]">{formatExact(totalOf(row, shown))}</span>
      <span className="sr-only"> tokens</span>
    </>
  )
}

const kindsTextOf = (row: RankedRow, shown: Series[]) => shown.map((item) => `${item.label} ${figureOf(formatExact, item.key, row)}`).join(", ")

/** The all-accounts row of an engine with several logins: a heading to the logins under it. */
function EngineRow({ label, row, layout }: { label: string; row: RankedRow; layout: Layout }) {
  return (
    <div data-row={`engine:${row.key}`} className="py-0.5">
      <div className="flex items-baseline justify-between gap-3 text-[length:var(--text-footnote)] font-[var(--weight-semibold)]">
        <span className="min-w-0 break-words text-[var(--text-primary)]">{label}</span>
        <Figures row={row} shown={layout.shown} />
      </div>
      <RowBar row={row} series={layout.shown} biggest={layout.biggest} width={layout.width} />
      <span className="sr-only">{kindsTextOf(row, layout.shown)}</span>
    </div>
  )
}

/** The models a login ran, under it while it is open. */
function ModelRows({ id, open, name, login, depth, layout, nameOf }: { id: string; open: boolean; name: string; login: UsageAccountGroup; depth: 0 | 1; layout: Layout; nameOf: Namer }) {
  const models = [...login.byModel].sort((a, b) => shownTotal(b.tokens, layout.shown) - shownTotal(a.tokens, layout.shown))
  return (
    <ul id={id} hidden={!open} aria-label={`Models on ${name}`} className="flex flex-col gap-[var(--space-2)] pb-1 pt-1">
      {open
        ? models.map((model) => {
            const modelRow = rowOf(model.key, nameOf("model", model.key), model)
            return (
              <li key={model.key} data-row={`model:${login.engine}|${login.key}|${model.key}`} style={{ paddingLeft: (depth + 1) * INDENT + 2 }}>
                <div className="flex items-baseline justify-between gap-3 text-[length:var(--text-caption1)]">
                  <span className="min-w-0 break-words text-[var(--text-secondary)]">{modelRow.label}</span>
                  <Figures row={modelRow} shown={layout.shown} />
                </div>
                <span className="sr-only">{kindsTextOf(modelRow, layout.shown)}</span>
                <RowBar row={modelRow} series={layout.shown} biggest={layout.biggest} width={layout.width} />
              </li>
            )
          })
        : null}
    </ul>
  )
}

/** A login: a button that opens its models, with its name, where it runs, and its bar. */
function LoginRow({ login, index, depth, layout, nameOf, withEngine }: { login: UsageAccountGroup; index: Map<string, UsageAccount>; depth: 0 | 1; layout: Layout; nameOf: Namer; withEngine: boolean }) {
  const [open, setOpen] = useState(false)
  const panel = useId()
  const account = index.get(login.key)
  const { name, host } = accountName(account, login.key)
  const row = rowOf(`${login.engine}|${login.key}`, name, login)
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon
  return (
    <li data-row={`login:${login.engine}|${login.key}`} style={{ paddingLeft: depth * INDENT }}>
      <span id={`${panel}-kinds`} className="sr-only">{kindsTextOf(row, layout.shown)}</span>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        aria-describedby={`${panel}-kinds`}
        aria-label={`${withEngine ? `${engineDisplayName(login.engine)}: ` : ""}${host ? `${name} on ${host}` : name}, ${formatExact(totalOf(row, layout.shown))} tokens`}
        onClick={() => setOpen((current) => !current)}
        className="focus-outline -mx-1 block min-h-11 w-[calc(100%+0.5rem)] rounded-[var(--radius-sm)] px-1 py-1 text-left outline-none hover:bg-[var(--fill-tertiary)]"
      >
        <span className="flex items-baseline justify-between gap-3 text-[length:var(--text-footnote)]">
          <span className="flex min-w-0 items-baseline gap-1">
            <Chevron aria-hidden className="size-3.5 shrink-0 translate-y-0.5 text-[var(--text-tertiary)]" />
            <span className="min-w-0 break-words text-[var(--text-primary)]">
              {withEngine ? <span className="text-[var(--text-secondary)]">{engineDisplayName(login.engine)}: </span> : null}
              {name}
              {host ? <span className="break-all text-[var(--text-secondary)]"> on {host}</span> : null}
            </span>
          </span>
          <Figures row={row} shown={layout.shown} />
        </span>
        <RowBar row={row} series={layout.shown} biggest={layout.biggest} width={layout.width} />
      </button>
      <ModelRows id={panel} open={open} name={name} login={login} depth={depth} layout={layout} nameOf={nameOf} />
    </li>
  )
}

function Tree({ data, blocks, layout, nameOf }: { data: UsageAnalytics; blocks: EngineBlock[]; layout: Layout; nameOf: Namer }) {
  const index = accountIndex(data.accounts)
  return (
    <ul className="flex flex-col gap-[var(--space-4)]">
      {blocks.map((block) => {
        const several = block.logins.length > 1
        return (
          <li key={block.engine} data-engine={block.engine}>
            {several ? <EngineRow label={`All ${engineDisplayName(block.engine)} accounts`} row={rowOf(block.engine, engineDisplayName(block.engine), block.total)} layout={layout} /> : null}
            <ul className="flex flex-col">
              {block.logins.map((login) => (
                <LoginRow key={`${login.engine}|${login.key}`} login={login} index={index} depth={several ? 1 : 0} layout={layout} nameOf={nameOf} withEngine={!several} />
              ))}
            </ul>
          </li>
        )
      })}
    </ul>
  )
}

/** One line on what `__none__` is, shown when the answer has any: both ways a turn comes to have no login (the design's "Accounts"). */
function NotRecordedNote({ data }: { data: UsageAnalytics }) {
  if (!data.byAccount.some((login) => login.key === USAGE_NONE)) return null
  return (
    <p data-testid="login-not-recorded-note" className="mb-[var(--space-3)] flex items-start gap-2 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      <Info size={14} aria-hidden className="mt-0.5 shrink-0" />
      <span>
        &ldquo;{ACCOUNT_NOT_RECORDED}&rdquo;: used before this version, or on a model id that does not name its provider.
      </span>
    </p>
  )
}

/** What the card holds once there is an answer, which is where the width the bars are drawn to is measured. */
function AccountsBody({ data, blocks, shown, nameOf }: { data: UsageAnalytics; blocks: EngineBlock[]; shown: Series[]; nameOf: Namer }) {
  const [list, width] = useElementWidth()
  const biggest = Math.max(0, ...blocks.flatMap((block) => [shownTotal(block.total.tokens, shown), ...block.logins.map((login) => shownTotal(login.tokens, shown))]))
  return (
    <>
      <NotRecordedNote data={data} />
      <div ref={list} data-testid="accounts-tree" className="min-w-0">
        <Tree data={data} blocks={blocks} layout={{ shown, biggest, width: Math.max(0, width - DEEPEST) }} nameOf={nameOf} />
      </div>
    </>
  )
}

/**
 * Tokens by account: a row for all of an engine's logins together, then each login under it, and a login opens to the
 * models it ran. An engine with one login is that one row. The bars share one scale (the largest row's), so a login is
 * as long beside its engine as it is of it, and they stack by the same kinds as the other charts.
 */
export function AccountsCard({ frame, shown, nameOf }: { frame: Frame; shown: Series[]; nameOf: Namer }) {
  const { data } = frame
  const blocks = data ? engineBlocks(data) : []
  return (
    <ChartCard
      testId="chart-accounts"
      title="Tokens by account"
      subtitle="Each engine's logins, largest first, stacked by kind"
      status={statusOf(frame, () => blocks.every((block) => shownTotal(block.total.tokens, shown) === 0 && block.logins.every((login) => shownTotal(login.tokens, shown) === 0)))}
      stale={frame.stale}
      emptyText={emptyTokensText(shown, data)}
      table={data ? <AccountsTable data={data} blocks={blocks} /> : undefined}
    >
      {data ? <AccountsBody data={data} blocks={rankedBlocks(blocks, shown)} shown={shown} nameOf={nameOf} /> : null}
    </ChartCard>
  )
}
