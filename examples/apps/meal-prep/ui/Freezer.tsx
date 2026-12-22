// What is in the freezer, a card of its own below the steps. Shown once there is something in it.

import { Badge, Card, CardContent, CardHeader, CardTitle } from '@hundredfold/app'
import type { FreezerEntry } from '../steps'

const day = (cookedOn: string) => new Date(`${cookedOn}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

export function Freezer({ meals }: { meals: Record<string, FreezerEntry> }) {
  const entries = Object.entries(meals)
  if (entries.length === 0) return null
  return (
    <Card>
      <CardHeader><CardTitle>In the freezer</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3">
        {entries.map(([meal, entry]) => (
          <div key={meal} className="flex items-center gap-3">
            <span className="min-w-0 flex-1">{meal}</span>
            <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{day(entry.cookedOn)}</span>
            <Badge>{entry.portions === 1 ? '1 portion' : `${entry.portions} portions`}</Badge>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
