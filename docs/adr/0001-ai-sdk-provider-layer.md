# AI SDK v7 as the provider layer

All model I/O goes through Vercel's AI SDK (`ai@7`) — `streamText`, provider packages,
usage reporting, built-in retry — and ari never calls a provider HTTP API directly. We chose
this so switching providers is configuration rather than rewriting wrappers, and because the
SDK's step/usage/reasoning abstractions match the loop's needs (notably: token usage comes
from the model's own reporting, so ari bundles no tokenizer).

## Considered Options

- **Hand-rolled per-provider wrappers** — rejected: a maintenance treadmill duplicating a
  well-maintained open-source layer, and every new provider becomes our work instead of an
  npm install.

## Consequences

- Ari's public surface must never leak AI SDK types raw where avoidable; the event stream is
  ari's own vocabulary (see D10 in `docs/design/agent-loop.md`), so an SDK major-version
  migration stays internal.
- The UI-protocol adapter (AI SDK UI message stream for `useChat`) lives in the consuming service, not
  ari — ari stays protocol-neutral.
