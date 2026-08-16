# Class Diagram — Module Structure

Maps the frozen state flow ([agent-loop.md](./agent-loop.md), D1–D18) onto ari's OOP module
structure. Produced by a design-it-twice pass: three parallel designs under opposing
constraints (A: minimal surface, B: maximal flexibility, C: trivial common case), compared on
depth, locality, and seam placement, then merged. Decisions D19–D28 below record what was
taken from which design and why. Control-placement (steer/halt) is grounded in the
framework survey at [../research/steer-halt-placement.md](../research/steer-halt-placement.md).

Package layout: **`ari`** (the everyday surface below), **`ari/redis`** (Redis store adapter —
keeps the redis dependency optional), **`ari/test`** (in-memory store, mock helpers, the
store contract suite). No `ari/extend` yet — see D21.

Internal modules (under `src/`): `session/` (Session + lifecycle), `runtime/` (Runtime loop,
EventChannel, TranscriptWriter), `provider/` (ProviderGateway — AI SDK seam, ADR-0001),
`store/` (SessionStore port + adapters).

---

## Public surface

```ts
// ── factory ──────────────────────────────────────────────────────────────
export function createAgent(config: AgentConfig): Agent;

export interface AgentConfig {
  /** AI SDK v7 models registered BY NAME — sessions store names (data), code
      holds instances (D14/D20). The one external type on the surface (ADR-0001). */
  models: Record<string, LanguageModel>;
  defaultModel: string;                        // key into `models`
  store?: SessionStore;                        // default: memorySessionStore()
  /** String, or (ctx) => string — callback is agent code, never stored in meta. */
  instructions?: string | ((ctx: InstructionsContext) => string);
  tools?: Record<string, Tool>;                // via defineTool(); name = record key (D29)
  hooks?: Hooks;                               // 8 points (D11)
  maxSteps?: number;                           // 25
  compaction?: { threshold?: number; verbatimTail?: number; model?: string /* name */ };
  modelParams?: ModelParams;
  onEvent?: (e: AriEvent) => void;             // agent-wide fire-and-forget tap (D21)
}

/**
 * Register a tool (D29). Schema-first — FlexibleSchema (Zod / Valibot /
 * jsonSchema / …). effect defaults 'write' (D9). One spelling: object form.
 */
export function defineTool<In>(def: {
  description: string;
  input: FlexibleSchema<In>;                   // AI SDK FlexibleSchema (not Zod-hard)
  effect?: 'read' | 'write' | 'destructive';
  execute(input: In, ctx: ToolContext): unknown;  // sync or Promise — normalized
}): Tool<In>;

// ── the Agent: session factory + binder (D25) ────────────────────────────
// Class (like Session). Construct via createAgent — thin ctor holds store /
// lifecycle / runtime; subclassing is not an extension point.
export class Agent {
  /** Create — throws SessionAlreadyExistsError if a supplied sessionId exists (D12). */
  createSession(opts?: CreateSessionOptions): Promise<Session>;
  /** Pure binding, no I/O — existence is checked on the first operation (D12 resume). */
  session(id: string): Session;
  /** Explicit create-if-missing for a caller id (D12). Always returns an existing session. */
  getOrCreate(sessionId: string, opts?: Omit<CreateSessionOptions, 'sessionId'>): Promise<Session>;
  /**
   * Create-or-bind sugar (D25): AgentRunOptions = CreateSessionOptions.
   * no sessionId → create (minted) + run; with sessionId → resume + run
   * (unknown id fails). Caller-chosen create ids: getOrCreate / createSession.
   * Returns `{ session, handle }`.
   */
  run(message: UserMessageInput, opts?: AgentRunOptions): Promise<{ session: Session; handle: TurnHandle }>;
  /** Non-streaming sugar: run then result. Returns `{ session, result }`. */
  complete(message: UserMessageInput, opts?: AgentRunOptions): Promise<{ session: Session; result: TurnResult }>;
  close(): Promise<void>;
}

// ── the Session: all session-addressed verbs (D25) ───────────────────────
export interface Session {
  readonly id: string;
  /** Starts a Turn. Resolves at turn-started (SSE can open cleanly after);
      rejects with SessionNotFoundError / SessionBusyError / ConfigError
      BEFORE any streaming (D27). "run" is a verb only — the noun stays Turn (D24). */
  run(message: UserMessageInput, config?: SessionConfig): Promise<TurnHandle>;
  /** Non-streaming sugar: await run(msg).then(h => h.result). Same loop (D10). */
  complete(message: UserMessageInput, config?: SessionConfig): Promise<TurnResult>;
  steer(message: UserMessageInput): Promise<{ messageId: string }>;
  // queue starts a fresh turn, so it may carry config for that turn's boundary
  // (symmetric with run); steer joins the running turn and cannot (D26).
  queue(message: UserMessageInput, config?: SessionConfig): Promise<{ messageId: string }>;
  halt(): Promise<{ halted: boolean }>;                       // idempotent
  fork(opts?: { atMessageId?: string }): Promise<Session>;    // stamps forkedFrom / forkRoot on the new session
  transcript(): Promise<TranscriptRecord[]>;
  /** Patch session meta between turns — config and/or metadata (D26).
      run(msg, config) is this same patch folded atomically into starting a turn. */
  update(patch: { config?: SessionConfig;
                  metadata?: Record<string, unknown> }): Promise<void>;
}
// steer/queue: no mode flag, no ari-side default — the consumer's UI chooses
// (e.g. a chat UI: enter → steer, shift+enter → queue) (D24).
// Create-vs-resume intent is structural: createSession() vs session(id) (D25 — D12 upheld).

export interface SessionConfig {               // effective config = session meta at turn start,
                                               // over agent defaults; last write wins (D26)
  model?: string;                              // NAME in the registry — Redis-serializable (D20)
  tools?: string[];                            // narrowing only (D14)
  maxSteps?: number;
  compaction?: { threshold?: number; verbatimTail?: number; model?: string };
  modelParams?: ModelParams;
}

// ── the handle ───────────────────────────────────────────────────────────
export interface TurnHandle {
  readonly turnId: string;
  readonly events: AsyncIterable<AriEvent>;    // buffered, non-lossy, single-iteration
  readonly result: Promise<TurnResult>;        // resolves at Idle — spans queued turns (D22)
  halt(): Promise<{ halted: boolean }>;        // sugar for session.halt() (D19)
}
// No `started` promise: session.run() itself resolves at turn-started and carries
// the pre-stream typed failures (D27 — superseded D22's started).

// AriEvent: the 13-event union frozen in agent-loop.md (D10 + compaction-started/finished).
// `turn-started` carries { sessionId, turnId } only — no `created` flag: create-vs-resume
// is structural via createSession()/session() (D25), so the turn need not report it.
// Errors: AriError base + named subclasses per D16, plus additive SessionBusyError
// (turn on busy session) and NoActiveTurnError (send/halt on idle session).

// ── the one public port ──────────────────────────────────────────────────
export interface SessionStore {
  createMeta(meta: SessionMeta): Promise<void>;               // throws on existing id
  getMeta(id: string): Promise<SessionMeta | null>;
  patchMeta(id: string, patch: Partial<SessionMeta>): Promise<void>;
  append(id: string, records: TranscriptRecord[]): Promise<void>;
  read(id: string): Promise<TranscriptRecord[]>;
  copyPrefix(from: string, to: string, throughMessageId?: string): Promise<void>;
  touch(id: string): Promise<void>;                           // TTL refresh
}
export function memorySessionStore(): SessionStore;           // from 'ari/test' too
// from 'ari/redis':
export function redisSessionStore(urlOrClient, opts?: { ttlDays?: number }): SessionStore;
```

Interface invariants (binding, tested through this surface): one running turn per session;
event order per I2 of design C (turn-started first, one terminal event, checkpoint-only
absorption); steer waits for Checkpoint, halt preempts via AbortSignal and discards pending
inbox ("stop means stop", per the frozen Halted→Idle edge); `steer`/`queue`/`halt` are
**location-transparent** — `agent.session(id)` is pure ID-addressing into the Inbox, whose
in-memory implementation is swappable for a distributed one with no signature change (D19).

---

## The diagram

```mermaid
classDiagram
    direction TB

    class Agent {
        <<interface>>
        +createSession(opts) Promise~Session~
        +session(id) Session
        +close()
    }
    class Session {
        <<interface>>
        +id string
        +run(message, config) Promise~TurnHandle~
        +steer(message)
        +queue(message, config)
        +halt()
        +fork(opts) Promise~Session~
        +transcript()
        +update(patch)
    }
    class TurnHandle {
        <<interface>>
        +turnId string
        +events AsyncIterable~AriEvent~
        +result Promise~TurnResult~
        +halt()
    }
    class SessionStore {
        <<interface>>
        +createMeta(meta)
        +getMeta(id)
        +patchMeta(id, patch)
        +append(id, records)
        +read(id)
        +copyPrefix(from, to, through)
        +touch(id)
    }

    class AriAgent {
        facade — validates config, routes the six verbs
    }
    class SessionLifecycle {
        create-load-fork of session data; ID minting (D12, D15)
    }
    class Runtime {
        agent-scoped loop Session holds (D28): start turn, steps→checkpoints→drain;
        store/provider/defaults; later tools hooks config-merge
    }
    class ActiveTurnRegistry {
        sessionId → running turn; one-turn invariant; routes send and halt
    }
    class Inbox {
        steer and queue entries; halt AbortController; read at Checkpoints (D2, D3)
    }
    class CheckpointGate {
        absorbs steered messages; halt check; hands to CompactionGovernor
    }
    class ConfigResolver {
        precedence merge turn gt session gt defaults; write-back at turn start (D14)
    }
    class ModelRegistry {
        name → LanguageModel instance (D20)
    }
    class ToolRegistry {
        tool defs; effect defaulting; active-set narrowing
    }
    class StepExecutor {
        one Step: hooks → model stream → tool phase → persist
    }
    class ProviderGateway {
        the AI SDK seam: streamText, chunk→event mapping, retry classification (ADR-0001)
    }
    class ContextDeriver {
        internal seam: Transcript → Context projection (ADR-0003)
    }
    class WaveScheduler {
        internal seam: calls → Waves by effect (D9)
    }
    class WaveValidator {
        enforces D9 invariants on any schedule
    }
    class ToolInvoker {
        pre-hooks → executor → post-hooks; throw → isError result (D16.1)
    }
    class ToolExecutor {
        internal seam: how tool code physically runs — future sandbox (D21)
    }
    class HookBus {
        sequential continue-mutate-block at 8 points (D11)
    }
    class CompactionGovernor {
        policy: when to compact, proposal validation, marker stamping, soft-fail (D7, D16.4)
    }
    class CompactionStrategy {
        internal seam: how to summarize — default SummarizeCompaction (D8)
    }
    class TranscriptWriter {
        per-step append + watermark; concurrent user-msg persist; halt persist (D5, D6)
    }
    class EventChannel {
        buffered events; started and result assembly; onEvent fan-out (D10)
    }
    class RedisSessionStore
    class MemorySessionStore

    Agent <|.. AriAgent
    Session <.. AriAgent : mints stateless bound views
    TurnHandle <.. EventChannel : public face
    SessionStore <|.. RedisSessionStore
    SessionStore <|.. MemorySessionStore

    AriAgent --> SessionLifecycle
    AriAgent --> Runtime
    AriAgent --> ActiveTurnRegistry
    AriAgent --> ConfigResolver
    Session --> SessionLifecycle
    Session --> Runtime
    SessionLifecycle --> SessionStore
    ActiveTurnRegistry --> Inbox
    ActiveTurnRegistry --> Runtime
    ConfigResolver --> ModelRegistry
    ConfigResolver --> ToolRegistry
    ConfigResolver --> SessionStore : meta write-back

    Runtime --> StepExecutor
    Runtime --> CheckpointGate
    Runtime --> TranscriptWriter
    Runtime --> EventChannel
    Runtime --> HookBus : pre and post turn
    CheckpointGate --> Inbox
    CheckpointGate --> CompactionGovernor

    StepExecutor --> ContextDeriver
    StepExecutor --> ProviderGateway
    StepExecutor --> WaveScheduler
    StepExecutor --> HookBus : pre and post model
    WaveScheduler --> WaveValidator
    StepExecutor --> ToolInvoker
    ToolInvoker --> ToolExecutor
    ToolInvoker --> HookBus : pre and post tool
    ToolInvoker --> ToolRegistry

    CompactionGovernor --> CompactionStrategy
    CompactionGovernor --> ContextDeriver
    CompactionGovernor --> TranscriptWriter
    CompactionGovernor --> HookBus : pre and post compaction
    CompactionStrategy --> ProviderGateway : summarization call

    TranscriptWriter --> SessionStore
    ProviderGateway --> ModelRegistry
```

Reading it against the state flow: `ResolveSession` = SessionLifecycle; `ApplyTurnConfig` =
ConfigResolver; the `Step` composite = StepExecutor (+ ProviderGateway, WaveScheduler,
ToolInvoker); `Checkpoint` = CheckpointGate (+ Inbox, CompactionGovernor); `PersistStep` /
`PersistFinal` = TranscriptWriter; the handle's whole lifecycle = EventChannel. AI SDK types
appear in exactly two classes (ProviderGateway, ModelRegistry) — an SDK major-version
migration is confined there.

Every class maps to one file ≤200 lines (AGENTS.md); `Runtime` and `StepExecutor` are the
ones expected to press against the limit — split their private helpers (or extract
StepExecutor/CheckpointGate from Runtime) before splitting their interfaces.

---

## Decision log (continues agent-loop.md's D1–D18)

### D19 — Steer/halt live on the Agent, addressed by sessionId; handle gets only `halt()`
**What:** `agent.steer(sessionId, msg)`, `agent.queue(sessionId, msg)`, and
`agent.halt(sessionId)` are the canonical control surface — thin writes into the session's
Inbox. *(Respelled by D25: the ID-addressing is now written `agent.session(id).steer(...)` —
same substance, fluent spelling.)* `TurnHandle.halt()` exists as
delegating sugar so the SSE route can wire client-disconnect → abort. No steer/queue on the
handle.
**Why:** The framework survey ([research note](../research/steer-halt-placement.md)) shows
placement follows process topology: handle-methods suit same-process CLIs (Claude SDK),
ID-addressed top-level control suits server shapes (LangGraph Platform, Agno) — and ari's
consumer is a server whose non-SSE routes hold only a sessionId. Handle-only would force
every consumer to build a sessionId→handle registry, which is ari's job
(ActiveTurnRegistry). ID-addressed signatures are location-transparent: multi-process later
= Inbox implementation swap, zero API break. `sessionId` alone suffices because one session
has at most one running turn (ADR-0002). See ADR-0005.
**Rejected:** Handle-primary (Claude SDK shape — wrong topology for us); full steer/queue
mirroring on the handle (design B — surface without a caller).

### D20 — Public surface: design C's ergonomics, with the model registry by name
**What:** *(SessionRef and `handle.started` later superseded — D25 replaced the union with
the structural createSession/session split; D27 folded `started` into async `run`.)*
One factory + seven-verb Agent + handle, `SessionRef` as the literal HTTP body
shape, `handle.started` for pre-stream typed failures, defaults everywhere (design C) — but
models are registered **by name** (`models`/`defaultModel`, sessions and turn configs store
the *name*), and the D16 named error classes are kept (plus additive `SessionBusyError`,
`NoActiveTurnError`).
**Why:** C won the common-caller comparison outright (~60-line consumer integration). But
C's `SessionConfig.model?: LanguageModel` cannot be serialized into Redis session meta —
only design B's name registry is consistent with D14's "sessions are data, code holds
instances." Named error classes are frozen D16 surface; design A's single-class collapse
saved exports by bending a frozen decision.
**Rejected:** A's two-export surface (bends D16, no model registry); model instances in
session config (unserializable — latent bug).

### D21 — Internal shape: design B's kernel/policy architecture, seams kept internal
**What:** The governor/strategy splits from design B — CompactionGovernor owns *when*/
validation/marker-stamping while CompactionStrategy owns *how*; WaveValidator enforces D9 on
whatever WaveScheduler proposes; ToolInvoker owns hooks/error-mapping while ToolExecutor
owns physical execution; ContextDeriver isolates the ADR-0003 projection. But these are
**internal seams** — not exported. Public seams now: `SessionStore` (+ injected
`LanguageModel`s) and the `onEvent` agent-wide tap. No `ari/extend` subpath yet.
**Why:** Two-adapter discipline: only the store has two real adapters today (Redis,
in-memory). B's other seams' second adapters are roadmap features — hypothetical seams, and
exporting them buys semver pressure on ~10 contracts for zero current capability. Keeping
B's *shape* internally means promoting any seam later (sandbox → ToolExecutor, memory →
ContextDeriver/CompactionStrategy, MCP → tool source on ToolRegistry) is purely additive —
the no-waterfall guarantee without the mortgage. `onEvent` is public now because all three
designs independently identified fleet-observability as the one hole in handle-only events,
its cost is one fire-and-forget method, and its second adapter (test CollectingSink) is real
and used by our own suite.
**Rejected:** Exporting all ten seams (B — semver mortgage on hypothetical seams); no
internal seams (A — every future promotion becomes surgery on a fat loop).

### D22 — Handle semantics: `started` *(superseded by D27)*, span-to-Idle, halt-discards-queue
**What:** `started` resolves at `turn-started` and rejects with typed errors before any
event streaming. `result` resolves at the state flow's Idle — queued messages' turns ride
the same handle/stream (`DrainQueue → Step` on one SSE connection). `halt` discards pending
inbox contents.
**Why:** `started` converts the "error after SSE headers sent" bug class into ordinary HTTP
status codes. Span-to-Idle is the frozen state flow read literally, and means steer/queue
need no client reconnect protocol. Halt-discards-queue is the frozen Halted→Idle edge
(bypassing DrainQueue): a user pressing stop means stop, not "stop, then run my queued
messages anyway."
**Rejected:** `queue()` returning the successor turn's handle (design B) — a second stream
per queued message re-introduces the reconnect problem span-to-Idle exists to avoid.

### D24 — Naming: `run()` as the turn-starting verb; `steer`/`queue` as explicit methods
**What:** The turn-starting method is `agent.run(...)` — "run" is strictly a verb in ari;
the noun for the unit of work remains **Turn** (`TurnHandle`, `turn-started`, `TurnResult`),
and "run" as a noun is banned in the glossary. Mid-turn messages are two named methods,
`steer(sessionId, msg)` and `queue(sessionId, msg)` — no mode flag and no ari-side default;
the consumer's UI supplies the default (a chat UI: enter → steer, shift+enter → queue,
matching Claude Code's convention).
**Why:** `turn` as a verb read awkwardly, and `run()` matches the field (OpenAI Agents SDK,
Agno) — but adopting "run" as a *noun* would give one concept two names, so the glossary
guardrail is part of the decision. The steer/queue split puts CONTEXT.md's own verbs on the
interface, making call sites self-documenting; D4's "default steer" moves from an API
option's default value to the consumer's UX layer, where the choice is actually made.
**Rejected:** `send(msg, {mode})` with default `'steer'` (original D20 shape — call sites
opaque, default buried in an options object); `startTurn()` (most glossary-consistent but
clumsier than `run()`, and the noun-guardrail preserves consistency at lower cost).

### D23 — Package layout: `ari`, `ari/redis`, `ari/test`
**What:** Everyday surface on the root import; the Redis adapter on a subpath (redis stays
an optional dependency); `ari/test` ships `memorySessionStore`, mock-model helpers, and the
`sessionStoreContract` suite that both shipped adapters pass and future adapters (Postgres)
run against.
**Why:** Keeps the root import free of infra dependencies; the exported contract suite turns
"write a store adapter" into "make this suite pass" (design B's best testing idea, kept even
though its seam catalog was not).

### D25 — Agent/Session split: session-addressed verbs live on a `Session` view
**What:** `Agent` shrinks to `createSession` / `session(id)` / `close`. Everything
session-addressed — `run`, `steer`, `queue`, `halt`, `fork`, `transcript`, `update` — lives
on `Session`, a **stateless bound view** (no I/O at binding, no cached data; existence
checked on first operation). `fork` returns a `Session`. The `SessionRef` union is deleted:
create-vs-resume intent (D12) is now structural — `createSession()` creates (throws
`SessionAlreadyExistsError`), `session(id)` operations resume (throw
`SessionNotFoundError`).
**Why:** Fork and transcript are session-data operations, not agent behavior — hanging them
on `Agent` flattened the runtime-vs-session-data distinction. Sub-agents made it load-
bearing: a sub-agent is a *different* `Agent` instance whose tool creates its own child
`Session` (lineage via `metadata.parentSessionId` until sub-agents become first-class), so
session verbs must not belong to any one agent's method list while a *running turn* is still
necessarily executed by one agent — which is exactly what the bound view expresses. Session
*data* stays agent-agnostic (any agent on the same store can read/fork it); the *binding* is
per-agent. ADR-0005's substance is unchanged: control is still agent-side and ID-addressed
— `session(id)` *is* the address. Linguistically “the agent runs” is natural, but in a
server one `Agent` serves many concurrent sessions; `run` names “start a turn **in this
session**,” not “the session is the brain.”
**Sugar:** `agent.run(msg)` / `agent.run(msg, { sessionId })` is create-or-bind over
`session.run`, returning `{ session, handle }`. Omitting `sessionId` mints a session per
call. With `sessionId`, resume only — unknown id → `SessionNotFoundError` (not
`getOrCreate`). No attached-session slot. Mid-turn control stays on `Session`.
**Also:** `getOrCreate(id)` — explicit create-if-missing when the caller supplies the id
and wants a session that always exists (D12 amendment). Compose as
`const s = await agent.getOrCreate(id); await s.complete(msg)` when that policy is desired.
**Rejected:**
- Flat sessionId-parameter methods on `Agent` for *all* session verbs (D19's original
  spelling — blurs runtime vs session data, collides with sub-agents). `run` / `getOrCreate`
  are the narrow exceptions.
- A stateful Session object with cached history (staleness questions, invites misuse).
- **One session permanently attached to the agent** (`agent.currentSession = …`) — process-
  scoped agents handle many sessions; a single attached session is a shared-state bug under
  concurrency. `agent.run(msg)` without an id **creates** a session per call; it does not
  remember the last one.
- Moving tools/hooks/model registries onto Session so `run` “has what it needs” — those are
  agent code; Session holds only serializable selections (D14/D26). Wiring uses `Runtime`
  (D28), not constructor drilling. Cardinality and config ownership: see D28.
- Inferred create on resume APIs (`session(id)`, `run` with sessionId) — still forbidden
  (D12); use `getOrCreate` when create-if-missing is intentional.

### D26 — Session state: `update()` + config-as-selection; no agent-level state
**What:** `session.update({ config?, metadata? })` patches session meta between turns. One
semantic for all reconfiguration: *patch session meta, applied at the next turn start* —
`run(msg, config)` is the same patch folded atomically into starting a turn; last write
wins; effective config = session meta over agent defaults; nothing changes mid-turn (D14).
`queue(msg, config)` likewise carries config, since a queued message starts a fresh turn
whose boundary the config applies at — symmetric with `run`. `steer` cannot: it joins the
already-running turn, whose config is locked. So the config carriers are `run`, `queue`, and
`update()`; `steer` is message-only.
Session config carries **only serializable selections** — model *names*, tool *name lists*,
`instructions` *strings*, `modelParams` — pointing into the agent's code registries where
needed; tool selection removes tools from the model's context entirely, while hooks veto
conditionally at call time (complementary, not redundant). Agent `instructions` may also be
a callback (code — never stored on the session). There is deliberately **no mutable
agent-level state object**: cross-session state belongs to the consumer's backend or the
future memory module keyed on `userId`; ephemeral logic state lives in hook/tool closures.
**Why:** The metadata bag was readable by hooks but had no public write path — `update`
closes that gap for system-driven changes (plan upgraded, feature flag flipped) without
requiring a user message. Registration-vs-selection keeps D14's code/data line type-enforced: a session
loadable from Redis can never carry a function. Agent-level mutable state on a process-wide
singleton is a shared-state bug factory with no owner.
**Rejected:** Config changes only via `run` overrides (no path for message-less changes);
separate metadata-setter and config-setter methods (two names for one meta-patch); an
`agent.state` bag (no serialization story, no owner, invites cross-session coupling).

### D27 — `run()` is async and resolves at turn-started; `handle.started` is gone
**What:** `session.run(msg, config?): Promise<TurnHandle>` — resolves when `turn-started`
is emitted, rejects with the typed pre-stream errors (`SessionNotFoundError`,
`SessionBusyError`, `ConfigError`) before any streaming. The handle keeps only
`turnId` / `events` / `result` / `halt()`.
**Why:** D22's `started` promise existed because design C's `run` returned synchronously —
which was only necessary to learn a freshly-minted sessionId. D25 removed that need: the
caller already holds the `Session`, so its id precedes `run`. With `events` buffered and
non-lossy, nothing requires the handle before the turn starts. Same guarantees (clean
404/409 before opening SSE), one less concept.
**Rejected:** Sync return + `started` (a patch for a constraint D25 deleted); resolving at
turn *completion* (that's `result` — would kill streaming).

### D28 — Session stays thin: `Runtime` holds the loop
**What:** `Session` constructor takes `(id, lifecycle, runtime)` only. `Runtime` is
agent-scoped: store, provider gateway, a `SessionConfig` defaults bag, the turn loop, and
later tools/hooks. `session.run` loads transcript + meta via lifecycle, then
`runtime.start(..., sessionConfig)`; effective config = `{ ...defaults, ...sessionConfig }`
(D14 skeleton — turn override later). Mid-session changes stay session **config** (data),
not fields on `Session`. `Agent` is likewise a class with a thin ctor
`(store, lifecycle, runtime)`; `createAgent` validates and wires.

**Cardinality:**
```
createAgent(config)
       │  1 : 1
       ▼
    Runtime     ← hooks, tools, defaults, gateway (one agent's code)
       │  1 : many
       ▼
    Session × N ← thin bind: id + lifecycle + *same* Runtime
```
- **Agent ↔ Runtime = 1:1.** One `createAgent` builds one Runtime. A Runtime always
  carries exactly that agent's hooks/tools/defaults — never a mix of agents.
- **Runtime ↔ Session = 1:N.** Many concurrent sessions reuse the same Runtime. They
  differ by session id and what's in the store for that id (transcript, `config`,
  `metadata`). Runtime does not cache per-session history; each `start` loads from the
  store, merges defaults ◃ session config, runs the turn, appends under that id.
- **Sub-agent = other Agent = other Runtime.** A nested agent is a separate
  `createAgent` (own hooks/tools/defaults). It may share a `SessionStore`; child sessions
  use `metadata.parentSessionId` for lineage (D25). Do not reuse the parent's Runtime for
  a differently configured sub-agent.

**Config ownership (not two competing owners — two merge inputs):**
- Agent → Runtime at wire time: **defaults** (live agent defaults bag).
- Session → Runtime per `start`: **this turn's session selections** from meta.
- Hooks/tools (code) register on `AgentConfig`, live on Runtime; Session never holds
  functions. Policy that depends on `metadata` (e.g. a UI flag) is either consumer
  `session.update({ config })` or a hook that reads meta at turn start — ari does not
  interpret metadata.

**Why:** Avoids drilling every new collaborator through `Session`'s constructor as the MVP
grows; keeps the D14 line (code on the agent/runtime, selections on the session); shared
Runtime is safe because registries are immutable after boot and per-session state lives in
the store. Symmetric class shape for Agent/Session — extension remains registries/ports,
not subclassing. No separate `TurnRunner` layer: Runtime *is* the loop entry; extract
StepExecutor/CheckpointGate when those grow, not a pass-through wrapper.
**Rejected:** Growing `Session(id, store, gateway, tools, hooks, …)`; giving each Session
its own copy of registries; putting `run` on Agent to “avoid drilling” (drilling moves to
Agent methods and reopens D25's rejected shapes); `new Agent(config)` as the public entry
(validation/wiring belong in `createAgent`); a `TurnRunner` class that only forwards to
the same collaborators Runtime already holds; baking agent defaults into session meta at
create (freezes defaults into the store, couples session data to the creating agent, breaks
“same store, different agent” binding).

### D29 — Tool definition: schema-first progressive API (TypeScript camp)
**What:** Tools register via `defineTool` into `AgentConfig.tools: Record<string, Tool>`
(name = record key). Every tool requires `description` + runtime `input` schema
(`FlexibleSchema` — Zod / Valibot / `jsonSchema` / …) + `execute` in a single object
form: `{ description, input, effect?, execute }`. `effect` defaults to `write` (D9).
Zod is the recommended consumer schema library but **not** a hard dependency of
`ari`. Future knobs (approval, etc.) grow as optional fields on the same helper or on
existing seams (D11) — not a second tool DSL.
**Why:** Survey of agent frameworks ([research note](../research/tool-definition-apis.md))
shows two camps: Python frameworks (ADK, Agno, OpenAI Agents Python) accept bare
functions because they introspect signatures/docstrings at runtime; TypeScript peers
(Claude Agent SDK, OpenCode, OpenAI Agents JS, Mastra, AI SDK) always require an
explicit schema because TS erases types. ari is TypeScript and already on AI SDK —
Camp B is the honest fit. One object-form helper matches that mainstream (no competing
spellings). Record-key names avoid a redundant `name`/`id` field.
**Rejected:** Bare `tools: { multiply: (a, b) => … }` with inferred schema (no runtime
types); generic `{ input: string }` schemas for all bare functions (weak model guidance);
making Zod a hard dependency of the package (FlexibleSchema already accepts multiple
libraries); a function-first `defineTool(fn, options)` overload (two ways to say the
same thing without a capability difference); a separate “simple tools” vs “full tools”
API surface.

---

## Consumer idiom — lazy session creation

The recommended consumer shape: no create endpoint; a session materializes only when the
first message arrives. Abandonment policy is business logic and lives in the consumer:

```ts
// POST /run   body: { sessionId?, message, config? }
const session = req.body.sessionId
  ? agent.session(req.body.sessionId)                       // resume
  : await agent.createSession({ userId: req.user.id });     // first message creates

const handle = await session.run(req.body.message, req.body.config);  // 404/409 before SSE
reply.sse();
for await (const ev of handle.events) reply.sse.write(toUiPart(ev));
// steer / queue / halt / fork arrive on their own routes as
// agent.session(id).steer(msg) etc.; frontend maps enter → steer, shift+enter → queue.
```

---

## Next

Design frozen through class level. Next: `/to-spec` → `/to-tickets` to decompose into
GitHub issues, then TDD implementation (vitest, through the public surface only).
