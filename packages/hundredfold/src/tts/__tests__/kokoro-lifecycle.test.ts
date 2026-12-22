/**
 * The read-aloud sidecar must not outlive the gateway that started it. These run the real
 * `kokoro_sidecar.py` as a real process (with an empty stand-in for numpy, and no models: the
 * one synthesis that starts it fails, and the process stays up, as after any failed request).
 * The "gateway" is a separate node process running the real engine, so that it can be killed.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

const here = path.dirname(fileURLToPath(import.meta.url))
const python = ["python3", "python"].find((name) => spawnSync(name, ["-c", "import sys; sys.exit(sys.version_info < (3, 10))"], { stdio: "ignore" }).status === 0)

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until<T>(what: string, read: () => T | undefined | false, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe.skipIf(!python || process.platform === "win32")("read-aloud sidecar lifetime", () => {
  let root: string
  let pidFile: string
  let gatewayScript: string
  let gateway: ChildProcess | null = null
  let sidecar = 0

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "kokoro-life-"))
    pidFile = path.join(root, "sidecar.pid")
    const modelDir = path.join(root, "model")
    const stubs = path.join(root, "stubs")
    fs.mkdirSync(path.join(modelDir, "venv", "bin"), { recursive: true })
    fs.mkdirSync(stubs)
    fs.writeFileSync(path.join(stubs, "numpy.py"), "")
    fs.writeFileSync(path.join(modelDir, "kokoro-v1.0.onnx"), "")
    fs.writeFileSync(path.join(modelDir, "voices-v1.0.bin"), "")
    // `exec` keeps the pid, so what the wrapper records is the sidecar's own.
    fs.writeFileSync(
      path.join(modelDir, "venv", "bin", "python"),
      `#!/bin/sh\necho $$ > '${pidFile}'\nPYTHONPATH='${stubs}' PYTHONDONTWRITEBYTECODE=1 exec ${python} "$@"\n`,
      { mode: 0o755 },
    )

    const bundle = path.join(root, "bundle")
    await build({
      stdin: {
        contents: `
          import { getTts, shutdownTts } from "../tts-stream.js"
          const tts = getTts({ modelDir: ${JSON.stringify(modelDir)} })
          await tts.warm()
          process.on("message", (what) => {
            if (what === "shutdown") shutdownTts()
            if (what === "exit") process.exit(0)
          })
          process.send("started")
        `,
        resolveDir: here,
        loader: "ts",
      },
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: path.join(bundle, "gateway.mjs"),
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      logLevel: "silent",
    })
    // The engine looks for the sidecar beside its own module.
    fs.copyFileSync(path.join(here, "..", "kokoro_sidecar.py"), path.join(bundle, "kokoro_sidecar.py"))
    gatewayScript = path.join(bundle, "gateway.mjs")
  })

  afterEach(() => {
    gateway?.kill("SIGKILL")
    gateway = null
    if (sidecar && alive(sidecar)) process.kill(sidecar, "SIGKILL")
    sidecar = 0
    fs.rmSync(pidFile, { force: true })
  })

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  async function startGateway(): Promise<ChildProcess> {
    const child = spawn(process.execPath, [gatewayScript], {
      env: { ...process.env, HUNDREDFOLD_HOME: path.join(root, "home") },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    })
    gateway = child
    await new Promise<void>((resolve, reject) => {
      child.once("message", () => resolve())
      child.once("exit", (code) => reject(new Error(`the gateway stand-in exited (${code})`)))
    })
    sidecar = Number(fs.readFileSync(pidFile, "utf8"))
    expect(alive(sidecar)).toBe(true)
    return child
  }

  const sidecarGone = () => until("the sidecar to exit", () => !alive(sidecar))

  it("exits when the gateway is killed", async () => {
    const child = await startGateway()
    child.kill("SIGKILL")
    await sidecarGone()
  }, 60_000)

  it("exits when the gateway exits without stopping it", async () => {
    const child = await startGateway()
    child.send("exit")
    await sidecarGone()
  }, 60_000)

  it("is stopped by shutdownTts while the gateway is still running", async () => {
    const child = await startGateway()
    child.send("shutdown")
    await sidecarGone()
    expect(child.exitCode).toBeNull()
  }, 60_000)
})
