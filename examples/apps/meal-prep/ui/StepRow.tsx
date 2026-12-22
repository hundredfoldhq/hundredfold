// A browser component: the page imports it. It never imports the app's gateway files, and takes what it needs to do as
// props, so it does not import the entry file back.
//
// The dashboard's own class names work in an app; anything it has no class for is an inline style on its colour tokens,
// which follow the theme.

import { Badge, Button, Icon, type Item } from '@hundredfold/app'
import { clockTime, progress, timeLeft, type Step } from '../steps'

export type StepRowProps = {
  step: Item<Step>
  /** The page's clock, so a countdown re-renders. */
  now: number
  /** The step the page was opened at. */
  current: boolean
  onStart(id: string): void
  onFinish(id: string): void
  onSwap(id: string, ingredient: string): void
}

/** How long a changed step stays marked, so a change made elsewhere (an agent, another screen) is seen. */
const FRESH_MS = 10_000

/** On a card a plain badge takes the page's colour, which is what a row is filled with here: it keeps a fill of its own. */
const CHIP = { background: 'var(--fill-secondary)' }

/** Smaller on a phone, where the title needs the room. */
const PICTURE = 'clamp(40px, 11vw, 52px)'

function ring(step: Item<Step>, now: number, current: boolean): string {
  if (current) return 'inset 0 0 0 2px var(--accent)'
  return now - step.updatedAt < FRESH_MS ? 'inset 0 0 0 2px var(--system-green)' : 'inset 0 0 0 2px transparent'
}

function Picture({ step }: { step: Step }) {
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center justify-center" style={{ width: PICTURE, height: PICTURE, borderRadius: 16, fontSize: 28, background: 'var(--fill-secondary)' }}>
      {step.status === 'done' ? <Icon name="check" size={24} /> : step.emoji ?? <Icon name="clock" size={24} />}
    </span>
  )
}

/** The number on the right: what is left of a running step, or when a waiting one starts. */
function Time({ step, now }: { step: Step; now: number }) {
  const running = step.status === 'running'
  const big = running ? timeLeft(step.endsAt, now) : step.status === 'waiting' ? step.startAt : null
  if (!big) return null
  return (
    <span className="flex shrink-0 flex-col items-end">
      <span className="font-semibold" style={{ fontSize: 'clamp(22px, 6vw, 26px)', lineHeight: 1.15, fontVariantNumeric: 'tabular-nums', color: running ? 'var(--system-green)' : 'var(--text-primary)' }}>{big}</span>
      <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{running ? `until ${clockTime(step.endsAt!)}` : `for ${step.minutes} min`}</span>
    </span>
  )
}

export function StepRow({ step, now: ticked, current, onStart, onFinish, onSwap }: StepRowProps) {
  // The page's clock ticks once a second, so a change can be newer than it: a 40 minute step never shows 40:01.
  const now = Math.max(ticked, step.updatedAt)
  const running = step.status === 'running'
  // One div with spans in it: a step is one row of text to a screen reader and to a search of the page.
  return (
    <div aria-current={current || undefined} className="flex flex-wrap items-center gap-3 p-3" style={{ borderRadius: 18, background: 'var(--bg-secondary)', boxShadow: ring(step, now, current), transition: 'box-shadow 400ms ease' }}>
      <Picture step={step} />
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <span className="font-semibold" style={{ fontSize: 17 }}><span>{step.title}</span></span>
        <span className="flex flex-wrap items-center gap-1">
          <Badge variant={running ? 'success' : 'default'} style={running ? undefined : CHIP}>{step.status}</Badge>
          {step.oven && <Badge style={CHIP}>oven</Badge>}
          {step.labelled && <Badge variant="success">labelled</Badge>}
        </span>
      </span>
      <Time step={step} now={now} />
      {step.status === 'waiting' && <Button variant="secondary" onClick={() => onStart(step.id)}>Start</Button>}
      {running && <Button variant="secondary" onClick={() => onFinish(step.id)}>Done</Button>}
      {step.status !== 'done' && (
        <span aria-hidden="true" className="w-full overflow-hidden" style={{ height: 6, borderRadius: 3, background: 'var(--fill-secondary)' }}>
          <span className="block h-full" style={{ width: `${progress(step, now) * 100}%`, minWidth: running ? 6 : 0, borderRadius: 3, background: 'var(--system-green)', transition: 'width 1s linear' }} />
        </span>
      )}
      {step.ingredients.map((ingredient) => (
        <Button key={ingredient} variant="ghost" size="sm" onClick={() => onSwap(step.id, ingredient)}>
          Swap {ingredient}?
        </Button>
      ))}
      {step.swap && <span className="w-full text-sm" style={{ color: 'var(--text-secondary)' }}>{step.swap}</span>}
    </div>
  )
}
