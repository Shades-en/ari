# Agent Loop — End-to-End State Flow

The core design of ari's agentic harness: how a user prompt becomes a streamed, tool-using,
context-managed response. Every shape in the diagram traces to a numbered decision in the
[decision log](#decision-log) below, which records **what** we chose, **why**, and **what we
rejected**. Vocabulary is defined in [`CONTEXT.md`](../../CONTEXT.md) — terms like *Session*,
*Turn*, *Step*, *Checkpoint*, *Steer*, *Halt*, *Wave*, *Compaction* are used here in their
canonical sense.

MVP scope: tools, Redis short-term session store, prompts, models via AI SDK v7, automatic
compaction at 80%, reasoning output, streaming, hooks. Out of scope (but every item has a
named seam it will land on — see [future seams](#future-seams)): long-term memory, sandboxing,
observability, sub-agents, guardrails, MCP, skills.

---

## The state flow

```mermaid
stateDiagram-v2
    [*] --> ResolveSession : turn request

    state ResolveSession {
        [*] --> CheckIntent
        CheckIntent --> CreateSession : newSession (id optional — ari mints UUID if absent)
        CheckIntent --> LoadSession : sessionId (resume)
        CreateSession --> [*] : meta written, id emitted in turn-started
        LoadSession --> [*] : history + meta loaded from Redis
    }

    ResolveSession --> ApplyTurnConfig
    ResolveSession --> Failed_ : SessionNotFoundError /\nSessionAlreadyExistsError
    ApplyTurnConfig --> PreTurnHooks : turn-level overrides merged\n(turn > session > agent defaults)
    PreTurnHooks --> Step : user message persist runs\nCONCURRENT with first LLM call (D6)

    state Step {
        [*] --> ModelCall
        note right of ModelCall
            pre-model hooks → AI SDK streamText
            emits reasoning-delta / text-delta
            post-model hooks on completion
        end note
        ModelCall --> ToolPhase : response requests tools
        ModelCall --> [*] : no tool calls → final response
        state ToolPhase {
            [*] --> Wave
            Wave --> Wave : next wave\n(reads in parallel; write/destructive\nis a barrier, order preserved)
            note right of Wave
                per tool: pre-tool hooks (may mutate/veto)
                → execute → post-tool hooks
                tool error → isError result to model (D16)
            end note
            Wave --> [*] : all results collected
        }
        ToolPhase --> PersistStep
        PersistStep --> [*]
        note right of PersistStep
            RPUSH step messages + HSET token watermark
            crash loses at most one step (D5)
        end note
    }

    Step --> Checkpoint : step finished, tools were called
    Step --> FinalizeTurn : final response (no tools)
    Step --> MaxSteps : step cap hit

    state Checkpoint {
        [*] --> ReadInbox
        ReadInbox --> AbsorbSteered : steered messages → appended to context\n(message-steered event)
        ReadInbox --> CompactionCheck : inbox empty
        AbsorbSteered --> CompactionCheck
        CompactionCheck --> Compact : watermark ≥ 80% of window\n(compaction-started event)
        CompactionCheck --> [*] : under threshold
        Compact --> [*] : marker appended (compaction-finished) —\ncontext now derives as\n[system][marker summary][post-marker messages]
        Compact --> [*] : CompactionError → warn event,\ncontinue, retry next checkpoint (soft, D16)
    }

    Checkpoint --> Step : next step

    Step --> Halted : halt() — partial message persisted,\nmarked interrupted
    Checkpoint --> Halted : halt()
    note right of Halted
        halt() is the ONE signal that does not
        wait for a checkpoint - AbortSignal kills
        the in-flight stream immediately (D3)
    end note

    FinalizeTurn --> PostTurn
    MaxSteps --> PostTurn : outcome completed,\nstopReason max-steps (not an error)

    state PostTurn {
        [*] --> PostTurnHooks
        PostTurnHooks --> PersistFinal
        PersistFinal --> PostTurnCompaction : ≥ 80% at turn end
        PersistFinal --> [*] : under threshold
        PostTurnCompaction --> [*] : off critical path —\nnext turn starts pre-compacted (D7)
    }

    PostTurn --> DrainQueue
    DrainQueue --> Step : queued message waiting → new turn
    DrainQueue --> Idle : queue empty — turn-finished emitted,\nresult promise resolves

    Halted --> Idle : turn-halted event
    Failed_ --> Idle : error event, result rejects,\nsession idle + resumable (D16)

    Idle --> [*]
```

### Reading the diagram

- **The turn is a loop of Steps.** A step = one LLM call + its tool waves. The turn ends when
  a step requests no tools (natural finish), the step cap is hit, halt fires, or an
  unrecoverable error fails it. Turn outcomes: `completed | halted | failed`.
- **The Checkpoint is the only door.** Steered messages and (at turn boundaries) config
  changes enter the loop *only* between steps. Nothing external mutates the loop's state
  while a step runs. Halt is the single exception — it aborts mid-stream.
- **Streaming is not a state** — it's the observation channel. Every state emits typed events
  (`turn-started`, `reasoning-delta`, `text-delta`, `tool-wave-started`, `tool-result`,
  `message-steered`, `compaction-started`, `compaction-finished`, `step-finished`,
  `turn-finished`, `turn-halted`, `error`)
  onto the turn handle's `events` iterable; `result` resolves with the assembled outcome.
- **The latency-critical path** (prompt → first token) touches only: session load (one Redis
  read) → config merge → pre-turn/pre-model hooks → LLM call. User-message persistence runs
  concurrently with the model call; compaction is never on this path except a genuine
  overflow emergency (D7).

### Where each requirement landed

| Requirement (from MVP notes) | Where it lives |
|---|---|
| Session creation / initialization | `ResolveSession` — explicit create-vs-resume intent (D12) |
| Redis session loading | `ResolveSession.LoadSession`, single read at turn start (D5) |
| Redis session updating | `PersistStep` after every step + `PersistFinal` (D5) |
| Tool calling | `ToolPhase` — wave scheduling by effect (D9) |
| Context summarization | `Checkpoint.Compact` + `PostTurnCompaction` (D7, D8) |
| New prompt mid-execution | inbox: steer → `AbsorbSteered`; queue → `DrainQueue` (D4) |
| Halting | `halt()` → AbortSignal → `Halted` (D3) |
| Streaming to API layer | turn handle events; SSE mapping in the consuming service (D10) |
| Parallel read-only tools | waves: reads parallel, write/destructive barriers (D9) |
| Max steps | step-cap transition → `completed` with `stopReason` (D16) |
| Reasoning | `reasoning-delta` events + stored in history (D10) |
| Model/param switching | `ApplyTurnConfig`, turn boundary only (D14) |
| Pre/post hooks | 8 points: turn, model, tool, compaction × pre/post (D11) |

---

## Decision log

Each entry: **What** we decided · **Why** · **Rejected** alternative(s). ADR references point
to `docs/adr/`.

### D1 — Vocabulary: Session / Turn / Step
**What:** Three nested units of work. Session = durable conversation; Turn = one user message
to its final response; Step = one LLM call + its tool executions. "Max turns" from the
original notes is really **max steps per turn**.
**Why:** Every later decision (injection, halting, limits) needs unambiguous levels. "Step"
matches AI SDK's own term, so our vocabulary aligns with the provider layer.
**Rejected:** "iteration" (vague), a two-level model (couldn't express mid-turn steering).

### D2 — Control architecture: plain loop + command inbox, polled at checkpoints
**What:** The turn runs as one async function owning its loop. A per-session in-memory inbox
receives external commands (steer, halt). The loop reads it only at checkpoints (between
steps). See ADR-0002.
**Why:** Keeps the loop readable (ghuntley's insight); makes the checkpoint the single seam
where the outside world touches a running turn; the main payoff of a full actor model
(multi-writer concurrency) doesn't exist here — one session = one running turn.
**Rejected:** Event-driven actor/state machine — more machinery, harder to read, no benefit
at our concurrency level.

### D3 — Halt aborts immediately; everything else waits
**What:** `halt()` fires an AbortSignal that kills the in-flight LLM stream mid-token.
Already-streamed partial text is persisted as an interrupted assistant message; the turn ends
with outcome `halted`. Every other external signal waits for a checkpoint.
**Why:** A user pressing stop expects instant response; anything else can afford to wait one
step. Exactly one abort path keeps the loop simple to reason about.
**Rejected:** Steering also aborting the in-flight call — wastes paid tokens and can leave
half-executed tool state.

### D4 — Mid-turn messages: steer (default) or queue, caller's choice
**What:** A message arriving during a running turn is either **steered** (absorbed at the next
checkpoint into the same turn — the next LLM call sees it) or **queued** (becomes a new turn
after this one completes). Per-message flag; default steer.
**Why:** Steering is the Claude-Code-style course-correct experience; queueing is needed when
the user genuinely wants a separate follow-up. Both are trivial once the inbox exists.
**Rejected:** Steer-only (can't express "do this next, don't derail current work");
queue-only (no course correction).

### D5 — Persistence: write-per-step
**What:** Load session once at turn start; after every step, append that step's messages
(RPUSH) and update the token watermark. Also write on halt and at turn end.
**Why:** Crash loses at most one step; halt-persistence falls out free; tools have real side
effects that must not outrun their record. Appends, not read-modify-write blobs.
**Rejected:** Write-at-turn-end — one crash silently loses a whole multi-step turn whose
side effects already happened.

### D6 — First-token latency commitment
**What:** Nothing sits between prompt arrival and the first LLM call except one Redis read,
config merge, and pre-hooks. The incoming user message's persist runs concurrently with the
LLM call. Compaction never blocks a turn's first call (see D7's emergency exception).
**Why:** Explicit product requirement; it's a *commitment* future changes must be audited
against, so it's recorded as a decision rather than an accident of the current code.

### D7 — Compaction timing: checkpoints + post-turn, never pre-first-call
**What:** The 80% check runs after every step (using model-reported token usage — no own
tokenizer). Breach mid-turn → compact synchronously at the checkpoint. Turn ends over
threshold → compact *after* the response is delivered, so the next turn starts pre-compacted.
Sole exception: a turn *starting* already over the hard limit compacts first (rare by
construction — that's what the 80%-not-98% margin buys).
**Why:** Mid-turn the user is already watching tool activity, so seconds of compaction are
tolerable; post-turn it's invisible; pre-first-token it would violate D6 exactly when the
user is most latency-sensitive.
**Rejected:** Turn-start compaction (violates D6); fully async background compaction (loop
and compactor race over history — versioning complexity for marginal gain).

### D8 — Compaction appends a marker; context is derived; summary rides as a user message
**What:** Compaction never rewrites the transcript. It **appends a compaction marker** — an
ordinary history record `{ type: 'compaction', summary, coversThrough, tokensBefore,
tokensAfter, at }` — and the LLM **context is derived, not stored**: `[system prompt
(untouched)] [latest marker's summary as a user message] [every message after
coversThrough]`. The coverage cut never splits a tool-call/result pair. Two events bracket
the operation: `compaction-started` (live "compacting…" UI) and `compaction-finished`
(token counts). The marker flows through per-step persistence like any message — Redis now,
Postgres rows later — so a reloaded transcript renders "conversation compacted" dividers in
position (ChatGPT/Claude behavior). See ADR-0003.
**Why:** The user-facing **transcript** and the LLM-facing **context** are different
projections of one session; rewriting the stored list to serve the context view would
destroy the transcript view. Appending keeps history append-only *with no exceptions*
(strengthens ADR-0004 — `replaceHistory` disappears from the store interface), keeps
fork-at-any-message working over full history, and gives the future Postgres transcript the
marker for free. Summary-as-user-message (not system): instructions/content boundary,
byte-stable system prompt preserves the provider's cached prefix, and a plain user message
is the one shape every provider accepts identically. Matches Claude Code's own behavior.
**Rejected:** Rewriting the message list (destroys the transcript; was the original D8 —
amended when the transcript requirement landed); summary in system message (cache
invalidation + instruction/content blur); summarize-everything (model loses verbatim
precision of the immediate exchange).

### D9 — Tool effects: `read | write | destructive` enum; wave scheduling preserving order
**What:** Tools declare `effect`; default `write`. Within a step, consecutive `read` calls
batch into a parallel wave; any `write`/`destructive` call is a barrier that runs alone, in
the model's requested order. `destructive` schedules like `write` today but is the hook
point for future guardrails.
**Why:** Parallel reads are pure win; preserving order respects the model's intent (it may
read a file *after* editing it); safe-by-default for undeclared tools; the enum's third
value makes "pause destructive tools for approval" a one-line future policy instead of a
redesign.
**Rejected:** Boolean `readonly` (no slot for guardrails to key on); reads-first reordering
(faster but breaks read-after-write intent).

### D10 — Streaming: one turn handle, typed semantic events, protocol-neutral
**What:** Starting a turn returns a handle: `events` (async-iterable typed event stream) and
`result` (promise of the final outcome, assembled *from* the same stream). Events are ari's
own vocabulary, not raw provider chunks and not any UI protocol. Reasoning streams as
`reasoning-delta` and is stored in history. The mapping to AI SDK UI's message-stream
protocol (for `useChat`) lives in the consuming service as a thin adapter; ari-specific events map to
custom `data-*` parts.
**Why:** One primitive serves both streaming and await-the-whole-message consumers; the event
stream doubles as the observability seam (a tracer is just another consumer); keeping the UI
protocol out of ari means an AI SDK protocol change touches only the consumer's adapter.
Internally the loop **always streams from the provider** (`streamText`) — "complete
response" is a consumption choice on the handle, never an execution mode. This is forced,
not stylistic: halt-mid-token with partial persistence (D3), checkpoint steering (D4),
per-step persistence (D5), and first-token latency (D6) all assume incremental execution — a
`generateText` path could not honor them and would be a second mode with strictly weaker
semantics. It also sidesteps the timeout hazard of long silent non-streamed generations
(Anthropic's SDK actively refuses non-streaming requests likely to exceed its timeout).
General-purpose frameworks that ship non-streamed run modes (OpenAI Agents `run()`,
LangGraph `invoke`) serve batch workloads and promise neither halt nor steer; interactive
agentic products (Claude Code, ChatGPT) stream internally regardless of consumption mode —
ari is in that category by its frozen requirements.
**Rejected:** Dual code paths for stream vs full response (drift — and the non-streamed path
would silently lack halt/steer/crash-granularity); a `generateText` execution mode for
result-only callers (same reason — see above); ari emitting the UI message-stream protocol
directly (welds the framework's surface to Vercel's UI protocol).

### D11 — Hooks: observe / mutate / veto, sequential, eight points
**What:** Hook points: pre/post × {turn, model, tool, compaction}. A hook returns `continue`
(optionally with mutated payload) or `block` (with a reason that becomes the operation's
result). Pre-hooks get all three powers; post-hooks observe+mutate. Hooks run sequentially
in registration order, each seeing the previous one's output; hooks are async.
**Why:** One return contract covers logging, redaction, and guardrails; sequential order is
deterministic (no parallel-merge ambiguity); async is required for future human-approval
flows.
**Rejected:** Observe-only hooks (guardrails would need a second mechanism); parallel hook
execution (merge semantics are ill-defined).

### D12 — Session IDs: both minting modes; creation intent always explicit
**What:** Create: `createSession({ sessionId?, userId?, config? })` — ari mints a UUID if
`sessionId` absent; caller may supply its own. Resume: `session(sessionId)` — must exist
on first operation (`SessionNotFoundError`). Existing ID on create →
`SessionAlreadyExistsError`. Same options shape for `agent.run` / `complete`
(`AgentRunOptions = CreateSessionOptions`): omit `sessionId` → create + run; set → resume.
**Explicit opt-in:** `getOrCreate(sessionId, opts?)` creates when missing and returns a
bound session when present — caller chose create-if-absent by name. Resume paths must not
infer create: `session(id)`, `agent.run(msg, { sessionId })` still fail on unknown ids.
**Why:** Ari-minted matches Claude Code and gives fork natural ID authority; caller-supplied
lets a consumer use its own keys. Silent create on a *resume* call converts TTL expiry into
amnesia; an explicit `getOrCreate` keeps that choice visible at the call site.
**Rejected:** Inferred get-or-create on resume APIs (`session(id)` / `run` with sessionId);
ari-minted-only (forces an ID round trip on consumers with their own key scheme).

### D13 — `userId`: first-class, opaque
**What:** Named field on session meta, always present. Caller may supply it at create; when
omitted, ari sets `userId` to the session id (guest convention — consumers may treat
`userId === sessionId` as anonymous). Ari stores and indexes it, never interprets it.
Auth/ownership enforcement stays in the consuming backend. A general `metadata` bag exists
alongside.
**Why:** Future long-term memory keys on *user across sessions*; a named field gives it a
stable queryable key ("all sessions for user X") instead of convention-digging in a metadata
bag. Keeping it opaque keeps auth out of ari. Defaulting to session id means every session
has an indexable owner key without forcing callers to invent guest ids.
**Rejected:** Burying userId in the metadata bag (schema archaeology later); ari-side user
model (auth belongs to the consuming backend); leaving userId absent (forces every querier
to special-case null).

### D14 — Config precedence and switching
**What:** `turn-level override > session config (Redis meta) > agent defaults (code)`.
Model/params/system-prompt changes apply at turn boundaries only — a turn carrying overrides
updates session meta at turn start. System prompt on the agent may be raw text or a
callback over session ctx (code); session/turn overrides are plain strings only (data).
Tool *implementations* are code-registered at agent construction; sessions/turns select
or narrow the active set, never define new code.
**Why:** Mid-turn model switching has no coherent semantics (half a turn on each model);
sessions are data, tools are code — a session must be loadable from Redis without executing
anything.
**Rejected:** Mid-turn param switching via inbox (complexity, no real use case — superseded
during grilling); ignoring per-turn system instructions (real use case exists).

### D15 — Branching: append-only history; edit = fork; bookkeeping deferred
**What:** `fork(sessionId, atMessageId?) → new session ID` copies a history prefix under a
new Redis key. "Editing message #12" is fork-at-#11 + new turn on the fork; ari has no edit
operation. The new session's meta gets `forkedFrom` (immediate predecessor) and `forkRoot`
(tree root); roots omit both. Conversation id and which branch is active stay consumer
business data. See ADR-0004 (amended: one hop on meta, not a tree).
**Why:** Append-only is what per-step persistence already assumes; matches the Agent SDK's
fork semantics; a consumer holding only the child id can still recover parent and root.
Full trees and "active branch" remain additive consumer tables referencing stable session
IDs.
**Rejected:** In-place history mutation (destroys the original, breaks append-only, and
migrating away from it later would be the waterfall trap); tree structures or a
conversation id in ari (product-level; the URL-stable id is the consumer's); stuffing
lineage into the consumer `metadata` bag (collides with D13/D26 and with
`metadata.parentSessionId` for sub-agents).

### D16 — Errors: typed hierarchy, audience-specific policies
**What:** `AriError` base (code, message, cause) with `ProviderError`, `ToolError`,
`SessionStoreError`, `CompactionError`, `SessionNotFoundError`,
`SessionAlreadyExistsError`, `ConfigError`. Policies:
1. **Tool errors are for the model** — returned as `isError` tool results for
   self-correction; they never fail the turn.
2. **Provider errors**: AI SDK built-in bounded retry (backoff) for retryable classes; on
   exhaustion the turn fails — `error` event, result rejects, session back to `idle` with
   all pre-failure steps persisted, so the caller retries without losing context.
3. **Store errors fail fast** — no running-from-memory-and-hoping; that manufactures
   unpersisted side effects.
4. **Compaction errors are soft** — warn event, continue (the 80% margin is the runway),
   retry next checkpoint; fatal only on true overflow.
5. **Not errors**: halt (outcome `halted`) and the step cap (outcome `completed`,
   `stopReason: 'max-steps'`, delivers what it has).
**Why:** Each error's *audience* differs — the model can fix tool failures, the caller can
retry provider failures, nobody should paper over store failures.
**Rejected:** Uniform throw-everything (turns every hiccup into a failed turn); infinite
provider retries (hides outages).

### D17 — Provider layer: AI SDK v7 (`ai@7`)
**What:** All model I/O goes through AI SDK v7 (`streamText`, provider packages, usage
reporting, built-in retry). Ari never talks to a provider HTTP API directly. See ADR-0001.
**Why:** Provider switching becomes config, not code; AI SDK's step/usage/reasoning
abstractions match our loop's needs; token usage comes from the model's own reporting
(explicit requirement — no bundled tokenizer).
**Rejected:** Hand-rolled per-provider wrappers — a maintenance treadmill that duplicates a
well-maintained open-source layer.

### D18 — Testing: vitest, TDD
**What:** vitest 4 (already wired) as the sole test runner; development is test-first per
AGENTS.md. The `SessionStore` seam ships with an in-memory adapter — unit tests run without
Redis; the loop is tested through the turn handle's public surface (events + result).
**Why:** The interface is the test surface; two real adapters (Redis, in-memory) prove the
seam.

---

## Defaults

All config knobs — changeable without architectural impact:

| Knob | Default | Note |
|---|---|---|
| Compaction threshold | 80% of model context window | per spec — margin is load-bearing (D7, D16.4) |
| Compaction model | session's main model unless `compaction.model` set | consumers should set a cheap model (haiku-class) |
| Verbatim tail N | 10 messages | covers current tool pairs + last exchange |
| Max steps per turn | 25 | runaway guard |
| Provider retries | 2, exponential backoff | AI SDK default |
| Redis TTL | 7 days, refreshed on activity | short-term store; Postgres archives later |
| Mid-turn message mode | `steer` | per spec |
| Tool effect default | `write` | per spec — safe, sequential |

## Future seams

Every out-of-scope feature already has a place to land — the no-waterfall audit:

| Future feature | Lands on existing seam |
|---|---|
| Long-term memory | `userId` on session meta + a new store adapter |
| Guardrails | pre-hooks + `effect: destructive` classification |
| Observability | the event stream (a tracer is one more consumer) |
| Sub-agents | tools (a sub-agent is a tool whose implementation runs a nested loop) |
| MCP | tool registry (MCP tools are one more tool source) |
| Sandboxing | tool executor adapter |
| Postgres long-term store | second `SessionStore`-shaped persistence target, fed per-step |
| gRPC transport | consuming-service concern — ari's handle/events surface is transport-neutral |

## Next

This document freezes the state flow. Next artifact: the **class diagram** — mapping these
states and seams onto the OOP module structure (agent, loop, session store, tool registry,
scheduler, compactor, hook bus, event emitter).
