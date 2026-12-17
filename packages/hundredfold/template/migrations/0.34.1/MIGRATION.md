# Instance migration bundle: 0.34.0 → 0.34.1

<!-- BEGIN RELEASE RATIONALE -->
The calendar's reference text catches up with the screens and tools it describes. Nothing here changes how an existing instance runs.

What arrives by itself: on its next start the gateway rewrites the three shipped skills this release changes, `calendar`, `calendar-scheduler` and `cron-manager`, from the template. An instance does nothing for those.

What does not: the four files below are the operator's own once an instance exists, and neither the gateway nor this bundle writes them. This release's bundle records what changed in them; apply it by hand if you want it, and an instance that keeps its own copies loses nothing. Do not take these files as delivered.

- `CLAUDE.md` and `docs/skills.md`: the calendar skill's one-line description now says "unavailable time, days off" where it said "busy time, time off".
- `calendar.md` (the file a new calendar's settings are made from): gains `runs.enabled`. When false, no AI run of that calendar happens (the hourly run, a run a change asks for, Run now), so it spends nothing, and blocks are still placed from the other settings. A calendar file without it behaves as true, so an existing file needs no edit. Its rules comment says "unavailable time and days off" where it said "busy time and time off".
- `docs/cron.md`: describes the optional cron job field `todo` (`"todo": false` makes no Todo for each run; a job without it is unchanged), the rule that a cron job cannot name a person's own employee (a repeating Todo in their personal department does that work), and the repeating Todos the Cron list now shows.

The three skills now describe blocked time as Block time, Unavailable and Fixed event, whole days as Days off, the calendar tool's `repeat`, `changes` and `settings` ops, taking a Todo off the calendar, and the `todo` field and personal-employee rule for cron jobs.
<!-- END RELEASE RATIONALE -->

This file is generated. The manifest is authoritative; each record below appears exactly once.
Each record names only inputs that ship in this bundle or exist in the instance: the base payload under `files/base/` is the generic template before this release, the target payload under `files/target/` is the template after it, both relative to this bundle directory, and the current user-owned file is the instance path shown on the record.
Materialize those payloads before comparing: in `.md`, `.yaml` and `.yml` files replace `{{portalName}}` with the instance's `portal.portalName` from `config.yaml` (default `Jinn`) and `{{portalSlug}}` with that name lowercased with runs of whitespace replaced by single hyphens, and leave every other file byte-for-byte unchanged.
Then three-way merge the materialized base, the current instance file and the materialized target; preserve user customizations, record unresolved placeholders as conflicts, and never delete user content without explicit review and a snapshot.
Merge Markdown by heading. When the target adds a section whose heading the instance file already has, reconcile it into that existing section and record a conflict where the wording differs; never append a second section with the same heading.

## `CLAUDE.md`

- Operation: `modify`
- Base payload: `files/base/CLAUDE.md`
- Target payload: `files/target/CLAUDE.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `CLAUDE.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `calendar.md`

- Operation: `modify`
- Base payload: `files/base/calendar.md`
- Target payload: `files/target/calendar.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `calendar.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/cron.md`

- Operation: `modify`
- Base payload: `files/base/docs/cron.md`
- Target payload: `files/target/docs/cron.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/cron.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `docs/skills.md`

- Operation: `modify`
- Base payload: `files/base/docs/skills.md`
- Target payload: `files/target/docs/skills.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `docs/skills.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/calendar-scheduler/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/calendar-scheduler/SKILL.md`
- Target payload: `files/target/skills/calendar-scheduler/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/calendar-scheduler/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/calendar/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/calendar/SKILL.md`
- Target payload: `files/target/skills/calendar/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/calendar/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/cron-manager/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/cron-manager/SKILL.md`
- Target payload: `files/target/skills/cron-manager/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/cron-manager/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.
