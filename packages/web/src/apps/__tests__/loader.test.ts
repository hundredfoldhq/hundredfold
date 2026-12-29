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
  return { ...actual, sharedImportMap: () => ({ react: 'blob:react', 'react/jsx-runtime': 'blob:jsx' }) }
})

import { appModuleRequested, clearAppModules, clientUrl, importAppModule, importSpecifierRe, loadAppModule, rewriteSpecifiers } from '../loader'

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
    expect(rewriteSpecifiers(`import x from 'constructor'`, MAP)).toBe(`import x from 'constructor'`)
  })

  // The direction of the comment mask that would be a hole rather than a cosmetic slip: a regex literal carrying a
  // quote leaves the mask mid-string, and a real import masked away is one left pointing nowhere.
  it('still rewrites an import that follows a regex literal containing a quote', () => {
    expect(rewriteSpecifiers(`const re = /['"]/g;\nimport x from 'react';`, MAP)).toBe(`const re = /['"]/g;\nimport x from 'blob:react';`)
  })

  // The anchor is the whole safety property: widen it and a matching string literal starts getting rewritten.
  it('uses the regex hermes uses, byte for byte', () => {
    expect(importSpecifierRe().source).toBe(String.raw`(from\s*|import\s*\(\s*|import\s+)(['"])([^'"]+)\2`)
    expect(importSpecifierRe().flags).toBe('g')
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
    fetched.answer = { status: 200, body: `export default () => null` }
    const first = loadAppModule('meal-prep', 'b1')
    const second = loadAppModule('meal-prep', 'b1')
    expect(first).toBe(second)
    await expect(first).rejects.toThrow()
    expect(fetched.urls).toHaveLength(1)
  })

  // The gateway judges an app's imports from its build. A string that reads like one must not get the app refused.
  it.each([
    `const parts = ["Copied from ", source, "."]`,
    `const value = formData.get('from') ?? ''`,
  ])('does not refuse a half for text that reads like an import: %s', async (body) => {
    fetched.answer = { status: 200, body }
    // The blob cannot be imported under jsdom, so the load still rejects; it must be the import that did, not a refusal.
    await expect(importAppModule('meal-prep', 'b1')).rejects.toThrow(/failed to load(?!.*cannot import)/)
  })
})
