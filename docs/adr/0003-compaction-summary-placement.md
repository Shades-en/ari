# Compaction appends a marker; context is derived; the system prompt is never touched

Compaction never rewrites stored history. When the context passes the threshold (default
80%, using model-reported token usage), ari **appends a compaction marker** to the
transcript — an ordinary record carrying the summary, the message it covers through, and
token counts. The LLM **context is a derived projection, never stored**: `[system prompt
(byte-identical)] [latest marker's summary as a user message] [every message after the
marker's coverage point]`, with the coverage cut never splitting a tool-call/result pair.
Compaction runs at checkpoints or post-turn — never before a turn's first LLM call, except a
genuine overflow at turn start — bracketed by `compaction-started` / `compaction-finished`
events for live UI.

The append-only shape exists because the user-facing **transcript** and the LLM-facing
**context** are different projections of one session: rewriting the list to serve the
context would destroy the transcript (and the "conversation compacted" divider users see in
ChatGPT/Claude). The marker flows through per-step persistence like any message — Redis now,
Postgres later — so transcripts render compaction in position with no extra machinery, and
ADR-0004's append-only rule holds with no exceptions.

Placing the summary in a user message (as Claude Code does) keeps the instruction/content
boundary intact — the system prompt is *how to behave*, the summary is *what happened* —
preserves the provider's cached prefix across compactions (the system prompt stays
byte-stable), and uses the one message shape every provider accepts identically, which
matters because AI SDK makes providers swappable.

## Considered Options

- **Rewrite the stored message list on compaction** — the original form of this ADR;
  rejected when the transcript-visibility requirement landed: it destroys the user-facing
  history and would have forced a second storage structure for transcripts.
- **Summary in the system message** — rejected: invalidates the entire cached prefix on every
  compaction and blurs instructions with narrative history, which distorts model behavior.
- **Summarize everything (no verbatim tail)** — rejected: the model's next step needs the
  immediate exchange verbatim; summaries lose tool-result precision mid-turn.
