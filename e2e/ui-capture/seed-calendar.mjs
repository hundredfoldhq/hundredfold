// The calendar screens' sandbox (screens-calendar.mjs): the instance's calendar on, and Notes with it, so the phone
// shows Notes moved into More.
import fs from 'node:fs'
import path from 'node:path'

export function writeCalendar(home) {
  const file = path.join(home, 'config.yaml')
  const yaml = fs.readFileSync(file, 'utf8')
  const withNotes = /^\s+notesEnabled:/m.test(yaml)
    ? yaml.replace(/^(\s+notesEnabled:).*$/m, '$1 true')
    : yaml.replace(/^gateway:\s*$/m, 'gateway:\n  notesEnabled: true')
  fs.writeFileSync(file, `${withNotes.replace(/\n*$/, '')}\n\ncalendar:\n  enabled: true\n`)
}
