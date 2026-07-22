# Checkpoint loop with a command inbox, not an event-driven actor

A turn runs as a single async function owning a plain loop of steps. External signals
(steered messages, queued messages, halt) go into a per-session command inbox that the loop
reads only at checkpoints — the point between steps, after tool results and before the next
LLM call. The sole preemptive signal is `halt()`, which aborts the in-flight stream via
AbortSignal and persists the partial message.

We chose this over a full event-driven actor/state machine because the actor's main payoff —
safe multi-writer concurrency — doesn't exist here (one session = one running turn), while
its cost (machinery, readability) is permanent. The checkpoint gives the outside world
exactly one well-defined door into a running turn, which is also what makes mid-turn
steering, config-at-turn-boundary, and future pause-for-approval guardrails easy to reason
about.

## Consequences

- A mid-turn command waits for the current step to finish (bounded by one LLM call + tools);
  only halt jumps the queue. This is deliberate — two abort paths would double the
  hard-to-test surface.
- Model/param/system-prompt switching applies at turn boundaries only; there is no mid-turn
  reconfiguration semantics to maintain.
