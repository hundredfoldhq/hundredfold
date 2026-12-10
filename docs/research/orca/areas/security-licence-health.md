# Area E: security, privacy, licence, pricing, health, architecture

Orca = `<orca-checkout>` @ 9e411c21ad2 (v1.4.304, 2026-12-10). Hundredfold = origin/main @ d75184a8d. Paths below are repo-relative unless prefixed `orca:` / `hf:`.

## 1. Summary
- Orca is an Electron desktop app with an opt-in-by-banner PostHog telemetry layer, a hosted cloud (relay, push, connectors) and an MDM/org-sign-in enterprise path; Hundredfold is a self-hosted Node gateway with no telemetry and no hosted service.
- Same licence family (both MIT); Orca is single-owner copyright (Lovecast Inc.), Hundredfold carries the Jinn upstream copyright plus its own. Neither has a CLA found.
- Orca's health is an order of magnitude larger: 171.5k stars [ran], ~1,037 contributors [ran], 1,221 tags, ~9.7k commits in 30 days vs Hundredfold's 976 commits / 22 contributors in 30 days.
- Orca's supply-chain and release hygiene is far ahead (signed mac/Windows installers, SignPath, dependency-security CI gate, Trivy/OSV/Semgrep review of its cloud); Hundredfold has npm Trusted Publishing (OIDC, no stored token) but no dependabot/audit gate and no SECURITY.md.
- Security posture differs by design: Orca defaults agents to permission-bypass and documents "not a security sandbox"; Hundredfold has accounts, invites, grants and department scoping that Orca has no equivalent of for multi-person use.

## 2. Matrix rows

| Area | Orca | Hundredfold | Edge | Sources |
|---|---|---|---|---|
| Agent sandboxing / permissions | None: a worktree "is an isolated checkout, not a security sandbox"; new launches pre-fill each CLI's permission-bypass flag (`--dangerously-skip-permissions`, `--yolo` ...). Chat permission modes Ask / Accept edits / Approve for me / Full access; default is Full access | Drives engine CLIs; Claude has a permission-prompt bridge; plugins "error isolation, not a sandbox"; Docker guide names the blast radius | Tie (neither sandboxes; Orca documents bypass-by-default loudly) | orca:docs/site/content/docs/agents/supported.mdx:11-19 [read-docs]; orca:docs/site/content/docs/bots/security.mdx [read-docs]; hf:packages/hundredfold/src/engines/claude-permission-prompt.ts [read-code]; hf:docs/plugins.md:7,319-327 [read-code]; hf:README.md:102 [read-code] |
| Secrets handling | Per-project secrets in OS keychain / Electron safeStorage, AWS Secrets Manager or 1Password, injected into the child env at spawn, never in `.env`; falls back to plaintext API-key file when safeStorage is unavailable (logged) | Engine logins live in the engines' own CLIs and home directories; no secrets vault in the gateway found | Orca | orca:docs/site/content/docs/model/secrets-and-environment.mdx [read-docs]; orca:src/main/credentials/encrypted-api-key-file-store.ts:172 [read-code]; hf: no vault file found by grep (absence, see Not checked) |
| Network exposure | Hook listener binds 127.0.0.1; local build feed 127.0.0.1 (ephemeral); `orca serve` remote server binds an interface (`--bind`, default all for mobile pairing) and docs say never expose to internet; bots use outbound connection to Orca Cloud so "no open port" | Gateway `config.gateway.host \|\| "127.0.0.1"` on port 7777; container binds 0.0.0.0 and requires auth + pairing code | Tie | orca:src/shared/agent-hook-listener/transport/agent-hook-startup.ts:78 [read-code]; orca:src/main/local-builds/local-build-feed-server.ts:65 [read-code]; orca:docs/site/content/docs/remote-servers.mdx:132,155-162 [read-docs]; hf:packages/hundredfold/src/gateway/server.ts:481,1245 [read-code]; hf:README.md:100 [read-code] |
| Mobile pairing / relay | Pairing code (10 min mobile / 1 h runtime), per-device token persists until revoked; relay splices two outbound WebSockets, desktop authenticates with an X25519 key (encrypted challenge, 24 h session); payload E2E, metadata visible to the service; revocation not instant when host offline; push gateway holds APNs key | Mobile/native shell with per-origin gateway profiles; no relay: direct to your gateway | Orca on reach; Hundredfold on no third-party metadata | orca:docs/site/content/docs/mobile.mdx:57-81 [read-docs]; orca:cloud/README.md:1-40 [read-docs]; hf:docs/adr/0003-native-multi-instance-auth.md [read-code] |
| Auth and accounts | Optional Orca account (needed for Relay and connectors); org sign-in enforceable by MDM (`requireSignIn`, `allowedOrgIds`, `ssoDomainHint`, offline grace 72 h) | Local accounts: owner, members, invites, login-attempt limits, grants, per-department scoping; fresh gateways have auth on, single-use 60 s URL-fragment bootstrap for localhost; Telegram auth | Hundredfold for in-house multi-user; Orca for org SSO | orca:docs/site/content/docs/managed-configuration.mdx:1-25 [read-docs]; hf:docs/superpowers/plans/2026-07-20-gateway-auth-default.md [read-code]; hf:packages/hundredfold/src/accounts/__tests__/{invites,login-attempts,hardening}.test.ts [read-code] |
| Runs as which user | The desktop user, full access to their files/accounts; remote server and `orcad` as the host user; no privilege separation | The gateway user; engine CLIs spawned as that user | Tie | orca:docs/site/content/docs/bots/security.mdx [read-docs]; hf:README.md:159 [read-code] |
| Privacy / telemetry | PostHog (`posthog-node`) product telemetry with random install/session IDs; consent: pending banner until opt-in, `DO_NOT_TRACK`, `ORCA_TELEMETRY_DISABLED`, any CI env var, MDM `disableTelemetry` all disable; docs say no prompts/paths/repo names sent; source IP reaches PostHog; separate cloud data flows (relay metadata, push tokens, connector bodies kept up to 7 days) | No analytics SDK; grep for posthog/sentry/analytics/telemetry in gateway+web src finds only engine-quota "telemetry" comments | Hundredfold (nothing sent) | orca:src/main/telemetry/consent.ts:56-96 [read-code]; orca:package.json:359 [read-code]; orca:docs/site/content/docs/telemetry.mdx [read-docs]; hf: `git grep -nE 'posthog\|sentry\|telemetry\|analytics' origin/main -- packages/hundredfold/src packages/web/src package.json` [ran] |
| Crash reporting | Local crash-report/minidump/breadcrumb subsystem; raw errors stay local unless a diagnostic bundle is shared | Logs only | Orca on tooling | orca:src/main/crash-reporting/ [read-code]; orca:telemetry.mdx [read-docs] |
| Supply chain: dependency audit | `check:dependencies` + `dependency-security.yml` on any manifest/lockfile/patch change and at release; audit tools run via pinned runner; exception file; cargo-deny; dependabot monthly (ripgrep pin only, others manual); cloud: pnpm audit, OSV, Trivy, Gitleaks, Semgrep, dated findings JSON | CI: frozen lockfile, typecheck, lint, footguns diff gate, unit tests on OS matrix, docker build + PTY smoke; no dependency audit job, no dependabot, no SECURITY.md | Orca | orca:package.json (`check:dependencies`) [read-code]; orca:.github/workflows/dependency-security.yml [read-code]; orca:.github/dependabot.yml [read-code]; orca:cloud/docs/relay-security-2026-10-21.md [read-docs]; hf:.github/workflows/ci.yml [read-code] |
| Signing / notarization | macOS signed (CSC cert) + notarized in release workflow; Windows signed via SignPath Foundation; Linux AppImage/deb/rpm; `orca-server-sha256sums.txt` published | npm package published by tag via Trusted Publishing (OIDC, no stored npm token), tag must equal package version and repo identity checked; no provenance flag seen | Orca for binaries; Hundredfold's publish hygiene is good for npm | orca:.github/workflows/release-mac-build.yml:145-149,317-323 [read-code]; orca:config/electron-builder.config.cjs:859-864 [read-code]; gh release assets v1.4.304 [ran]; hf:.github/workflows/publish-npm.yml:1-60 [read-code] |
| Auto-update integrity | electron-updater with `provider: github`, rollout/nudge/handoff modules, `latest*.yml` + blockmaps; integrity rests on signed installers + manifest hashes | `hundredfold upgrade` via npm / formula bump; no updater service | Orca | orca:config/electron-builder.config.cjs:1117 [read-code]; orca:src/main/updater/ [read-code]; hf:.github/workflows/bump-formula.yml [read-code] |
| Licence | MIT, Copyright 2026 Lovecast Inc.; one LICENSE at root, cloud/ stated to be under the root MIT; vendored third-party licences under `resources/licenses` | MIT, "Jinn Contributors" + "Hundredfold contributors"; NOTICE credits upstream hristo2612/jinn; package.json `license: MIT` | Tie | orca:LICENSE:1-3; orca:cloud/README.md:9; hf:LICENSE:1-4; hf:NOTICE; hf:packages/hundredfold/package.json:6 [read-code]; GitHub API license MIT for both [ran] |
| CLA / trademark / open core | No CLA text found in CONTRIBUTING; app is MIT but the hosted Orca Cloud (relay, push gateway deploy, connector service, accounts) is operated privately (`stablyai/orca-cloud`); enterprise = MDM + org sign-in + sales-led | None; fully self-hosted; no hosted tier | Hundredfold on openness; Orca is de-facto open core | orca:.github/CONTRIBUTING.md (grep CLA: no hit) [read-code]; orca:cloud/README.md:30-42 [read-docs]; https://orca.dev/enterprise [read-docs, search summary only] |
| Pricing / business model | Desktop free and MIT; Enterprise via sales, no price posted; paid cloud not found; Stably AI is the YC vendor behind it; funding of cloud costs not stated | Free; user supplies engine subscriptions/API keys (Claude via interactive PTY bills a Max/Pro subscription; Hermes per token) | Tie (different models) | WebSearch summary of orca.dev terms/enterprise [read-docs, third party]; hf:README.md:185,233 [read-code] |
| Project health: stars/forks | 171,533 stars, 11,010 forks, 12,663 open issues+PRs, created 2026-03-17, pushed 2026-12-10 | 1 star, 0 forks, created 2026-09-29 (repo moved from a private-ish origin; history older via upstream) | Orca | `gh api repos/stablyai/orca`, `gh api repos/hundredfoldhq/hundredfold` [ran] |
| Project health: contributors | ~1,037 (last page of `contributors?per_page=1&anon=true`) | ~22 | Orca | gh api contributors Link headers [ran] |
| Project health: cadence | 1,221 tags; 100 releases between 2026-09-27 and 2026-12-10 (~1.4/day); 1.4.304 published 2026-12-10 05:35Z; ~9.7k commits in last 30 days | 976 commits in last 30 days on origin/main; version 0.34.0 in package.json; local clone has 0 tags so release cadence not measured | Orca | `git tag`, `gh api releases` [ran]; orca:package.json shows version 1.4.214 (stamped at release, not trusted) |
| Tests / CI | 5,408 test files, 58 workflow files: unit, node-server, e2e, perf contracts, rust, mobile, computer-use e2e, evals, ratchets (many), lint (oxlint, ast-grep, react-doctor), cloud-verify | 1,876 test/spec files (ts/tsx/mjs), 5 workflows: ci (typecheck, lint, footguns, unit on OS matrix, coverage, web perf budget, docker + native PTY smoke, required-jobs gate), publish-npm, migration-bundle, pages, bump-formula; Playwright configs | Orca on breadth; Hundredfold ratio per file is healthy for its size | orca: `git ls-files` counts, `.github/workflows` [ran]; hf: `git ls-tree` counts, `.github/workflows/ci.yml` [ran/read-code] |
| Architecture / stack | Electron 45.6.1 + electron-vite + Vite 8 + React 19 + Zustand; main/preload/renderer/cli/wsl-guest; ~100 main-process feature dirs (git, ssh, browser, bots, plugins, native-chat, orcad, daemon, updater...); 18 native modules (27 Rust files) incl. computer-use per OS, terminal host, provider-exec; `mobile/` Expo app; `cloud/` pnpm workspace (relay, relay-edge, relay-fence-broker, relay-ingress, push, connector-wake; Postgres/SQLite, Cloud Run + Terraform); docs site; 44.5k tracked files | Node >=24 gateway (`packages/hundredfold`), web UI (React 19 + Vite 7, `packages/web`), native shell (`packages/shell`), shared `gateway-events`; SQLite via better-sqlite3, node-pty; Docker; Turborepo + pnpm; ~4.8k tracked files | Orca on breadth; Hundredfold simpler to operate (one daemon, no Electron) | orca:package.json:251,327-398; orca:`ls src/main native cloud mobile` [ran]; hf:package.json, packages/hundredfold/package.json:46,56 [read-code] |

## 3. Orca has, we don't / We have, Orca doesn't / Both, one better

**Orca has, we don't**
- Signed + notarized desktop installers, SignPath for Windows, SHA256 sums for server tarballs [read-code, ran on release asset list].
- Dependency-security CI gate on every manifest/lockfile change, plus dated cloud security review (Trivy, OSV, Gitleaks, Semgrep) [read-code].
- Org-level controls: MDM policy (disable telemetry, require sign-in, allowed orgs, SSO hint) [read-docs].
- Per-project secrets via keychain/AWS/1Password [read-docs].
- Hosted relay for mobile (E2E payload, outbound-only), push gateway, connector service [read-docs].
- SECURITY.md with private vulnerability reporting [read-code].
- Crash-reporting subsystem with local-only raw errors [read-code].
- Computer-use native modules per OS (cross-area, area for another researcher) [read-code].

**We have, Orca doesn't**
- Zero telemetry/analytics and zero hosted dependency; no data leaves the box except to the model providers [ran: grep].
- Multi-person accounts: owner, members, invites, grants, per-department scoping, board-level authority tests [read-code].
- Single-use, short-lived URL-fragment bootstrap for localhost auth; auth on by default on new gateways [read-code].
- npm Trusted Publishing with identity checks (no long-lived publish token) [read-code].
- Pure MIT with no hosted/enterprise split and an explicit upstream NOTICE [read-code].

**Both, one clearly better**
- Telemetry honesty: Orca's consent code and docs are thorough and disable on CI/DNT; Hundredfold's "nothing" is simpler and better for privacy.
- Docs about trust limits: both say plainly their isolation is not a sandbox (Orca worktrees; Hundredfold plugins). Tie.
- Release engineering: Orca far better (many platforms, signed, rolled out); Hundredfold's npm flow is tidy but narrow.

## 4. Recommendations

| Action | Item | Effort | Why |
|---|---|---|---|
| Build | `SECURITY.md` with a private-report path and supported-versions line | S | Public repo has none; Orca has one. |
| Build | Dependency audit CI job (`pnpm audit` / OSV) + dependabot for npm and actions | S-M | Orca gates this; we have a lockfile-only CI. |
| Build | npm provenance (`--provenance`) on the OIDC publish | S | Trusted Publishing is already wired; provenance is the missing attestation. |
| Borrow | Orca's telemetry consent model only if Hundredfold ever adds usage metrics (env overrides, CI off, opt-in banner) | M | Do not add telemetry now; keep as the pattern. |
| Borrow | Secret references (keychain/`op`/AWS) for engine API keys instead of env files | M | Orca's resolve-at-spawn-never-on-disk model. |
| Borrow | A managed-policy file for org defaults (disable features, require auth) | M | Orca MDM keys are a clean small schema. |
| Skip | Hosted relay/push/connector cloud | L | Needs an operated service, privacy policy and legal entity; conflicts with the self-hosted, no-third-party position. |
| Skip | Signed desktop installers | L | Hundredfold ships npm/Docker, not a desktop binary. |
| Skip | CLA | n/a | Neither project appears to need one; MIT in = MIT out. |

## 5. Not checked
- https://orca.dev/privacy, /terms, /enterprise: not fetched directly (no fetch tool in this session); pricing, enterprise scope, retention and US/Hong Kong relay hosting come from a third-party WebSearch summary and are **[read-docs, secondhand]**.
- Whether Orca has a CLA: grep of CONTRIBUTING for CLA found nothing; GitHub CLA bot not checked.
- Orca account/payment tiers beyond what the docs mention: not found.
- Hundredfold release cadence: the clone has no tags; npm and GitHub releases not queried. Version 0.34.0 is from package.json only.
- Hundredfold absence claims (no secrets vault, no dependabot, no SECURITY.md) are from tree lookups on origin/main; a differently named file could exist.
- Orca telemetry runtime: not executed; endpoint host and exact payloads not intercepted. Consent logic read, not run.
- Orca's relay protocol security (X25519 handshake) read from README/docs only, not the code or a pentest.
- Whether the Orca Linux binary opens extra listening ports at runtime: not run (no AppImage download, to keep within research scope and CPU).
- Hundredfold gateway runtime exposure (default config on a real install): not run in a sandbox; read from `server.ts:481`.
- Contributor counts are anon-included API page counts, so bots and one-commit authors are included.

## 6. Evidence log
- `git log -1` in the Orca checkout -> 9e411c21ad2, 2026-12-10; `head LICENSE` -> MIT, Lovecast Inc.
- `git log -1 origin/main` in the Hundredfold checkout -> d75184a8d, 2026-12-10; LICENSE MIT with Jinn + Hundredfold copyright; NOTICE credits hristo2612/jinn.
- `gh api repos/stablyai/orca` -> stars 171533, forks 11010, open_issues 12663, license MIT, created 2026-03-17, pushed 2026-12-10T12:30Z. The 171.3k marketing number is confirmed, now 171.5k.
- `gh api repos/hundredfoldhq/hundredfold` -> 1 star, 0 forks, MIT, created 2026-09-29.
- `gh api .../contributors?per_page=1&anon=true` -> last page 1037 (Orca), 22 (Hundredfold).
- `gh api repos/stablyai/orca/releases?per_page=100` -> 100 releases, 2026-09-27 to 2026-12-10; v1.4.304 assets include dmg, AppImage, deb, rpm, Windows setup, server tarballs + sha256sums.
- `git tag | wc -l` -> 1221 (Orca), 0 (Hundredfold clone).
- `git log --since='30 days ago' --oneline | wc -l` -> 9757 (Orca), 976 (Hundredfold).
- `git ls-files | wc -l` -> 44500 (Orca); `git ls-tree -r origin/main | wc -l` -> 4791 (Hundredfold).
- test-file counts: Orca 5,408, Hundredfold 1,876 (`.test|.spec` ts/tsx/mjs).
- `ls .github/workflows` -> 58 (Orca), 5 (Hundredfold: ci, publish-npm, migration-bundle, pages, bump-formula).
- `grep listen` in Orca src -> 127.0.0.1 for hook listener and local feed; remote server `--bind` documented.
- Read orca:src/main/telemetry/consent.ts, docs/telemetry.mdx, docs/mobile.mdx, remote-servers.mdx, managed-configuration.mdx, bots/security.mdx, agents/supported.mdx, cloud/README.md, cloud/docs/relay-security-2026-10-21.md, .github/SECURITY.md, dependabot.yml.
- Read hf: README, publish-npm.yml, ci.yml, gateway/server.ts:481, accounts tests list, docs/adr/0003, docs/plugins.md, plans/2026-07-20-gateway-auth-default.md.
- `git grep posthog|sentry|telemetry|analytics` in hf gateway+web src -> only engine quota comments.
- WebSearch: orca.dev enterprise/privacy summary (third party).
- Cross-area: Orca's `native/computer-use-*` and `src/main/bots` / `connector-cloud` / `provider-relay` modules belong to other areas; not assessed here. Nothing started, no processes to tear down.
