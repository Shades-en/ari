# Session history is append-only; message editing is fork-and-continue

Ari has no operation that rewrites session history in place. The branching primitive is
`fork(sessionId, atMessageId?) → new session ID` — a copy of a history prefix under a new
key; the original is untouched. "The user edited message #12" is implemented by consumers as
fork-at-#11 plus a new turn on the fork.

Ari stamps one hop of lineage on the **new** session's first-class meta: `forkedFrom`
(immediate predecessor) and `forkRoot` (first session in this fork tree). Roots omit
both. That is not a branch tree and not a conversation id — which branch is *active*,
and any conversation id in a URL, stay on the consuming service. The consumer `metadata`
bag is not used for this (it remains consumer-only; D13/D26).

**Amendment:** the original form of this ADR stored no relationships at all. One hop
on session meta was added so a caller that only holds the child id can still recover
parent and root without inventing a conversation id inside ari. Full trees, sibling
lists, and "active branch" remain consumer tables referencing these stable session ids.

Append-only is what per-step persistence already assumes, it matches the Claude Agent SDK's
fork semantics, and it makes the future branching UI purely additive — new tables
referencing stable session IDs, zero ari changes. Migrating away from a mutable-history v1
later would be the waterfall trap this decision exists to avoid.

## Consequences

- Redis needs nothing beyond prefix-copy for forks — no tree structures.
- Storage grows with forks (full prefix copies in the short-term store); acceptable at MVP
  scale, and the TTL bounds it. Revisit with copy-on-write only if it ever shows up in
  practice.
