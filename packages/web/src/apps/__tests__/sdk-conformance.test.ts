import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as sdk from '@hundredfold/app'
import { ICONS } from '@/components/ui/icon'
import { queryClient } from '@/lib/query-client'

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

  it('exports the dashboard\u2019s UI primitives, so apps match the built-in views', () => {
    for (const name of ['Button', 'Card', 'CardContent', 'Dialog', 'Input', 'Select', 'Tabs', 'Textarea', 'Switch']) {
      expect(name in sdk).toBe(true)
    }
  })

  // One React and one query client: a second of either would give an app's page a dispatcher and a cache of its own.
  it('exports the dashboard\u2019s own instances', async () => {
    const react = await import('react')
    const runtime = await import('react/jsx-runtime')
    expect(sdk.React).toBe(react.default)
    expect(sdk.jsx).toBe(runtime.jsx)
    expect(sdk.jsxs).toBe(runtime.jsxs)
    expect(sdk.queryClient).toBe(queryClient)
  })

  // `IconName` is a hand-written union over a set the declarations cannot see, so the two drift when an icon is added.
  it('declares an icon name for every icon the set carries, and no others', () => {
    const union = /export type IconName =\s*([\s\S]*?)\n\n/.exec(declared)?.[1] ?? ''
    expect([...union.matchAll(/'([^']+)'/g)].map((match) => match[1]!).sort()).toEqual(Object.keys(ICONS).sort())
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
