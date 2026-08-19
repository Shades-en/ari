# AGENTS.md — ari

Guidelines for agents working in this repository.

## What ari is

ari is a standalone **agentic runtime orchestrator**, consumed as a TypeScript library. It runs the agent loop — model calls, tool execution, context management, streaming — behind a small interface. Transport (HTTP), auth, and business logic live in the consuming services, never here. It is hand-designed: favor deliberate architectural reasoning over generating large amounts of code unprompted.

## Product neutrality

ari is **product-agnostic** and must read as an independent framework. Never reference any specific consuming product, company, or business domain (e.g. a particular app, or a vertical like finance/investing) anywhere in this repo — code, docs, comments, examples, tests, commit messages, or issues. Refer to consumers generically ("the consuming service", "the consuming backend", "a chat UI") and use neutral example names ("data lookups", "record mutations").

## Design canon

The design is frozen and documented; treat these as the source of truth and conform to them exactly when implementing. Read the relevant ones before designing or coding:

- `CONTEXT.md` — canonical vocabulary. Use these terms in code and tests; don't drift to synonyms.
- `docs/design/agent-loop.md` — the end-to-end state flow and decision log (D1–D18).
- `docs/design/class-diagram.md` — the public surface and internal class structure (D19–D28).
- `docs/adr/` — binding architectural decisions.

Record **why** alongside **what**: a change that deviates from a frozen decision is itself a decision-log entry or ADR amendment, never a silent drift.

## File size

- Keep each **`src/`** file under **200 lines**. Split modules when a file grows past that.
- **`examples/`** may exceed 200 lines when the teaching UX needs it (interactive REPLs, live streaming) — length for a reason, not padding. Do not add filler to "match" a long example.

## Validation after changes

After any code changes, run both:

```bash
pnpm lint
pnpm build
```

Fix failures before considering the work done. Prefer `pnpm test` as well when behavior changed.

## Test-driven development

- Write or update failing tests first, then implement until they pass.
- Prefer focused tests under `tests/`.
- Do not ship behavior changes without covering tests.

## Examples for consuming developers

When a public feature lands (new verb, event, or consumer-facing error), ship an
`examples/` file that teaches **consuming-service developers** how to use it — not
optional polish. Lead with call-site mental model and when to use the API (UI → verb
mapping, SSE vs `sessionId`-only routes); skip issue/ADR/acceptance-criteria framing.
Stay product-neutral; match existing example style. Prefer concise demos; go longer
only when interactivity or streaming UX earns the lines (see File size).
For a new session verb a chat UI would drive live, ship an interactive REPL
(see `examples/compaction.ts`, `examples/steer-queue.ts`). Keep a short
scripted demo only when the call site is the whole lesson (`examples/run.ts`).
Run with `OPENAI_API_KEY=… pnpm example examples/<name>.ts`.

## Branches and PRs

- Work each issue on its own branch named `<issue-number>-<slug>` (e.g. `12-walking-skeleton`) — the format GitHub's "Create a branch" button generates from an issue. Never commit on `main`; branch first.
- Open a PR into `main`. Reference the issue with a plain `Issue: #<n>` so the PR links to it (and back-references it) **without** auto-closing — the issue is closed manually after merge.
- CI (lint, typecheck, build, test) must be green before merge.

## Closing issues

Do **not** close a GitHub issue until **both** are true:

1. The code implementing it is **committed**, and
2. A **human has explicitly given the go-ahead**.

Passing tests, a green build, or "the work looks done" is not sufficient — surface the finished work, show the diff, and wait for human approval before closing. Never close an issue autonomously.

## Agent skills

### Issue tracker

Issues and PRDs live as GitHub issues (`gh` CLI), inferred from the `origin` remote. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context — `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
