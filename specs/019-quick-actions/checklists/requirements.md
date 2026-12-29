# Specification quality checklist: quick actions

**Created**: 2026-12-16 · **Revised**: 2026-12-29 · **Feature**: [spec.md](../spec.md)

- [x] No clarification markers. The operator has answered all five questions, and the spec follows the answers
- [x] Each question the request listed is settled: configuration (FR-001 to FR-009), targeting
      (FR-020 to FR-024), message content (FR-010 to FR-014), authority and record (FR-030 to FR-037),
      feedback (FR-040 to FR-045), surfaces (FR-050 to FR-053), edge cases, and what is left out
- [x] Each user story can be tested on its own
- [x] How departments, projects and agents combine is one set of rules, with a test over every case (SC-008)
- [x] Requirements are testable, and success criteria are measurable
- [x] Code is named only in "Problem", as evidence of how things work today
- [x] Dependencies and assumptions are listed. Spec 018, which story 6 needs, is on `main`
- [x] Mock-ups cover desktop and phone, light and dark: menu, unavailable, confirm, sent, closed by
      the recipient, reply, not finished, settings for a department, a project and an agent, and the editor
- [x] Public-safe: no internal ids, hosts, people or projects
