# Session history is append-only; message editing is fork-and-continue

Ari has no operation that rewrites session history in place. The branching primitive is
`fork(sessionId, atMessageId?) → new session ID` — a copy of a history prefix under a new
key; the original is untouched. "The user edited message #12" is implemented by consumers as
fork-at-#11 plus a new turn on the fork. Branch-tree bookkeeping (lineage, which branch is
active) is business data and lives in the consuming service (the consumer's long-term store, later);
ari and Redis hold sessions, not relationships between sessions.

Append-only is what per-step persistence already assumes, it matches the Claude Agent SDK's
fork semantics, and it makes the future branching UI purely additive — new tables
referencing stable session IDs, zero ari changes. Migrating away from a mutable-history v1
later would be the waterfall trap this decision exists to avoid.

## Consequences

- Redis needs nothing beyond prefix-copy for forks — no tree structures.
- Storage grows with forks (full prefix copies in the short-term store); acceptable at MVP
  scale, and the TTL bounds it. Revisit with copy-on-write only if it ever shows up in
  practice.
