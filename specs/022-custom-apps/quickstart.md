# Quickstart: validate Custom Apps end to end

Runs on a sandbox gateway (its own port, temporary home, test credentials), never a live instance. Each step names the
spec item it proves.

`e2e/apps/run.sh` runs steps 2 to 17 and the measured success criteria on such a sandbox, with sign-in on
(`HUNDREDFOLD_APPS_AUTH=off` for off) and a stand-in engine; build first with `pnpm build`.

## Setup

1. Build the gateway and web (`pnpm --filter hundredfold build`, then `node scripts/sync-web-dist.mjs`) and start a sandbox
   with `scripts/hundredfold-sandbox.sh`.
2. Copy `examples/apps/meal-prep/` into the sandbox home's `apps/`.

## Agent path (US1, US2; SC-001)

3. `hundredfold app check meal-prep` prints the exports and `0 errors`. Break a type (pass a string as `minutes`) and see a
   `TS` error with file and line; import `printer.server.ts` from `ui/StepRow.tsx` and see the lint error and, on load, the
   import chain (FR-040, FR-041).
4. `hundredfold app enable meal-prep`; `hundredfold app list` shows it `ok`.
5. `hundredfold app meal-prep help` prints the skill and six functions with inputs.
6. `hundredfold app meal-prep addStep --title "Roast chicken thighs" --minutes 1 --oven` prints the step as JSON, exit 0;
   `--minutes 0` exits non-zero with the reason.

## Dashboard (US1, US3, US7)

7. Desktop: the rail shows Meal prep with its SVG icon. Pressing it opens the panel in the sidebar; pressing again folds
   it. "Open full view" opens the tab `/apps/meal-prep`. Dragging the rail icon into the tabs opens it too (FR-030–032).
8. Open the full view in two browsers; start a step in one and see it running in the other within 1 s (SC-003).
9. Edit `app.tsx` (change a label) and see the open tab update within 2 s with the step still counting down (SC-002).
10. Phone (390x844): the app is in the More screen; pin it in Settings and see it on the bottom bar; pin five items and see
    the fifth on More (FR-029). Reorder the rail in Settings and see `config.yaml` change (FR-028).

## Gateway-side behaviour (US4, US6; FR-033–035, 038, 039)

11. The 1-minute step finishes: the step shows done, a notice appears, and the session that ran `addStep` gets
    "Timer finished" (SC-007). Stop the gateway with a timer due in 5 s, start it after, and see it fire once, late.
12. Copy the `printed` webhook address from Settings; `curl -X POST <address> -d '{"stepId":"<id>"}'` returns 204 and the
    step shows "labelled"; the call is in the webhook's history. A wrong secret returns 404. Rotate, and the old address
    returns 404.
13. Set the printer address in the settings form to a local test server; the panel shows "Printer ready" within 30 s; stop
    the server and see "Printer offline".
14. Add `while (true) {}` to a server function, call it from the CLI: the call times out at 30 s, other apps and the
    dashboard stay responsive throughout, and the next call works (FR-035).
15. "Suggest a swap" on an ingredient: a quick side session runs and the answer appears on the step (US6).

## Search and palette (US5)

16. Global search "chicken" lists the step and the freezer entry under Meal prep; the palette offers "Meal prep: Start next
    step". On a phone, open search from a chat's "More options" menu.

## Plugins removed (FR-026)

17. Start the sandbox with a `plugins/` folder and a `plugins:` config section: one notice says plugins are no longer
    loaded; nothing from the folder runs; the `plugins:` section is gone from `config.yaml`.
