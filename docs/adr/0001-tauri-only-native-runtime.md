# ADR 0001: Tauri is the only native runtime

- Status: accepted
- Date: 2026-08-18
- Decision owners: platform team

## Context

Hundredfold previously carried separate desktop and iOS shell packages. That split
duplicated runtime detection, build systems, application metadata, and security
assumptions. The iOS shell also loaded a gateway page remotely, which made the
gateway origin both UI host and data authority.

## Decision

`packages/shell` is the only native application package. It uses Tauri 2 for
macOS, iOS, and Android. The shared Rust application entry point is
`src-tauri/src/lib.rs`; desktop calls it from `main.rs`, while mobile frameworks
load its `mobile_entry_point` library target. Generated Apple and Android
projects are committed under `src-tauri/gen/`.

The former native runtime, adapter, dependencies, and package are deleted. New
native platform work extends this shell instead of adding another container.

## Consequences

- One bundled frontend and one native security boundary serve every target.
- Desktop-only menu, window-state, display, and probe code is compiled only on
  desktop.
- iOS and Android projects can be initialized and reviewed without claiming
  device execution, signing, or store readiness.
- Android secure credential persistence remains a release blocker. The keyring
  build enables the Apple backend only, so on Android the crate falls back to an
  in-process store: pairing reports success and the credential dies with the
  process. A real platform backend has to land before Android ships.

## Amendment (2026-12-14): desktop means macOS, Windows and Linux

The desktop target is the same shell on all three desktop operating systems, not macOS
alone. It stays one package and one Tauri entry point: the desktop installers
(`desktop:build`, the `desktop` workflow) and the browser-style tab shortcuts are
extensions of `packages/shell`, and no second container was added. Credential storage is
unchanged: Apple platforms use Keychain, everywhere else the pairing lives in memory for
the life of the process, so a Windows or Linux desktop pairs again on each launch until an
OS-backed store is added.
