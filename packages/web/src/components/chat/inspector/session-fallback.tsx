import { Link } from 'react-router-dom'
import type { FallbackChainOrigin } from '@hundredfold/fallback-chain-wire'
import { Button, buttonVariants } from '@/components/ui/button'
import type { DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ArrowRightLeftIcon, Pencil } from '@/components/ui/icon'
import type { PopoverTrigger } from '@/components/ui/popover'
import { FallbackMenu, useFallbackMenu } from '@/components/chat/fallback-menu'
import { fallbackChipTitle, type SessionFallbackMode, type SessionFallbackView } from '@/components/chat/fallback-mode-model'
import { opencodeAvailable } from '@/components/chat/opencode-accounts'
import { useOpencodeAccounts } from '@/components/chat/use-opencode-accounts'
import { useModelRegistry } from '@/hooks/use-model-registry'
import { cn } from '@/lib/utils'
import { chainEditorLink, chainRows, type ChainEditorLink, type ChainRow } from './fallback-rows'
import { INSPECTOR_LABEL } from './inspector-frame'

/**
 * The Model section's Fallback block: what the chat does at a usage limit (the composer chip's menu, behind a
 * trigger of its own), the chain it walks with the target it is on marked, whose chain that is, and the way to the
 * editor that writes it. A fallback model chosen for this chat alone is named as an override, with the way back.
 */

const MODE_TEXT: Record<SessionFallbackMode, string> = {
  fallback: 'Fall back at the usage limit',
  'fallback-children': 'Fall back, child sessions too',
  'auto-resume': 'Auto-resume, never switch model',
}

/** Touch height on a phone, compact beside the chat. */
const TOUCH = 'min-h-11 md:min-h-0'
const ACTION = `${TOUCH} max-md:px-4 max-md:text-[length:var(--text-footnote)]`

interface SessionFallbackProps {
  sessionId: string
  /** `session.fallback`; null on an older gateway, where the block is not drawn. */
  view: SessionFallbackView | null
  /** The session's employee, whose chain it may be. */
  employee: { name: string; displayName: string } | null
  /** The chat runs on a Claude profile that is not a declared account. */
  undeclaredProfile?: boolean
  /** The editor is opening: an inspector over the chat gets out of its way. */
  onEditChain: () => void
}

export function SessionFallback({ sessionId, view, employee, undeclaredProfile = false, onEditChain }: SessionFallbackProps) {
  const menu = useFallbackMenu({ sessionId, view })
  const { local } = menu
  if (!local) return null
  const origin = local.chain?.origin
  return (
    <div className="flex flex-col gap-0.5 py-1" data-testid="session-fallback">
      <dt className={INSPECTOR_LABEL}>Fallback</dt>
      <dd className="m-0 flex min-w-0 flex-col gap-1">
        <span className="-mx-1.5 flex min-w-0">
          <FallbackMenu menu={menu} local={local} trigger={(Trigger) => <ModeButton local={local} trigger={Trigger} />} />
        </span>
        {local.chain && <Chain view={local} chain={local.chain} undeclaredProfile={undeclaredProfile} />}
        {origin && <ChainSource view={local} origin={origin} employee={employee} onEditChain={onEditChain} onRemoveOverride={() => menu.applyTarget(null)} />}
      </dd>
    </div>
  )
}

/** What happens at a usage limit, drawn as the model chooser above it is. */
function ModeButton({ local, trigger: Trigger }: { local: SessionFallbackView; trigger: typeof DropdownMenuTrigger | typeof PopoverTrigger }) {
  return (
    <Trigger asChild>
      <button
        type="button"
        data-testid="fallback-mode-chip"
        title={fallbackChipTitle(local)}
        aria-label={`${MODE_TEXT[local.mode]}. Change fallback mode`}
        className={cn(TOUCH, 'group inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border-none bg-transparent px-1.5 py-1 text-left text-[length:var(--text-footnote)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)]')}
      >
        <ArrowRightLeftIcon aria-hidden className="size-3 shrink-0 text-[var(--text-tertiary)]" />
        <span className="min-w-0">{MODE_TEXT[local.mode]}</span>
        <span aria-hidden className="shrink-0 text-[8px] leading-none text-[var(--text-quaternary)] group-hover:text-[var(--text-tertiary)]">▾</span>
      </button>
    </Trigger>
  )
}

/** The chain, one target a line, or that there is none. Auto-resume never walks it, so it is then shown as not in play. */
function Chain({ view, chain, undeclaredProfile }: { view: SessionFallbackView; chain: NonNullable<SessionFallbackView['chain']>; undeclaredProfile: boolean }) {
  const { data: registry } = useModelRegistry()
  const accounts = useOpencodeAccounts(opencodeAvailable(registry))
  const rows = chainRows(chain, { registry, accounts, undeclaredProfile })
  if (rows.length < 2) {
    return <p data-testid="inspector-no-fallback" className="m-0 text-[var(--text-tertiary)]">No fallback chain: this chat waits for its own limit to reset.</p>
  }
  const idle = view.mode === 'auto-resume'
  return (
    <>
      {idle && <p className="m-0 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">The chain below is not used in this mode.</p>}
      <ol aria-label="Fallback chain" data-testid="inspector-fallback-chain" className="m-0 flex list-none flex-col p-0">
        {rows.map((row) => <ChainRowItem key={row.key} row={idle ? { ...row, next: false, muted: !row.inUse } : row} />)}
      </ol>
    </>
  )
}

/** One target. The name has the line to itself when it is long: its mark then wraps below it rather than clipping it. */
function ChainRowItem({ row }: { row: ChainRow }) {
  return (
    <li title={row.title} data-chain-row={row.key} aria-current={row.inUse ? 'step' : undefined} className="flex gap-1.5 py-1">
      <span aria-hidden className={cn('w-3 shrink-0 text-center tabular-nums', row.inUse ? 'font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)]' : 'text-[var(--text-tertiary)]')}>
        {row.step ?? '•'}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex flex-wrap items-center gap-x-1.5">
          <span className={cn('max-w-full [overflow-wrap:anywhere]', row.muted ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-primary)]', row.inUse && 'font-[var(--weight-semibold)]')}>{row.name}</span>
          {row.inUse && <span className="rounded-[var(--radius-sm)] bg-[var(--accent-fill)] px-1.5 text-[length:var(--text-caption2)] font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)]">In use</span>}
          {row.next && <span className="rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] px-1.5 text-[length:var(--text-caption2)] text-[var(--text-secondary)]">Next</span>}
        </span>
        <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">{row.detail}</span>
        {row.note && <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{row.note}</span>}
      </span>
    </li>
  )
}

/** `editor` is null where no chain can be written yet: a Claude profile that is not a declared account, with no employee. */
function sourceText(editor: ChainEditorLink | null, { overridden, unwritten, empty }: { overridden: boolean; unwritten: boolean; empty: boolean }): string {
  if (overridden) return unwritten || !editor ? 'Override for this chat only.' : `Override for this chat only, in place of ${editor.name}.`
  if (!editor) return "This chat's Claude profile is not a declared account. Declare it under engines.claude.accounts in config.yaml before it can have a chain."
  return empty ? `One set on ${editor.name} would apply here.` : `From ${editor.name}.`
}

/** Whose chain it is and the editor that writes it; over a chat's own fallback model, that it is one and the way back. */
function ChainSource({ view, origin, employee, onEditChain, onRemoveOverride }: {
  view: SessionFallbackView
  origin: FallbackChainOrigin
  employee: SessionFallbackProps['employee']
  onEditChain: () => void
  onRemoveOverride: () => void
}) {
  const overridden = view.chain?.source === 'session'
  const editor = chainEditorLink(origin, employee)
  // No chain is written anywhere for this chat, whatever model it was given for itself.
  const unwritten = origin.id === undefined
  const empty = unwritten || (!overridden && (view.chain?.links.length ?? 0) < 2)
  return (
    <div className="flex flex-col gap-1.5">
      <p data-testid="inspector-chain-source" className="m-0 text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
        {sourceText(editor, { overridden, unwritten, empty })}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {editor && (
          <Link to={editor.to} onClick={onEditChain} aria-label={`${empty ? 'Set up' : 'Edit'} ${editor.name}`} className={buttonVariants({ variant: 'secondary', size: 'xs', className: ACTION })}>
            <Pencil aria-hidden />
            {empty ? 'Set up a chain' : 'Edit chain'}
          </Link>
        )}
        {overridden && <Button variant="ghost" size="xs" className={ACTION} onClick={onRemoveOverride}>Remove override</Button>}
      </div>
    </div>
  )
}
