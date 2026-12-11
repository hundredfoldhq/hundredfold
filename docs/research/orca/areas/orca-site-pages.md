# Orca site pages, fetched directly (2026-12-10)

All tagged [read-docs]. Each page fetched (HTTP 200) through a web-fetch subagent; findings are paraphrased.

## https://orca.dev/enterprise
- No price. CTA "Get in touch" / "Email us".
- "Security and compliance readiness" with AICPA / SOC 2 badges: framed as readiness, not a stated certification.
- Self-host: desktop app, an always-on Orca server, or both, inside your own network.
- "Prompts and code go to your configured providers; Orca does not inspect or store them" (but Cloud Sandboxes and sharing do store workspace content, per privacy page).
- Audit via git history, PRs, workspace activity. Rollout help for approved agents/integrations/org defaults. No SLA or support tiers stated. SSO not mentioned on page (MDM documented at /docs/managed-configuration).

## https://orca.dev/privacy (last updated 2026-11-10)
- Telemetry (where enabled): random install ID, build/platform, bounded feature usage, pseudonymous conversation IDs; excludes project contents, prompts, responses, terminal output, free-form paths. PostHog Cloud (US). Off via Settings → Privacy, DO_NOT_TRACK=1, ORCA_TELEMETRY_DISABLED=1.
- Accounts via PropelAuth: identity, org membership, machine IDs, sign-in records incl. IP.
- Relay: Cloudflare Workers + Durable Objects; US and Hong Kong regions.
- Connectors: tokens, messages, events, webhook requests and delivery records pass through Orca's service.
- Push: APNs/FCM; payloads may include title/body.
- Hosted shares (public links) and **Cloud Sandboxes** (workspace files, credentials, agent activity processed in hosted infra) exist as options.
- Retention: no numeric periods. Providers: Google Cloud, Cloudflare, PropelAuth, Vercel, PostHog, Plausible, Slack, APNs, FCM. No formal sub-processor list. Not used for training; does not sell personal info.

## https://orca.dev/terms (updated 2026-11-07, effective 2026-12-07)
- No paid tiers or fees mentioned. App under MIT; hosted services licensed separately from the software.
- As-is, no warranties; broad exclusion of indirect damages; Delaware law, San Francisco venue. Users responsible for agent-generated changes and third-party provider terms.

## https://orca.dev/changelog
- 20 versions dated 2026-11-16 → 2026-12-09 (1.4.261 → 1.4.300): several per week.
- Latest: 12-09 v1.4.300 browser profile import + workspace cleanup; 12-08 v1.4.297 browser extension/history import, **account switching after usage limits**; 12-07 v1.4.294 multi-repo projects, WSL hosts GA; 12-05 v1.4.291 reply in chat, hand off Bot items; 12-04 v1.4.290 Copilot CLI in native chat, send queued messages together.

## https://orca.dev/docs
- 16 sections: Start Here; The Orca Model; Working with Agents; Reviewing & Shipping Code; Editing in Orca; Browser & Design Mode; Bots; Terminal; Remote & SSH; CLI & Automation; Mobile; Notifications & Inbox; Recipes; Settings Reference; Privacy & Telemetry; Troubleshooting & FAQ.
