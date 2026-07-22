# Steer and halt are Agent methods addressed by sessionId, not handle methods

Mid-turn control — `steer`, `queue`, and `halt` — is agent-side and ID-addressed, spelled
`agent.session(id).steer(...)` (the `Session` is a stateless bound view; `session(id)` *is*
the addressing). The `TurnHandle` carries only a delegating `halt()` convenience for the
SSE-owning route (client-disconnect → abort). Internally all three are thin writes into the
session's Inbox (ADR-0002), which ari's ActiveTurnRegistry routes — consumers never build
their own sessionId→handle registry.

We chose ID-addressed agent-level control because ari's consumer is a server: the HTTP
route that streams a turn is not the route that receives "stop" or a mid-turn message, and
only a sessionId travels between them. A survey of leading frameworks
(`docs/research/steer-halt-placement.md`) shows placement follows process topology —
handle-scoped control suits same-process use (Claude Agent SDK's `query().interrupt()`),
ID-addressed top-level control suits server shapes (LangGraph Platform's
`client.runs.cancel(thread_id, …)`, Agno's `agent.cancel_run(run_id)`) — and nobody makes
handle methods work across processes. `sessionId` alone suffices as the address because a
session has at most one running turn (ADR-0002).

## Consequences

- The signatures are location-transparent: scaling to multiple processes later is an Inbox
  implementation swap (in-memory → distributed), not an API change.
- Until then, `send`/`halt` reach only turns running in the current process — a documented
  interface fact; multi-instance deployments need sticky routing.
- True steering (joining a running turn at a Checkpoint) appears in no surveyed public
  API — Claude SDK queues, LangGraph kills-and-restarts. Ari's steer is deliberately ahead
  of the field; there is no external convention to defer to on its semantics.
