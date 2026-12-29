import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

// A release build of the Android app is minified. A method that only Rust calls, by
// name over JNI, has no caller R8 can see, so without a keep rule it is renamed or
// removed and the call fails at run time. Debug builds are not minified and hide it.

const root = fileURLToPath(new URL("./src-tauri/", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")
const uncommented = (source: string) => source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")

const bridgeClass = "run.hundredfold.shell.voice.VoiceBridge"
const rust = uncommented(read("src/android.rs"))
const kotlin = uncommented(
  read(`gen/android/app/src/main/java/${bridgeClass.replaceAll(".", "/")}.kt`),
)
const rules = read("gen/android/app/proguard-rules.pro").replace(/#.*$/gm, "")

/** `name(signature)` of every bridge method `android.rs` asks the JVM for. */
function calledFromRust(): string[] {
  const calls: string[] = []
  // `.call(..)` is the helper; `call_method(..)` is the JNI lookup it and the array calls use.
  for (const match of rust.matchAll(/(?:\.call|\bcall_method)\s*\(\s*/g)) {
    const rest = rust.slice(match.index + match[0].length)
    const object = match[0].includes("call_method") ? /^&bridge\.object\s*,\s*/.exec(rest) : [""]
    const args = object ? rest.slice(object[0].length) : rest
    // The helper's own lookup passes its arguments through.
    if (object && /^name\s*,\s*signature\b/.test(args)) continue
    const literal = object && /^"(\w+)"\s*,\s*"([^"]+)"/.exec(args)
    // A call this cannot read is a method it cannot check: teach it the new shape.
    if (!literal) throw new Error(`unreadable JNI call in android.rs: ${rest.slice(0, 80)}`)
    calls.push(`${literal[1]}${literal[2]}`)
  }
  return [...new Set(calls)].sort()
}

/** `name(signature)` of every public `Unit` method of the bridge class itself. */
function declaredByBridge(): string[] {
  const jni: Record<string, string> = { Boolean: "Z", Int: "I", Float: "F", ByteArray: "[B" }
  const body = kotlin.slice(0, kotlin.indexOf("companion object"))
  const plain = body.replace(/@\w+(\([^()]*\))?/g, "")
  return [...plain.matchAll(/^ {4}fun (\w+)\(([^)]*)\)\s*\{/gm)].map(([, name, params]) => {
    const types = params
      .split(",")
      .filter((param) => param.trim())
      .map((param) => jni[param.split(":")[1].trim()] ?? "?")
    return `${name}(${types.join("")})V`
  })
}

/** Classes whose every public method `proguard-rules.pro` keeps under its own name. */
const keptWhole = [...rules.matchAll(/-keep\s+class\s+([\w.]+)\s*\{\s*public\s+<methods>;\s*\}/g)].map(
  (match) => match[1],
)

describe("Android release build", () => {
  it("keeps the class Rust calls by name", () => {
    expect(keptWhole).toContain(bridgeClass)
  })

  it("has every method Rust calls as a public method of that class", () => {
    const called = calledFromRust()
    expect(called).toContain("start(Z)V")
    expect(called).toContain("play(I[B)V")
    expect(declaredByBridge()).toEqual(expect.arrayContaining(called))
  })

  it("calls Kotlin by name from android.rs only", () => {
    const callers = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".rs"))
      .filter((file) => /\bcall(_static)?_method\s*\(/.test(uncommented(read(join("src", file)))))
    expect(callers).toEqual(["android.rs"])
  })
})
