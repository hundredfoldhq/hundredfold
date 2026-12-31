/**
 * Stands in for the `shiki` package in the editor's build (`notesEditorSources()` in `vite.config.ts`). The package's
 * main entry lists every language and theme it has, and a build emits a file for each. The editor highlights here what
 * the app highlights elsewhere (`markdown-view.tsx`, whose `markup` is HTML and XML), in the editor's two themes.
 */
import type { BundledLanguageInfo } from 'shiki'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

export { createHighlighterCore } from 'shiki/core'

/**
 * The editor asks for the pattern engine that is WebAssembly, which the desktop and mobile apps' content security
 * policy refuses, and code was left plain there. It is given the one written in JavaScript instead, which also reads
 * what it can of a pattern it cannot read whole.
 */
export const createOnigurumaEngine = async () => createJavaScriptRegexEngine({ forgiving: true })

const language = (id: string, name: string, load: BundledLanguageInfo['import'], aliases?: string[]): BundledLanguageInfo => ({ id, name, import: load, aliases })

export const bundledLanguagesInfo: BundledLanguageInfo[] = [
  language('typescript', 'TypeScript', () => import('shiki/langs/typescript.mjs'), ['ts', 'cts', 'mts']),
  language('tsx', 'TSX', () => import('shiki/langs/tsx.mjs')),
  language('javascript', 'JavaScript', () => import('shiki/langs/javascript.mjs'), ['js', 'cjs', 'mjs']),
  language('jsx', 'JSX', () => import('shiki/langs/jsx.mjs')),
  language('python', 'Python', () => import('shiki/langs/python.mjs'), ['py']),
  language('ruby', 'Ruby', () => import('shiki/langs/ruby.mjs'), ['rb']),
  language('go', 'Go', () => import('shiki/langs/go.mjs')),
  language('rust', 'Rust', () => import('shiki/langs/rust.mjs'), ['rs']),
  language('java', 'Java', () => import('shiki/langs/java.mjs')),
  language('kotlin', 'Kotlin', () => import('shiki/langs/kotlin.mjs'), ['kt', 'kts']),
  language('swift', 'Swift', () => import('shiki/langs/swift.mjs')),
  language('c', 'C', () => import('shiki/langs/c.mjs')),
  language('cpp', 'C++', () => import('shiki/langs/cpp.mjs'), ['c++']),
  language('csharp', 'C#', () => import('shiki/langs/csharp.mjs'), ['c#', 'cs']),
  language('php', 'PHP', () => import('shiki/langs/php.mjs')),
  language('json', 'JSON', () => import('shiki/langs/json.mjs')),
  language('yaml', 'YAML', () => import('shiki/langs/yaml.mjs'), ['yml']),
  language('toml', 'TOML', () => import('shiki/langs/toml.mjs')),
  language('ini', 'INI', () => import('shiki/langs/ini.mjs'), ['properties']),
  language('shellscript', 'Shell', () => import('shiki/langs/shellscript.mjs'), ['bash', 'sh', 'shell', 'zsh']),
  language('css', 'CSS', () => import('shiki/langs/css.mjs')),
  language('scss', 'SCSS', () => import('shiki/langs/scss.mjs')),
  language('less', 'Less', () => import('shiki/langs/less.mjs')),
  language('html', 'HTML', () => import('shiki/langs/html.mjs')),
  language('xml', 'XML', () => import('shiki/langs/xml.mjs')),
  language('sql', 'SQL', () => import('shiki/langs/sql.mjs')),
  language('graphql', 'GraphQL', () => import('shiki/langs/graphql.mjs'), ['gql']),
  language('docker', 'Dockerfile', () => import('shiki/langs/docker.mjs'), ['dockerfile']),
  language('markdown', 'Markdown', () => import('shiki/langs/markdown.mjs'), ['md']),
]

/** What the maths editor highlights with. Maths is left out, so nothing calls it. */
export const codeToTokensBase = async () => []
