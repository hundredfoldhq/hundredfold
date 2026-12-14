import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { assertBackups, parseArgs } from "../upgrade-verify.mjs"
import {
  NONCE_FILE,
  PROTECTED_PORTS,
  assertShippedSkillsConverged,
  buildEnvironment,
  deriveScenarioPort,
  hashUpgradeSurface,
  installTarball,
  run,
} from "../upgrade-verify-lib.mjs"
import { LEGACY, OLD } from "../legacy-names.mjs";

const entrypoint = fileURLToPath(new URL("../upgrade-verify.mjs", import.meta.url))

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "upgrade-verify-test-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

test("candidate backup validation ignores baseline backups but requires one complete candidate backup", (t) => {
  const home = temporaryRoot(t)
  const root = path.join(home, ".migration-backups")
  const baseline = path.join(root, "1.0.0-2026-01-01T00-00-00-000Z")
  const candidate = path.join(root, "1.0.1-2026-01-01T00-00-01-000Z")
  const bytes = Buffer.from("pre-upgrade config\n")
  const copies = [{ file: path.join(home, "config.yaml"), bytes }]
  fs.mkdirSync(baseline, { recursive: true })
  fs.writeFileSync(path.join(baseline, "config.yaml"), bytes)
  assert.throws(() => assertBackups(home, "1.0.1", [], copies), /candidate 1\.0\.1, found 0/)

  fs.mkdirSync(candidate)
  assert.throws(() => assertBackups(home, "1.0.1", [], copies), /pre-upgrade bytes for config.yaml/)
  fs.writeFileSync(path.join(candidate, "config.yaml"), "wrong bytes")
  assert.throws(() => assertBackups(home, "1.0.1", [], copies), /pre-upgrade bytes for config.yaml/)
  fs.writeFileSync(path.join(candidate, "config.yaml"), bytes)
  assert.throws(() => assertBackups(home, "1.0.1", ["retired"], copies), /missing retired skill retired/)
  fs.mkdirSync(path.join(candidate, "skills", "retired"), { recursive: true })
  fs.writeFileSync(path.join(candidate, "skills", "retired", "SKILL.md"), "old skill")
  assert.equal(assertBackups(home, "1.0.1", ["retired"], copies), candidate)

  fs.mkdirSync(path.join(root, "1.0.1-2026-01-01T00-00-02-000Z"))
  assert.throws(() => assertBackups(home, "1.0.1", [], copies), /candidate 1\.0\.1, found 2/)
})

test("tarball installs run lifecycle scripts even when the caller disables them", { skip: process.platform === "win32" }, (t) => {
  const root = temporaryRoot(t)
  const source = path.join(root, "source")
  fs.mkdirSync(source)
  fs.writeFileSync(path.join(source, "package.json"), JSON.stringify({
    name: `${OLD.codename}-cli`, version: "1.0.0",
    scripts: { install: "node install.cjs" },
  }))
  fs.writeFileSync(path.join(source, "install.cjs"), `
    const fs = require('node:fs');
    fs.mkdirSync('dist/bin', { recursive: true });
    fs.writeFileSync('dist/bin/${OLD.codename}.js', 'console.log("lifecycle artifact loaded")');
  `)
  const layout = buildEnvironment(root, "lifecycle", 23456)
  run("npm", ["pack", source, "--pack-destination", root], { env: layout.env })
  const installed = installTarball(path.join(root, `${OLD.codename}-cli-1.0.0.tgz`), layout.prefix, {
    ...layout.env, npm_config_ignore_scripts: "true",
  })
  assert.equal(run(process.execPath, [installed.cli], { env: layout.env }), "lifecycle artifact loaded")
})

test("requires one exact candidate tarball", (t) => {
  const root = temporaryRoot(t)
  const tarball = path.join(root, "candidate.tgz")
  fs.writeFileSync(tarball, "candidate")
  assert.deepEqual(parseArgs(["--candidate-tarball", tarball]), { candidateTarball: tarball })
  assert.throws(() => parseArgs([]), /candidate-tarball is required/)
  assert.throws(() => parseArgs(["--candidate-tarball", path.join(root, "missing.tgz")]), /does not exist/)
  assert.throws(() => parseArgs(["--scenario", "stock"]), /unknown argument/)
})

test("scenario environment exports legacy-prefixed home and path variables for the published baseline", (t) => {
  const root = temporaryRoot(t)
  const layout = buildEnvironment(root, "stock", 23457)
  assert.equal(layout.env.HUNDREDFOLD_HOME, layout.home)
  for (const prefix of LEGACY.envPrefixes) {
    assert.equal(layout.env[`${prefix}_HOME`], layout.home, `${prefix}_HOME`)
    assert.equal(layout.env[`${prefix}_INSTANCE`], layout.env.HUNDREDFOLD_INSTANCE, `${prefix}_INSTANCE`)
    assert.equal(layout.env[`${prefix}_LOG_DIR`], layout.env.HUNDREDFOLD_LOG_DIR, `${prefix}_LOG_DIR`)
    assert.equal(layout.env[`${prefix}_REGISTRY_PATH`], layout.env.HUNDREDFOLD_REGISTRY_PATH, `${prefix}_REGISTRY_PATH`)
  }
})

test("derives stable scenario-specific ports from the disposable nonce", (t) => {
  const root = temporaryRoot(t)
  fs.writeFileSync(path.join(root, NONCE_FILE), "fixed-nonce\n")
  const stock = deriveScenarioPort(root, "stock")
  assert.equal(stock, deriveScenarioPort(root, "stock"))
  assert.notEqual(stock, deriveScenarioPort(root, "customized"))
  assert.ok(stock >= 20_000 && stock < 40_000)
  assert.equal(PROTECTED_PORTS.has(stock), false)
})

test("candidate template comparison proves exact convergence", (t) => {
  const root = temporaryRoot(t)
  const template = path.join(root, "candidate", "template", "skills", "example")
  const installed = path.join(root, "home", "skills", "example")
  fs.mkdirSync(template, { recursive: true })
  fs.mkdirSync(installed, { recursive: true })
  fs.writeFileSync(path.join(template, "SKILL.md"), "# {{portalName}}\nslug={{portalSlug}}\n")
  fs.writeFileSync(path.join(installed, "SKILL.md"), `# ${OLD.title}\nslug=${OLD.codename}\n`)
  assert.doesNotThrow(() => assertShippedSkillsConverged(path.join(root, "home"), path.join(root, "candidate"), ["example"]))
  fs.writeFileSync(path.join(installed, "SKILL.md"), "stale\n")
  assert.throws(
    () => assertShippedSkillsConverged(path.join(root, "home"), path.join(root, "candidate"), ["example"]),
    /was not rewritten to candidate bytes/,
  )
})

test("idempotency surface includes skills, receipt, version, and backups", (t) => {
  const home = temporaryRoot(t)
  for (const file of ["skills/example/SKILL.md", `.${OLD.codename}-template-skills.json`, "config.yaml", ".migration-backups/run/config.yaml"]) {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true })
    fs.writeFileSync(path.join(home, file), `${file}\n`)
  }
  const before = hashUpgradeSurface(home)
  assert.deepEqual(hashUpgradeSurface(home), before)
  fs.appendFileSync(path.join(home, "config.yaml"), "changed\n")
  assert.notDeepEqual(hashUpgradeSurface(home), before)
})

test("standalone verifier never imports the retired migration harness", () => {
  const source = fs.readFileSync(entrypoint, "utf8")
  assert.doesNotMatch(source, /upgrade-lab\/run|migrations\/(service|snapshot|completion)\.js|getPendingInstanceMigration/)
  assert.match(source, /published \$\{BASELINE_PACKAGE\}@/)
  assert.match(source, /candidate-second-boot/)
})
