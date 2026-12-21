import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as sdk from '@hundredfold/app'

/**
 * `@hundredfold/app` is typed by the hand-written declarations in the gateway package, which an app is checked against.
 * Every value they declare must exist at runtime, or an app that type-checks would fail to load in the page.
 */
const DECLARATIONS = path.resolve(__dirname, '../../../../hundredfold/app-sdk')
const declared = ['index.d.ts', 'ui.d.ts', 'host.d.ts']
  .map((file) => readFileSync(path.join(DECLARATIONS, file), 'utf8'))
  .join('\n')

const values = [...declared.matchAll(/^export declare (?:const|function|class) (\w+)/gm)].map((match) => match[1]!)

describe('@hundredfold/app', () => {
  it('declares values to check against', () => {
    expect(values).toEqual(expect.arrayContaining(['shared', 'useShared', 'AppLink', 'openTab', 'useAppPath', 'internal', 'React', 'host']))
  })

  it.each([...new Set(values)])('exports %s', (name) => {
    expect(name in sdk, `${name} is declared in app-sdk but not exported`).toBe(true)
  })

  it('exports the UI primitives of the plugin SDK, so apps match the built-in views', () => {
    for (const name of ['Button', 'Card', 'CardContent', 'Dialog', 'Input', 'Select', 'Tabs', 'Textarea', 'Switch']) {
      expect(name in sdk).toBe(true)
    }
  })

  it('internal returns the function it is given', () => {
    const fn = () => 1
    expect(sdk.internal(fn)).toBe(fn)
  })

  it('binds shared and openTab to one app and leaves them unusable for any other importer', () => {
    expect(() => sdk.shared.list('steps')).toThrow(/only available to an app/)
    expect(() => (sdk.openTab as () => void)()).toThrow(/only available to an app/)
    const bound = sdk.appSdkFor('meal-prep', { ...sdk }) as unknown as typeof sdk
    expect(() => bound.shared.list('steps')).not.toThrow()
    expect(() => bound.shared.list('not a key!')).toThrow(/shared key/)
  })
})
