# Instance migration bundle: 0.34.1 → 0.34.2

<!-- BEGIN RELEASE RATIONALE -->
Two shipped skills change, and they arrive by themselves: on its next start the gateway rewrites `calendar` and `notes` from the template. An instance does nothing, and no file the operator owns changes in this release.

The `calendar` skill now describes a preferred time (`preferredTime` with `preferredFlexMin`) on a Todo and on a repeat, and when to use it rather than a fixed time; the planned times a repeat with no fixed time now holds for each day ahead; a repeat that makes its Todos under a parent Todo (`parentId`) and why such a repeat pauses; and that titles, notes and reasons an agent writes on the calendar are shown as written, whatever it has read, since the gateway no longer limits writes after a private read. Who may read a private board is unchanged.

It also says that a repeat's `board` may name a project (`platform:website`), which its Todos are then filed in.

It describes the order between Todos on the calendar too: how to read, set, set aside and remove "Comes after" and "Must come after" (`orders`), and that "Blocked by" links now count when time is placed.

The `notes` skill now covers people's notes: how agents list, search, read, write and make them through the same four tools, and what a chat may then see. It also says how an agent puts one of the instance's custom apps in such a note, as a block of its Markdown, and how a link between notes is written. An instance with Notes turned off (`gateway.notesEnabled: false`) keeps the `notes` text it has: the gateway writes one that says nothing of people's notes there, so skip that record.
<!-- END RELEASE RATIONALE -->

This file is generated. The manifest is authoritative; each record below appears exactly once.
Each record names only inputs that ship in this bundle or exist in the instance: the base payload under `files/base/` is the generic template before this release, the target payload under `files/target/` is the template after it, both relative to this bundle directory, and the current user-owned file is the instance path shown on the record.
Materialize those payloads before comparing: in `.md`, `.yaml` and `.yml` files replace `{{portalName}}` with the instance's `portal.portalName` from `config.yaml` (default `Jinn`) and `{{portalSlug}}` with that name lowercased with runs of whitespace replaced by single hyphens, and leave every other file byte-for-byte unchanged.
Then three-way merge the materialized base, the current instance file and the materialized target; preserve user customizations, record unresolved placeholders as conflicts, and never delete user content without explicit review and a snapshot.
Merge Markdown by heading. When the target adds a section whose heading the instance file already has, reconcile it into that existing section and record a conflict where the wording differs; never append a second section with the same heading.

## `skills/calendar/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/calendar/SKILL.md`
- Target payload: `files/target/skills/calendar/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/calendar/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.

## `skills/notes/SKILL.md`

- Operation: `modify`
- Base payload: `files/base/skills/notes/SKILL.md`
- Target payload: `files/target/skills/notes/SKILL.md`
- Merge instruction: materialize the base and target payloads named above with this instance's values, then three-way merge them against the current instance path `skills/notes/SKILL.md` (a missing base means the file is new, a missing target means it is removed from stock); preserve customized content, record unresolved placeholders as conflicts, and verify the result before completion.
