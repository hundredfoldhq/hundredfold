// A browser component: the page imports it. It never imports the app's gateway files, and takes what it needs to do as
// props, so it does not import the entry file back.

import { Badge, Button, type Item } from '@hundredfold/app'
import { timeLeft, type Step } from '../steps'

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

export function StepRow({ step, now, current, onStart, onFinish, onSwap }: StepRowProps) {
  return (
    <div aria-current={current || undefined} className={`flex flex-wrap items-center gap-2 rounded-md px-2 py-1 ${current ? 'bg-[var(--fill-tertiary)]' : ''}`}>
      <span>{step.title}</span> {step.oven && <Badge>oven</Badge>} <Badge>{step.status}</Badge>
      {step.status === 'running' && <span>{timeLeft(step.endsAt, now)}</span>}
      {step.status === 'waiting' && <Button onClick={() => onStart(step.id)}>Start</Button>}
      {step.status === 'running' && <Button onClick={() => onFinish(step.id)}>Done</Button>}
      {step.ingredients.map((ingredient) => (
        <Button key={ingredient} variant="ghost" onClick={() => onSwap(step.id, ingredient)}>
          Swap {ingredient}?
        </Button>
      ))}
      {step.labelled && <Badge variant="success">labelled</Badge>}
      {step.swap && <div>{step.swap}</div>}
    </div>
  )
}
