import { beforeEach, describe, expect, it, vi } from 'vitest'

const fetched = vi.hoisted(() => ({ urls: [] as string[], answer: { status: 200, body: '' } }))
vi.mock('@/lib/auth', () => ({
  authFetch: async (url: string) => {
    fetched.urls.push(url)
    return { ok: fetched.answer.status === 200, status: fetched.answer.status, text: async () => fetched.answer.body }
  },
}))
vi.mock('@/apps/sdk/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/apps/sdk/runtime')>()
  return { ...actual, installPluginSdk: async () => undefined, sdkImportMap: () => ({ react: 'blob:react', 'react/jsx-runtime': 'blob:jsx', '@hundredfold/plugin-sdk': 'blob:plugin' }) }
})

import { appModuleRequested, clearAppModules, clientUrl, importAppModule, loadAppModule, rewriteSpecifiers, unsupportedImports } from '../loader'

const MAP = { '@hundredfold/app': 'blob:app', react: 'blob:react', 'react/jsx-runtime': 'blob:jsx' }

beforeEach(() => {
  fetched.urls = []
  fetched.answer = { status: 200, body: '' }
  clearAppModules()
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:fake')
})

describe('the import rewrite', () => {
  it('points the three allowed specifiers at their shims, static and dynamic', () => {
    const source = `import { shared } from '@hundredfold/app'\nimport React from "react"\nimport { jsx } from 'react/jsx-runtime'\nconst more = import('@hundredfold/app')`
    expect(rewriteSpecifiers(source, MAP)).toBe(`import { shared } from 'blob:app'\nimport React from "blob:react"\nimport { jsx } from 'blob:jsx'\nconst more = import('blob:app')`)
  })

  it('leaves string literals and comments that merely name a specifier alone', () => {
    const source = `// import x from 'react'\nconst label = 'react'\nnotify('@hundredfold/app')`
    expect(rewriteSpecifiers(source, MAP)).toBe(source)
  })

  it('does not treat a name on the object prototype as an allowed specifier', () => {
    expect(unsupportedImports(`import x from 'constructor'`, MAP)).toEqual(['constructor'])
    expect(rewriteSpecifiers(`import x from 'constructor'`, MAP)).toBe(`import x from 'constructor'`)
  })

  it('names every bare specifier the page cannot import, and not relative or URL ones', () => {
    const source = `import a from 'lodash'\nimport b from '@hundredfold/plugin-sdk'\nimport c from './x.js'\nimport d from 'https://cdn.example/x.js'\nimport e from 'react'`
    expect(unsupportedImports(source, MAP).sort()).toEqual(['@hundredfold/plugin-sdk', 'lodash'])
  })
})

describe('fetching an app\'s browser half', () => {
  it('addresses the build, escaped, and the bare path when there is none', () => {
    expect(clientUrl('meal-prep', 'ab12')).toBe('/api/apps/meal-prep/client.js?build=ab12')
    expect(clientUrl('meal-prep', undefined)).toBe('/api/apps/meal-prep/client.js')
    expect(clientUrl('meal-prep', 'a&b=c')).toBe('/api/apps/meal-prep/client.js?build=a%26b%3Dc')
  })

  it('requests nothing until asked', () => {
    expect(fetched.urls).toEqual([])
    expect(appModuleRequested('meal-prep')).toBe(false)
  })

  it('refuses an id that is not an app id before any request', async () => {
    await expect(importAppModule('../etc', 'b')).rejects.toThrow(/not an app id/)
    expect(fetched.urls).toEqual([])
  })

  it('reports a refusal from the gateway as a failed fetch, naming the app', async () => {
    fetched.answer = { status: 404, body: '' }
    await expect(importAppModule('meal-prep', 'b1')).rejects.toThrow(/404.*meal-prep/)
  })
})

describe('loadAppModule', () => {
  it('does not keep a failed load, so opening the app again asks again', async () => {
    fetched.answer = { status: 500, body: '' }
    await expect(loadAppModule('meal-prep', 'b1')).rejects.toThrow()
    await expect(loadAppModule('meal-prep', 'b1')).rejects.toThrow()
    expect(fetched.urls).toEqual(['/api/apps/meal-prep/client.js?build=b1', '/api/apps/meal-prep/client.js?build=b1'])
    expect(appModuleRequested('meal-prep')).toBe(false)
  })

  it('shares one fetch between the panel and the full view of a build', async () => {
    fetched.answer = { status: 200, body: `import x from 'lodash'` }
    const first = loadAppModule('meal-prep', 'b1')
    const second = loadAppModule('meal-prep', 'b1')
    expect(first).toBe(second)
    await expect(first).rejects.toThrow(/lodash/)
    expect(fetched.urls).toHaveLength(1)
  })

  it('refuses a half that imports what the page cannot, and says which', async () => {
    fetched.answer = { status: 200, body: `import { a } from 'fs'\nexport default () => null` }
    await expect(importAppModule('meal-prep', 'b1')).rejects.toThrow(/imports fs/)
  })
})
