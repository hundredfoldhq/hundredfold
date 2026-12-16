# Specification quality checklist: quick actions

**Created**: 2026-12-16 · **Feature**: [spec.md](../spec.md)

- [x] No clarification markers. Every open point is a question for the operator with a recommendation
      the spec already follows
- [x] Each question the request listed is settled: configuration (FR-001 to FR-006, FR-060), targeting
      (FR-020 to FR-024), message content (FR-010 to FR-014), authority and record (FR-030 to FR-034),
      feedback (FR-040 to FR-044), surfaces (FR-050 to FR-053), edge cases, and what is left out
- [x] Each user story can be tested on its own
- [x] Requirements are testable, and success criteria are measurable
- [x] Code is named only in "Problem", as evidence of how things work today
- [x] Dependencies and assumptions are listed. Story 5 waits for spec 018
- [x] Mock-ups cover desktop and phone, light and dark: menu (three concepts), unavailable, confirm,
      sent, reply, not finished, settings list, editor, project
- [x] Public-safe: no internal ids, hosts, people or projects
