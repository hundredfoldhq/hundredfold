import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { EnginePicker } from "@/components/people/own-employees"
import type { MemberChoicesWire } from "@/lib/accounts-api"
import { engineDisplayName } from "@/lib/engine-names"

/* The engine and the model a board member picks for an employee, from what their owners ticked and nothing else (call C96): no prices, no accounts,
 * and no engine or model of the company's own. Changing the engine moves the model to one it offers. */

const LABEL = "text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-secondary)]"

/** What a new employee starts on: the first engine and its first model, so the form can be sent as it is. */
export function firstChoice(choices: MemberChoicesWire): { engine?: string; model?: string } {
  const first = choices.engines[0]
  return first ? { engine: first.engine, model: first.models[0] } : {}
}

export function memberEnginePicker(choices: MemberChoicesWire): EnginePicker {
  return function MemberEnginePicker({ value, onChange }) {
    const engine = choices.engines.find((one) => one.engine === value.engine)
    // An employee made on a model that has since been unticked still shows it, so that nothing looks changed that was not.
    const models = engine ? (value.model && !engine.models.includes(value.model) ? [value.model, ...engine.models] : engine.models) : []
    const engines = value.engine && !engine ? [{ engine: value.engine, models: [] as string[] }, ...choices.engines] : choices.engines
    return (
      <div className="grid gap-2 sm:grid-cols-2" data-testid="member-engine-picker">
        <div className="flex flex-col gap-1">
          <span className={LABEL}>Engine</span>
          <Select value={value.engine} onValueChange={(next) => onChange({ engine: next, model: choices.engines.find((one) => one.engine === next)?.models[0] })}>
            <SelectTrigger aria-label="Engine" className="max-md:h-11"><SelectValue placeholder="Choose an engine" /></SelectTrigger>
            <SelectContent>{engines.map((one) => <SelectItem key={one.engine} value={one.engine} textValue={engineDisplayName(one.engine)}>{engineDisplayName(one.engine)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <span className={LABEL}>Model</span>
          <Select value={value.model} onValueChange={(next) => onChange({ ...value, model: next })} disabled={models.length === 0}>
            <SelectTrigger aria-label="Model" className="max-md:h-11"><SelectValue placeholder="Choose a model" /></SelectTrigger>
            <SelectContent>{models.map((model) => <SelectItem key={model} value={model} textValue={model}>{model}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
    )
  }
}
