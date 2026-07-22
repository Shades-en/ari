# Where "steer" and "halt" live in agentic frameworks

> Research note (2026-07-22). `docs/research/` is the convention for research notes,
> alongside `docs/design/` (design docs) and `docs/adr/` (ADRs). All claims below are
> sourced from primary sources only: official docs and framework source code.
>
> **Question:** for a running agent turn, where does the public interface put
> *steer* (inject a new user message into the running turn) and *halt* (cancel
> mid-stream)? On the top-level agent/runner addressed by a session/run ID, on the
> run/stream handle returned at start, or somewhere else — and how does each handle
> (a) in-flight LLM stream cancellation, (b) join-current-run vs queue-next-run,
> (c) cross-process addressing?

Vocabulary note: each framework's terms are mapped to ari's ([CONTEXT.md](../../CONTEXT.md))
where useful — *Session/Turn/Step*, *Steer*, *Queue*, *Halt*, *Checkpoint*, *Inbox*,
turn handle (D10).

---

## 1. Claude Agent SDK (TypeScript)

**Placement: methods on the run handle** (the `Query` object returned by `query()`),
plus an `AbortController` option supplied at start. There is no session-ID-addressed
control API — `resume: sessionId` starts a *new* query over an old session; it does not
attach to a running one.

`query()` returns a `Query` that extends `AsyncGenerator<SDKMessage, void>` with control
methods ([TypeScript SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript)):

```typescript
function query({ prompt, options }: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options?: Options;
}): Query;

interface Query extends AsyncGenerator<SDKMessage, void> {
  interrupt(): Promise<SDKControlInterruptResponse | undefined>;
  streamInput(stream: AsyncIterable<SDKUserMessage>): Promise<void>;
  setModel(model?: string): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  stopTask(taskId: string): Promise<void>;
  close(): void;
  // ... introspection methods elided
}
```

**Steer — streaming input mode.** The `prompt` may be an
`AsyncIterable<SDKUserMessage>`; new user messages are pushed by yielding from the
generator, or after start via `query.streamInput(stream)`. This is the *only* way to
deliver mid-run messages — single-string mode explicitly does **not** support "dynamic
message queueing" or "real-time interruption"
([streaming vs single mode](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)).

```typescript
async function* generateMessages(): AsyncGenerator<SDKUserMessage> {
  yield { type: "user", message: { role: "user", content: "Analyze this codebase" },
          parent_tool_use_id: null };
  await new Promise((r) => setTimeout(r, 2000));
  yield { type: "user", message: { role: "user", content: "Also check the tests" },
          parent_tool_use_id: null };
}
for await (const message of query({ prompt: generateMessages() })) { /* ... */ }
```

**Steer vs queue semantics.** The docs describe mid-run messages as *queued*:
"Queued Messages — send multiple messages that process sequentially, with ability to
interrupt" ([streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)).
The interrupt receipt confirms the queue model: on CLI ≥ 2.1.205, `interrupt()`
resolves with `{ still_queued: string[] }` — "the interrupt receipt lists still-queued
message UUIDs that will run after the interrupt"
([TypeScript SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript)).
So the SDK's public contract is queue-shaped (ari's *Queue*); the agent process decides
when queued input is absorbed. There is no per-message steer-vs-queue flag.

**Halt.** Two mechanisms:

1. `query.interrupt()` — graceful interrupt of the current work; **only available in
   streaming input mode** ([TypeScript SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript)).
2. `options.abortController` (`AbortController`, default `new AbortController()`) —
   hard external cancellation; works in both modes:

```typescript
const controller = new AbortController();
const q = query({ prompt: "Long task", options: { abortController: controller } });
setTimeout(() => controller.abort(), 5000);
```

**Cross-process:** none in the SDK surface. `interrupt()`, `streamInput()`, and the
`AbortController` all require holding the in-process `Query` object / controller.
Cross-process control is left to the embedding application.

---

## 2. OpenAI Agents SDK (TypeScript and Python)

**Placement: split.** Halt lives on the *start options* (JS: an `AbortSignal` passed to
`run()`) or the *stream handle* (Python: `result.cancel()`). Human-in-the-loop
"interruptions" (the SDK's pause-for-approval mechanism) live on a serializable
`RunState`. There is no mid-run message injection at all — new input means a new run.

### TypeScript (`@openai/agents`)

**Halt = AbortSignal at start.** `run(agent, input, options)` accepts `signal` in its
shared options
([run.ts source](https://github.com/openai/openai-agents-js/blob/main/packages/agents-core/src/run.ts)):

```typescript
type SharedRunOptions<...> = {
  context?: ...;
  maxTurns?: number | null;
  signal?: AbortSignal;
  previousResponseId?: string;
  conversationId?: string;
  session?: Session;
  // ...
};
```

`StreamedRunResult` has **no public `cancel()` method** — it holds an internal
`#abortController` combined with the caller's `signal`, and aborts when the caller's
signal fires or when the returned `ReadableStream` is cancelled
([result.ts source](https://github.com/openai/openai-agents-js/blob/main/packages/agents-core/src/result.ts)):

```typescript
this.#readableStream = new _ReadableStream<RunStreamEvent>({
  start: (controller) => { this.#readableController = controller; },
  cancel: () => {
    if (!this.#abortController.signal.aborted) {
      this.#abortController.abort();
    }
  },
});
```

The handle exposes `cancelled: boolean` and `completed: Promise<void>` getters; the
abort path also reconciles half-streamed tool calls ("Failed to reconcile streamed tool
calls after abort" handling in `run.ts`).

**"Interruptions" = pause-for-approval, not steering.** When a tool needs approval,
"the SDK pauses the run, returns `interruptions`, and lets you resume later from the
same `RunState`": resolve each with `result.state.approve(interruption)` /
`result.state.reject(interruption)`, then resume with `runner.run(agent, state)`
([human-in-the-loop guide](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)).

**Cross-process = serialize the state, not address the run.** "You can serialize the
state using `result.state.toString()` … and resume later on by passing the serialized
state into `RunState.fromString(agent, serializedState)`" — designed so approvals
survive server shutdown ([human-in-the-loop guide](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)).
But this only works at the pause points the SDK itself created; there is no API to
halt or message a live run from another process.

### Python (`openai-agents`)

`Runner.run_streamed()` returns `RunResultStreaming`, and here halt *is* a handle
method — with a graceful/immediate mode split that directly mirrors ari's
halt-vs-checkpoint distinction
([RunResultStreaming reference](https://openai.github.io/openai-agents-python/ref/result/)):

```python
cancel(mode: Literal["immediate", "after_turn"] = "immediate") -> None
```

- `"immediate"`: "Stop immediately, cancel all tasks, clear queues (default)"
- `"after_turn"`: "Complete current turn gracefully before stopping" — lets the LLM
  call finish, executes pending tool calls, saves session state, stops before the
  next turn

**Steer:** absent. Conversation continuity is between runs — `Sessions` auto-inject
history, or `conversation_id` / `previous_response_id` link server-side threads
([running agents guide](https://openai.github.io/openai-agents-python/running_agents/)).
A "double-text" is simply the next `Runner.run(...)` call.

**Cross-process:** none for cancellation; `cancel()` requires the in-process result
object.

---

## 3. LangGraph / LangGraph Platform

The most complete answer in the survey, split across two layers.

### OSS library: checkpoint-based interrupts, thread-ID addressed resume

`interrupt()` is called *inside a node*; it pauses by checkpointing and raising:
"the runtime saves the complete graph state using the configured checkpointer" and the
function works "by throwing a special exception"
([interrupts docs](https://docs.langchain.com/oss/python/langgraph/interrupts)).
The process does not stay alive — the run *exits*, and resumption is a fresh
invocation addressed by **thread ID**, carrying a `Command`:

```python
from langgraph.types import interrupt, Command

def approval_node(state: State):
    approved = interrupt("Do you approve this action?")
    return {"approved": approved}

config = {"configurable": {"thread_id": "thread-1"}}
graph.invoke({"input": "data"}, config=config)          # pauses at interrupt
graph.invoke(Command(resume=True), config=config)        # resumes — same thread_id
```

"You must use the same thread ID when resuming" — the thread ID is "your persistent
cursor" ([interrupts docs](https://docs.langchain.com/oss/python/langgraph/interrupts)).
Note the re-execution caveat: on resume "the runtime restarts the entire node from the
beginning — it does not resume from the exact line where interrupt was called."

So in OSS LangGraph, "steer/halt placement" dissolves: there is no live handle to
control, because a paused run is *data* (a checkpoint), and control operations are new
invocations on the top-level graph addressed by thread ID.

### LangGraph Platform: runs as server-side resources, addressed by (thread_id, run_id)

**Halt** is a client method addressed by IDs — fully cross-process
([cancel run how-to](https://docs.langchain.com/langgraph-platform/cancel-run)):

```python
await client.runs.cancel(thread_id, run_id, action="interrupt", wait=False)
```

- `action="interrupt"` (default): "stops the worker executing the run and marks the
  run as `interrupted`. Nothing is deleted" — checkpoints intact, resumable.
- `action="rollback"`: "stops the run and then removes it and its checkpoints from
  storage."

**Steer-vs-queue is a named, per-message policy — "double texting."** A new run
created on a busy thread carries a `multitask_strategy`
([double texting concept](https://docs.langchain.com/langgraph-platform/double-texting),
[interrupt how-to](https://docs.langchain.com/langgraph-platform/interrupt-concurrent)):

| Strategy | Behavior (quoted from docs) |
|---|---|
| `enqueue` (default) | "allows the current run to finish before processing any new input" — ari's *Queue* |
| `interrupt` | "halts the current execution and preserves the progress made up to the interruption point. The new user input is then inserted, and execution continues from that state" — halt-then-steer |
| `rollback` | "halts the current execution and reverts all progress — including the initial run input — before processing the new user input" |
| `reject` | "rejects any additional incoming runs while a current run is in progress" |

```python
run = await client.runs.create(
    thread["thread_id"], assistant_id,
    input={"messages": [{"role": "user", "content": "what's the weather in nyc?"}]},
    multitask_strategy="interrupt",
)
await client.runs.join(thread["thread_id"], run["run_id"])
```

Notably, the `interrupt` strategy is *not* ari's Steer — it does not join the running
turn at a checkpoint; it kills the current run (keeping progress) and starts a new one
with the new input. The docs warn about the resulting seam: "a tool call may have been
initiated but not yet completed at the time of interruption. In these cases, handling
or removing partial tool calls may be necessary"
([double texting concept](https://docs.langchain.com/langgraph-platform/double-texting)).
LangGraph has no mode that absorbs a message into a still-running turn.

**Cross-process:** first-class. Because runs live server-side and are addressed by
`(thread_id, run_id)` over HTTP, any process holding the IDs can cancel or double-text.

---

## 4. Vercel AI SDK (v7, `ai` package)

**Placement: start-time options and callbacks only.** No handle control methods, no
message injection, no run registry. (Relevant to ari doubly, since ari sits *on top*
of AI SDK v7 per D17.)

**Halt = `abortSignal` in.** "The AI SDK functions have an `abortSignal` argument that
you can use to cancel a stream"; the canonical server pattern forwards the HTTP
request's own signal, and `onAbort` handles partial-result persistence
([stopping streams](https://ai-sdk.dev/docs/advanced/stopping-streams)):

```javascript
const result = streamText({
  model: "xai/grok-4.5",
  prompt,
  abortSignal: req.signal,
  onAbort: ({ steps }) => {
    // persist partial results — called on abort instead of onFinish
  },
});
```

`onAbort`'s documented use cases are exactly ari's D3 persist-partial behavior:
"persisting partial conversation history to database" and "cleaning up server-side
resources" ([stopping streams](https://ai-sdk.dev/docs/advanced/stopping-streams)).
Client-side, `useChat`/`useCompletion` expose `stop()`, which aborts the fetch so the
signal propagates server-side; UI message streams should pass
`consumeSseStream: consumeStream` so aborts are processed even after the client
disconnects. Caveat noted in docs: "stream abort functionality is not compatible with
stream resumption."

**Steer = absent externally; the checkpoint seam exists as a callback.** The agent
loop's `prepareStep` runs before every step and may return replacement `messages`,
`model`, `activeTools`, `toolChoice`
([loop control](https://ai-sdk.dev/docs/agents/loop-control)):

```javascript
prepareStep: ({ stepNumber, steps, messages }) => {
  // may return { messages: transformed, model: other, activeTools: [...] }
}
```

`prepareStep` is a *configured* hook, not an operation: a consumer wanting external
mid-run injection must build their own inbox and drain it inside `prepareStep` (which
is, in effect, what ari's Checkpoint/Inbox design does natively). `stopWhen`
(`isStepCount(n)`, `hasToolCall(...)`, custom predicates) is loop-termination policy,
not external halt.

**Cross-process:** none. Abort propagation is tied to the HTTP request that carries
the stream.

---

## 5. Agno (brief)

**Placement: method on the top-level `Agent`, addressed by `run_id`** — the purest
"(a)" answer in the survey.

```python
success = agent.cancel_run(run_id)   # bool — True if marked for cancellation
```

The `run_id` is captured from the first streamed chunk; the docs' example cancels from
a different thread than the one consuming the stream
([agent run cancellation](https://docs.agno.com/run-cancellation/agent-cancel-run)).
Semantics are cooperative and checkpoint-based, not mid-stream: "Agent, team, and
workflow runs stop when they reach the next cooperative cancellation checkpoint"; it
"does not roll back external side effects"
([run cancellation overview](https://docs.agno.com/run-cancellation/overview)).
Streaming consumers observe a `RunCancelledEvent`; non-streaming callers get a
`RunOutput` with `RunStatus.cancelled`. Cancellation is also available "via API
endpoints" in AgentOS deployments
([overview](https://docs.agno.com/run-cancellation/overview)). No steer mechanism —
mid-run input is not supported; cancellation only.

---

## Comparison table

| Framework | Steer/halt placement | Halt mechanism | Steer vs queue | Cross-process |
|---|---|---|---|---|
| **Claude Agent SDK (TS)** | Run handle (`Query.interrupt()`, `Query.streamInput()`); `AbortController` passed at start | `interrupt()` (graceful, streaming mode only) or external `abortController.abort()` (hard) | Mid-run messages are **queued**, processed sequentially; `interrupt()` receipt reports `still_queued` UUIDs; no per-message flag | None — requires holding the `Query` object |
| **OpenAI Agents (TS)** | `AbortSignal` in `run()` options; `RunState` for approval pauses | External `AbortSignal` fires internal controller; or cancel the `ReadableStream`; no public `cancel()` on handle | No steering; new input = new run (sessions/`previousResponseId` carry history) | Only at SDK-created pause points, via `RunState.toString()` / `fromString()` |
| **OpenAI Agents (Py)** | Stream handle: `RunResultStreaming.cancel()` | `cancel(mode="immediate")` kills tasks/queues; `"after_turn"` finishes turn, saves session, stops | No steering; new input = new run | None |
| **LangGraph OSS** | No live handle — paused run is a checkpoint; resume = new `invoke` on graph addressed by `thread_id` | `interrupt()` inside node: checkpoint + special exception; process exits; node re-runs from top on resume | `Command(resume=...)` answers a pause; no join-running-turn | Yes by construction — any process with the checkpointer + `thread_id` can resume |
| **LangGraph Platform** | Top-level client, addressed by `(thread_id, run_id)` | `runs.cancel(thread_id, run_id, action="interrupt"\|"rollback")` — worker stopped, checkpoints kept or rolled back | `multitask_strategy` per new run: `enqueue` / `interrupt` (kill + restart with new input, not mid-turn join) / `rollback` / `reject` | Yes — first-class, HTTP-addressed server-side runs |
| **Vercel AI SDK v7** | Start-time options only (`abortSignal`, `onAbort`, `prepareStep`) | `abortSignal` (typically `req.signal`) kills the stream; `onAbort` receives completed `steps` for partial persistence | None external; `prepareStep` is the configured per-step seam a consumer could drain an inbox through | None — tied to the HTTP request |
| **Agno** | Top-level `Agent`, addressed by `run_id` | `agent.cancel_run(run_id)` — cooperative, takes effect at next checkpoint; `RunCancelledEvent` / `RunStatus.cancelled` | No steering | Via AgentOS API endpoints |

## Patterns and best practices

1. **Placement follows process topology.** Frameworks that assume the caller and the
   run share a process put control on the handle (Claude SDK, OpenAI SDKs, AI SDK).
   Frameworks that assume a server put control on a top-level object addressed by IDs
   (LangGraph Platform, Agno). Nobody makes handle methods work cross-process; the
   moment control must cross a request boundary, the interface migrates to
   *top-level operation + ID*.

2. **Two-tier cancellation is the norm.** Almost every framework distinguishes a hard
   abort from a graceful one: Claude SDK `abortController` vs `interrupt()`; OpenAI
   Python `"immediate"` vs `"after_turn"`; LangGraph `rollback` vs `interrupt`;
   Agno is graceful-only (checkpoint-cooperative). Hard abort = AbortSignal killing
   the in-flight stream; graceful = stop at a step/turn boundary. Ari's D3 (halt is
   the one immediate signal; everything else waits for a checkpoint) matches the
   field consensus, and AI SDK's `onAbort({ steps })` is purpose-built for D3's
   persist-partial-on-halt.

3. **True steering (join the running turn at a checkpoint) is rare.** Only the Claude
   Agent SDK delivers mid-run user messages into a live agent process at all — and
   its public contract is queue-shaped, with absorption timing owned by the agent.
   LangGraph's `interrupt` double-texting strategy *approximates* steering by killing
   and restarting with preserved state, which its own docs admit leaves partial tool
   call cleanup to the graph author. Ari's checkpoint-absorbed Steer (D4) is a
   stronger semantic than any surveyed public API offers: no wasted in-flight tokens
   (unlike LangGraph interrupt), no waiting for turn end (unlike enqueue).

4. **Pause-for-input is checkpoint-based everywhere it exists.** LangGraph
   `interrupt()`/`Command(resume=...)` and OpenAI's `RunState` approval flow both
   turn a paused run into serializable *data* resumable by ID from any process. This
   is the durable-workflow answer to cross-process control — worth remembering for
   ari's future human-approval hooks (D11), but orthogonal to steer/halt of a live
   turn.

5. **AbortSignal is the lingua franca for hard cancellation** in every TypeScript
   surface surveyed (Claude SDK, OpenAI JS, AI SDK). A halt API that ultimately fires
   an `AbortSignal` composes with the entire ecosystem underneath — including the
   `streamText({ abortSignal })` call ari already plans to make.

## Implications for ari

The Fastify constraint is decisive: the SSE route holds the turn handle, but *other*
route handlers — `POST /sessions/:id/messages` (steer/queue), `POST
/sessions/:id/halt` — receive only a `sessionId`. Under pattern 1 above, ari's
consumer topology is the LangGraph-Platform/Agno shape (control arrives on a
different request than the one streaming), even though ari itself is an in-process
library like the Claude SDK. A handle-only surface (Claude SDK's choice) would force
the consuming HTTP service to build a sessionId → handle registry itself — pushing exactly the
plumbing ari's Inbox (D2) already owns out to every consumer.

**Recommendation: (c) both, with agent-level as the primary surface and the handle as
scoped sugar.**

- **Primary: methods on the Agent, addressed by `sessionId`** —
  `agent.steer(sessionId, message, { mode: 'steer' | 'queue' })` and
  `agent.halt(sessionId)`. These are thin writes into the per-session Inbox that D2
  already defines ("written by callers at any time; read by the loop only at
  checkpoints (halt excepted)") — the Inbox *is* a sessionId-addressed control
  channel, so the agent-level API is its natural public face, not new machinery.
  `sessionId` suffices as the address because one session has at most one running
  turn (D2); no `runId` is needed, which is simpler than LangGraph's
  `(thread_id, run_id)` pair. Unknown session or no running turn → typed result/error
  consistent with D16, so a consumer can distinguish "steered", "no turn running —
  queued/started/rejected per policy", and "no such session".

- **Convenience: `halt()` (and optionally `steer()`) on the turn handle**, delegating
  to the same Inbox path. The handle already exists (D10) and the SSE route holding
  it is the one place a same-request halt (client disconnect → halt) is natural —
  mirroring AI SDK's `abortSignal: req.signal` idiom. Two entry points, one
  implementation, identical semantics; the handle method is scoping sugar, never a
  second mechanism.

- **Keep D3 unchanged**: `halt` is the one signal bypassing the checkpoint, fired as
  an `AbortSignal` into `streamText`, with AI SDK's `onAbort({ steps })` as the
  persist-partial hook. This matches OpenAI Python's `"immediate"` and stays
  ecosystem-idiomatic (pattern 5).

- **Why not handle-only**: every surveyed handle-only design (Claude SDK, OpenAI
  SDKs, AI SDK) has an empty cross-request story, which is ari's defining
  constraint. **Why not agent-only**: costs nothing to delegate from the handle, and
  the disconnect-driven halt in the SSE route genuinely has the handle, not just the
  ID, in hand.

- **Future-proofing falls out free**: when the consuming HTTP service grows beyond one process, only
  the Inbox's implementation changes (in-memory → Redis-backed, per the existing
  store seam) — the agent-level `steer/halt(sessionId, ...)` signatures are already
  location-transparent, exactly the property that let LangGraph Platform and Agno
  offer cross-process control. A handle-primary design would have required a
  breaking re-plumb at that point (the no-waterfall test from the design doc).

One vocabulary check against the field: ari's *Steer* (absorb into the running turn at
the next Checkpoint, wasting nothing) is a semantic none of the surveyed frameworks
expose publicly — the closest, LangGraph's `interrupt` strategy, pays for it by
killing the run. That is a point in favor of the frozen D2/D4 design, not a reason to
revisit it.
