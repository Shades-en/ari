# AGENTS.md — ari

Guidelines for agents working in this repository.

## File size

- Keep each file under **200 lines**. Split modules when a file grows past that.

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

## Agent skills

### Issue tracker

Issues and PRDs live as GitHub issues (`gh` CLI), inferred from the `origin` remote. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context — `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
