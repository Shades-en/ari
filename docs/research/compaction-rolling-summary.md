# Rolling vs delta-only compaction summaries

> Research note (2026-08-13). `docs/research/` is the convention for research
> notes. Claims below are sourced from ari's frozen design and from Anthropic
> official docs; reconstructed CLI source is labeled as unofficial.

**Question:** when compaction runs a second time, should the new marker summary
cover the whole past (rolling: previous summary + later messages), or only the
delta since the last marker? Do the frozen design docs specify this, and how
does Claude Code do it?

Vocabulary: *Transcript*, *Context*, *Compaction*, *Compaction marker*,
*Verbatim tail* — [CONTEXT.md](../../CONTEXT.md).

---

## Direct answer

| Layer | Frozen design | Claude Code (official) | Current ari code |
|---|---|---|---|
| **What the model sees after compact** | `[system][latest marker.summary as user][messages after coversThrough]` | History **replaced** with a summary (+ recent exchanges / files) | Matches design (`deriveModelMessages`) |
| **What the summarizer is sent on compact N≥2** | **Not specified** | The **current** conversation — which already contains the previous summary | **Delta only**: messages after the prior marker's `coversThrough`, **without** the previous summary (`sliceAfterPriorMarker`) |
| **Continuity of early history** | Implied: the latest summary *is* the coverage of everything older than the tail | Rolling: compact 2 re-summarizes previous summary + later turns | Broken: compact 2's latest summary does not contain compact 1's covered history |

The design never uses the words "rolling" or "delta." It **does** define
context as a single latest summary covering everything before the verbatim
tail. That only holds if each new summary is a roll-up of the previous
summary plus the newly covered messages.

---

## 1. What ari's design actually says

### Context projection (frozen)

[CONTEXT.md](../../CONTEXT.md) *Context*:

> What the LLM sees on a given call — derived from the transcript, never
> stored: the system prompt, the **latest compaction marker's summary** as a
> user message, and every message after that marker's coverage point.

[D8](../design/agent-loop.md) / [ADR-0003](../adr/0003-compaction-summary-placement.md)
repeat the same formula. Derivation reads **only the latest marker**. Older
markers stay in the transcript for UI dividers; they are not concatenated into
the next model call.

### What "covered by the marker's summary" means

[CONTEXT.md](../../CONTEXT.md) *Compaction*:

> messages older than the verbatim tail are **covered by the marker's
> summary**; the transcript is untouched and the system prompt never changes.

That is a claim about **continuity**, not storage. After compact 2, "older
than the verbatim tail" includes everything compact 1 already folded. If the
new summary is a delta of only the post-marker-1 slice, those earlier facts
are no longer in context.

### What the design explicitly rejected

D8 / ADR-0003 rejected:

- rewriting the stored list
- putting the summary in the system message
- **summarize-everything (no verbatim tail)** — the next step needs the
  immediate exchange verbatim

None of those is "don't feed the previous summary into the next summarizer."
"Summarize-everything" is about dropping the tail, not about summarizer input.

### What the design is silent on

No ADR, D7/D8, or CONTEXT.md entry specifies the **summarizer prompt
contents** on compact N≥2. `CompactionStrategy` is an internal seam
([class-diagram](../design/class-diagram.md) D21). `sliceAfterPriorMarker` is
an implementation choice, not a frozen decision.

---

## 2. How Claude Code does it (official)

Official docs describe **one** compact algorithm, reused for `/compact` and
auto-compact.

**Summarizer input** — the live conversation, plus a compact instruction:

> To produce the summary, Claude Code sends a separate request with the same
> system prompt, tools, and **history as your conversation**, plus a
> summarization instruction appended as a **final user message**.
>
> — [Prompt caching: Compacting the conversation](https://code.claude.com/docs/en/prompt-caching#compacting-the-conversation)

> Claude Code sends one summarization request over the **full history**, then
> replaces the history with the summary, your most recent exchanges, and up
> to five recently read files. Later requests carry the summary instead of
> the full history.
>
> — [Sessions: Resume from a summary](https://code.claude.com/docs/en/sessions#resume-from-a-summary)

**After compact, the live history *is* the summary.** Compact 2 therefore
summarizes that live history (previous summary + later turns), not the
original pre-compact-1 messages and not a delta that excludes the summary.

There is **no** official sentence of the form "the second compact summarizes
only messages since the last compact and drops the previous summary."

**Placement of the summary:** official docs say history is replaced with a
summary. They do not explicitly say "user message" vs "system message" for
the injected summary. ADR-0003's "as Claude Code does" (summary as user
message) is corroborated by reconstructed CLI source below, not by a
one-line official quote.

Other official pieces that match ari's D7/D8 shape:

- Clear older tool outputs first, then summarize if needed
  ([How Claude Code works](https://code.claude.com/docs/en/how-claude-code-works#when-context-fills-up)).
- Auto-compact is the same pass as `/compact`
  ([Context window](https://code.claude.com/docs/en/context-window#when-your-context-fills-up)).
- Compaction replaces older messages; early instructions may be lost
  ([Agent SDK: Automatic compaction](https://code.claude.com/docs/en/agent-sdk/agent-loop#automatic-compaction)).

Do not confuse this with the Messages API's server-side
`compact-2026-01-12` product — that is a different surface.

---

## 3. Reconstructed CLI (unofficial — corroboration only)

The public `anthropics/claude-code` repo is docs/issues, not the CLI. The
following is third-party reconstructed source, not an Anthropic release:

- `getMessagesAfterCompactBoundary`: slice **from the last compact boundary
  onward, including the boundary**. The boundary is a `system` /
  `compact_boundary` message and is filtered out of the API payload.
  ([reconstructed `messages.ts`](https://github.com/claude-code-best/claude-code/blob/632f3e19/src/utils/messages.ts))
- `/compact` runs that slice, then `compactConversation(messages)` with
  `messagesToSummarize = messages`.
  ([reconstructed `commands/compact/compact.ts`](https://github.com/claude-code-best/claude-code/blob/632f3e19/src/commands/compact/compact.ts))
- Full-compact prompt: *"Your task is to create a detailed summary of **the
  conversation so far**…"*
- After compact, a **user** message (`isCompactSummary: true`) is injected:
  *"This session is being continued from a previous conversation that ran
  out of context. The summary below covers the earlier portion…"*
  ([reconstructed `prompt.ts`](https://raw.githubusercontent.com/antonoly/claude-code-anymodel/main/services/compact/prompt.ts))

So compact 2's summarizer input starts at compact 1's boundary and **includes
the compact-1 summary user message plus later turns**. That is rolling
compression: `summary₂ = summarize(summary₁ + new messages)`. Original
pre-compact-1 tokens are **not** re-sent (they were already dropped from the
live API history).

**Partial compact** (`/rewind` summarize) is a different path. Direction
`from` uses a prompt that says summarize only the **recent** portion because
earlier messages are **kept intact** — that is not auto-compact.

---

## 4. Gap in current ari

`CompactionGovernor.runCompact` still sends the summarizer only the slice
after the prior marker:

```ts
const from = sliceAfterPriorMarker(covered, args.context);
const summary = await this.strategy.summarize(model, from, abortSignal);
```

`sliceAfterPriorMarker` drops everything through the previous
`coversThrough`, **including** the previous summary (the summary lives on the
marker, which is not a `TranscriptMessage`). Combined with
`deriveModelMessages` using only the latest marker, compact 2 erases compact
1's covered history from context.

That contradicts CONTEXT.md's "covered by the marker's summary" and Claude
Code's rolling live-history compact. It is **not** required by any frozen
"delta-only" decision — there isn't one.

### Shape that would match both D8 and Claude Code

Keep derivation unchanged (`latest marker` + tail). Change summarizer
**input** on compact N≥2 to:

```
[previous marker.summary] + [messages after previous coversThrough, up to new cut]
```

Do **not** re-send the raw pre-`coversThrough` messages — that would blow
the token budget Claude Code avoids by summarizing the already-compacted
live history.

No ADR amendment is required to land this: D8 already says the latest
summary is the continuity document. If we want the silence made explicit,
a short D8/ADR-0003 clarification ("summarizer input is rolling") would
record why, not change the projection formula.

---

## Sources

**ari (frozen)**

- [CONTEXT.md](../../CONTEXT.md) — Context, Compaction, Compaction marker
- [D7 / D8](../design/agent-loop.md)
- [ADR-0003](../adr/0003-compaction-summary-placement.md)

**Anthropic official**

- https://code.claude.com/docs/en/prompt-caching#compacting-the-conversation
- https://code.claude.com/docs/en/sessions#resume-from-a-summary
- https://code.claude.com/docs/en/how-claude-code-works#when-context-fills-up
- https://code.claude.com/docs/en/context-window
- https://code.claude.com/docs/en/agent-sdk/agent-loop#automatic-compaction
- https://code.claude.com/docs/en/commands (`/compact`)

**Unofficial reconstructed CLI (corroboration only)**

- https://github.com/claude-code-best/claude-code (not `anthropics/claude-code`)
- Compact prompts are not published in official docs
