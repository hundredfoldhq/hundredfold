import fs from 'node:fs'
import path from 'node:path'

/** Two small apps for a sandbox gateway: one with a panel, settings and a server function in two files, one with only a
 *  page. Neither uses shared data. */

const icon = (fill: string, shape: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${fill}">${shape}</svg>`

const KITCHEN_TIMER = `import { AppLink, Button, Card, CardContent, CardHeader, CardTitle, React, type AppServerContext } from '@hundredfold/app'
import { label } from './label'

export const meta = { name: 'Kitchen timer', version: '0.1.0', icon: 'clock' }

export const settings = {
  minutes: { type: 'number', label: 'Default minutes', default: 10, min: 1, max: 120 },
  apiKey: { type: 'secret', label: 'API key' },
  notify: { type: 'url', label: 'Notify address' },
}

export const server = {
  async greet({ what }: { what: string }, ctx: AppServerContext): Promise<string> {
    await ctx.host.notify('Asked about ' + what, 'info')
    return label(what, ctx.settings.minutes as number)
  },
}

export default function KitchenTimer() {
  const [answer, setAnswer] = React.useState('')
  return (
    <Card>
      <CardHeader><CardTitle>Kitchen timer v1</CardTitle></CardHeader>
      <CardContent>
        <Button onClick={() => server.greet({ what: 'Oven' }).then(setAnswer, (error: Error) => setAnswer(error.message))}>Ask the gateway</Button>
        <p data-testid="answer">{answer}</p>
      </CardContent>
    </Card>
  )
}

export function Panel() {
  return (
    <div>
      <p>Timer panel v1</p>
      <AppLink to="/">Open full view</AppLink>
    </div>
  )
}
`

const LABEL = `export const label = (what: string, minutes: number): string => what + ': ' + minutes + ' min'
`

const UNIT_CONVERTER = `import { React } from '@hundredfold/app'

export const meta = { name: 'Unit converter', version: '0.1.0' }

export default function UnitConverter() {
  return <p>Unit converter page</p>
}
`

export const APPS: Record<string, Record<string, string>> = {
  'kitchen-timer': {
    'app.tsx': KITCHEN_TIMER,
    'label.ts': LABEL,
    'icon.svg': icon('currentColor', '<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm-1 4h2v5l4 2-1 2-5-3z" fill-rule="evenodd"/>'),
  },
  'unit-converter': {
    'app.tsx': UNIT_CONVERTER,
    'icon.svg': icon('#e11d48', '<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1" fill="#2563eb"/>'),
  },
}

export function writeApps(home: string): void {
  for (const [id, files] of Object.entries(APPS)) {
    const dir = path.join(home, 'apps', id)
    fs.mkdirSync(dir, { recursive: true })
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  }
}
