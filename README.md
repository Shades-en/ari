# Ari

**Agent Runtime Interface** is a TypeScript library for running stateful agents. It manages model calls, tool execution, streaming, and context across turns. You provide models through the Vercel AI SDK and register the tools your agent can call. The consuming service owns transport, authentication, and business logic.

## Quick start

The examples run from a checkout with Node.js 24+ and pnpm 10.33.3. Run these commands from the repository root:

```sh
pnpm install
cp -n examples/.env.example examples/.env
```

Set `OPENAI_API_KEY` in `examples/.env`, then run:

```sh
pnpm example examples/run.ts
```

This example creates a session, waits for the first response, and streams the next response on the same session. The example runner builds Ari before running the script. The library receives its model through configuration and reads no environment variables itself.

Inside this checkout, a minimal streaming example looks like this:

```ts
import { createOpenAI } from '@ai-sdk/openai';
import { createAgent, memorySessionStore } from 'ari';

const openai = createOpenAI();
const agent = createAgent({
  models: { main: openai(process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini') },
  defaultModel: 'main',
  store: memorySessionStore(),
  instructions: 'Answer in one short sentence.',
});

try {
  const session = await agent.createSession();
  const handle = await session.run('Name one planet in the solar system.');

  for await (const event of handle.events) {
    if (event.type === 'text-delta') process.stdout.write(event.delta);
  }
  await handle.result;
  process.stdout.write('\n');
} finally {
  await agent.close();
}
```

Use `session.complete(message)` when you only need the final text, outcome, and token usage. Keep the session ID to resume it later with `agent.session(id)`. The default in-memory store lasts for the lifetime of the process. Implement `SessionStore` to retain sessions across restarts.

## Runtime behavior

- **Turn control.** `session.steer(message)` delivers a message to the running turn at the next checkpoint. `session.queue(message)` starts a follow-up turn after the current one finishes. `session.halt()` aborts the active turn and preserves its partial output.
- **Tool scheduling.** Register schema-backed tools with `defineTool`. Consecutive `read` calls in a step can run in parallel. `write` and `destructive` calls execute individually in model-requested order. Tools default to `write` when no effect is declared.
- **Transcript and context.** Ari keeps an append-only transcript and derives model context from it. Compaction appends a summary marker, keeps recent messages verbatim, and preserves tool-call/result pairs. Use `session.compact()` on demand or configure automatic compaction.
- **Session forks.** `session.fork()` copies the full transcript into a new session. Pass `atMessageId` to copy only through a specific message. Each fork has its own session ID.

## Examples

Run any example with `pnpm example <path>`.

| Example | What it demonstrates |
| --- | --- |
| [`examples/run.ts`](examples/run.ts) | Wait for a result, then resume the same session and stream a turn |
| [`examples/chat-tools.ts`](examples/chat-tools.ts) | Register tools and see how their effects determine execution order |
| [`examples/steer-queue.ts`](examples/steer-queue.ts) | Steer, queue, and halt while a turn is streaming |
| [`examples/compaction.ts`](examples/compaction.ts) | Compact context while keeping the full transcript |
| [`examples/fork-edit.ts`](examples/fork-edit.ts) | Fork a session to try a different follow-up |
| [`examples/session-override.ts`](examples/session-override.ts) | Override model settings and instructions for a session |

## Development

| Command | Purpose |
| --- | --- |
| `pnpm build` | Compile TypeScript and emit declarations to `dist/` |
| `pnpm typecheck` | Check TypeScript types |
| `pnpm lint` | Run ESLint |
| `pnpm test` | Run the Vitest suite |

See the [agent loop](docs/design/agent-loop.md), [public API and class design](docs/design/class-diagram.md), and [architecture decisions](docs/adr/) for design details.
