# Research: Session Detach

## R1. Where to gate session-sourced wakes

- **Decision**: one chokepoint in the message route's callback branch (G1), keyed on the
  delivery's `source_id` and `delivery_kind`.
- **Rationale**: every automatic wake from a session is an outbox row, and is accepted only
  through the route (`acceptSessionDelivery` has one caller). Gating there also catches boot
  replay and retries of rows claimed before the detach.
- **Alternatives**:
  - Gating in the recipient resolvers (`noticeTargetSessionId`, `reportingParentSessionId`) was
    rejected: they also drive stop and compact authority, budgets and UI counts.
  - Gating each caller of `claimSessionDelivery` was rejected: about eight sites, and replayed rows
    bypass them.

## R2. What counts as "below `C`"

- **Decision**: walk `reportingParentSessionId` from the source to `P`.
- **Rationale**: it is the chain every relay already uses to pick the parent. A different chain
  would let a wake through that the relay sends.
- **Alternatives**: `parent_session_id` alone was rejected: it misses a recorded delegator that
  differs from the session parent.

## R3. Storage

- **Decision**: a new table.
- **Rationale**: the fast path needs "does `P` have any active detachment" in one indexed read,
  and the audit needs who and when.
- **Alternatives**:
  - `meta` keys were rejected: no index by parent.
  - `transport_meta` was rejected: some writers replace the whole object
    (`gateway/delegation-handoff.ts:169`).

## R4. Manifest room

- **Decision**: bare booleans and one description clause; move the ceiling by the measured
  delta (about 39).
- **Alternatives**: a `detach_session` tool was rejected: it costs a name, description and schema
  on every wrapper. The precedent measured two tools at +168.

## R5. The deliberate-message exception

- **Decision**: no gate on the non-callback branch.
- **Rationale**: the operator's gate decision; direct messaging serves more than delegation.
- **Consequence**: a child that reports back by message still wakes `P`. The `notifyParent: false`
  brief text asks it not to; a runtime detach cannot tell the child.
