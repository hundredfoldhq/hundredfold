# Specification quality checklist: quick actions

**Created**: 2026-12-16 · **Revised**: 2026-12-23 · **Feature**: [spec.md](../spec.md)

- [x] No clarification markers. Every open point is a question for the operator with a recommendation
      the spec already follows
- [x] Each question the request listed is settled: configuration (FR-001 to FR-009), targeting
      (FR-020 to FR-024), message content (FR-010 to FR-014), authority and record (FR-030 to FR-035),
      feedback (FR-040 to FR-044), surfaces (FR-050 to FR-053), edge cases, and what is left out
- [x] Each user story can be tested on its own
- [x] How departments, projects and agents combine is one set of rules, with a test over every case (SC-008)
- [x] Requirements are testable, and success criteria are measurable
- [x] Code is named only in "Problem", as evidence of how things work today
- [x] Dependencies and assumptions are listed. Story 6 waits for spec 018
- [x] Mock-ups cover desktop and phone, light and dark: menu (three concepts), unavailable, confirm,
      sent, reply, not finished, settings for a department, a project and an agent, and the editor
- [x] Public-safe: no internal ids, hosts, people or projects
