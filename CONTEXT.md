# Ari

An agentic runtime orchestrator, consumed as a TypeScript library. Ari runs the agent loop — model calls, tool execution, context management — behind a small interface; transport (HTTP), auth, and business logic live in the consuming services.

## Language

### Units of work

**Session**:
The durable conversation: full message history plus configuration. Survives across turns.
_Avoid_: conversation, chat, thread

**Turn**:
One user message through to the final assistant response for it. A session is a sequence of turns. A turn may absorb additional steered messages before it completes. Started by the `run` verb — "run" is never a noun.
_Avoid_: exchange, round, request, run (as a noun)

**Steer**:
Delivering a mid-turn user message into the running turn — the next step's LLM call sees it. The default delivery mode.
_Avoid_: interrupt, inject

**Queue**:
Holding a mid-turn user message until the running turn completes, then starting a new turn with it.
_Avoid_: defer, buffer

**Halt**:
Immediately aborting a running turn mid-stream. Already-streamed partial output is persisted as an interrupted assistant message; the turn ends.
_Avoid_: stop, cancel, kill

**Checkpoint**:
The point between steps (tool results in, next LLM call not yet started) where the loop reads its inbox — the only place steered messages and config take effect.
_Avoid_: yield point, interrupt point

**Inbox**:
The per-session queue of external commands (steered messages, queued messages, halt) addressed to a running turn. Written by callers at any time; read by the loop only at checkpoints (halt excepted).
_Avoid_: mailbox, command queue

### Sessions

**Fork**:
Creating a new session whose history is a copy of another session's (optionally up to a given message). The original is untouched; the fork gets its own ID. Ari stamps `forkedFrom` (immediate predecessor) and `forkRoot` (tree root) on the new session's meta. Conversation id and which branch is active are the consumer's concern.
_Avoid_: branch (that's the product-level concept built on forks), clone

**User**:
An opaque identity (`userId`) stamped on a session. Ari stores and indexes it — for future per-user long-term memory — but never interprets it; authentication and ownership live in the consuming service. When the caller omits `userId` at create, ari sets it to the session id (guest convention: `userId === sessionId` means anonymous).
_Avoid_: account, principal

**Runtime**:
The agent-scoped loop engine wired by `createAgent`: defaults, provider gateway, and later tools/hooks. One Runtime per Agent; many Sessions share it and differ only by session id + store meta/transcript. Effective turn config = session selections over agent defaults. Detail: class-diagram D28.
_Avoid_: TurnRunner (folded into Runtime), engine (say Runtime)

### Tools

**Effect**:
A tool's declared side-effect class: `read` (none — parallelizable), `write` (mutates state — runs alone, in order), or `destructive` (irreversible — as `write`, plus a hook point for future guardrails). Undeclared tools default to `write`.
_Avoid_: readonly flag, safety level

**Wave**:
A batch of consecutive `read` tool calls within a step, executed in parallel. Any `write`/`destructive` call is a barrier between waves, preserving the model's requested order.
_Avoid_: batch, group

### Context management

**Transcript**:
The full, append-only record of a session as the user sees it: every message ever, plus compaction markers in position. Never rewritten.
_Avoid_: history (ambiguous — say transcript or context), log

**Context**:
What the LLM sees on a given call — derived from the transcript, never stored: the system prompt, the latest compaction marker's summary as a user message, and every message after that marker's coverage point.
_Avoid_: window, prompt (that's the input concept, not the projection)

**Compaction**:
Appending a compaction marker when the context passes the threshold (default 80%): messages older than the verbatim tail are covered by the marker's summary; a later compact rolls that summary together with newly covered messages. The transcript is untouched and the system prompt never changes. Runs at checkpoints or post-turn, never before a turn's first LLM call (except overflow emergencies).
_Avoid_: summarization (that's the LLM sub-task compaction uses), truncation

**Compaction marker**:
An ordinary transcript record written by compaction: the summary, the message it covers through, and token counts. The frontend renders it as a "conversation compacted" divider; context derivation reads the latest one.
_Avoid_: summary message (the summary is inside the marker; the marker is the record)

**Verbatim tail**:
The last N messages that survive compaction untouched. The cut never splits a tool-call/result pair.
_Avoid_: retention window

**Step**:
One LLM call plus its resulting tool executions, inside a turn. A turn is a loop of steps, ending with a step that requests no tools. Matches AI SDK's "step".
_Avoid_: iteration, loop cycle, tick

**Max steps**:
The per-turn cap on steps — the runaway-loop guard. Not a cap on turns per session.
_Avoid_: max turns, max iterations
