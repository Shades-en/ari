/**
 * STREAMING example — interactive, multi-turn REPL.
 *
 * Consumes `handle.events`: renders reasoning (dim) and text live as they
 * stream. The session transcript survives across turns.
 *
 *   OPENAI_API_KEY=… pnpm example examples/chat-streaming.ts
 *
 * `exit` or Ctrl+D quits. Needs OPENAI_API_KEY (e.g. via examples/.env).
 */
import { createInterface } from 'node:readline/promises';

import { createOpenAI } from '@ai-sdk/openai';
import { wrapLanguageModel } from 'ai';

import { createAgent, memorySessionStore } from '../src/index.js';

const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini';
const openai = createOpenAI();

// Reasoning summaries baked into the injected model (a provider-specific
// setting) — ari stays provider-neutral; the demo hands it a model already
// configured to emit reasoning.
const model = wrapLanguageModel({
  model: openai(modelId),
  middleware: {
    transformParams: ({ params }) =>
      Promise.resolve({
        ...params,
        providerOptions: {
          ...params.providerOptions,
          openai: {
            ...params.providerOptions?.['openai'],
            reasoningSummary: 'detailed',
            reasoningEffort: 'high',
          },
        },
      }),
  },
});

const agent = createAgent({
  models: { main: model },
  defaultModel: 'main',
  store: memorySessionStore(),
  instructions: 'You are a helpful, concise assistant.',
});

const session = await agent.createSession();
console.log(`example: session ${session.id}, model ${modelId} — "exit" to quit.\n`);

const readline = createInterface({ input: process.stdin, output: process.stdout });

for (;;) {
  const line = (await readline.question('you> ')).trim();
  if (line === '' || line === 'exit') break;

  const handle = await session.run(line);
  let reasoningStarted = false;

  for await (const event of handle.events) {
    switch (event.type) {
      case 'reasoning-delta':
        // Reasoning is dimmed so it reads distinct from the answer.
        reasoningStarted = true;
        process.stdout.write(`${DIM}${event.delta}${RESET}`);
        break;
      case 'text-delta':
        if (reasoningStarted) {
          process.stdout.write(`${RESET}\n\n`);
          reasoningStarted = false;
        }
        process.stdout.write(event.delta);
        break;
      case 'turn-finished':
        process.stdout.write('\n\n');
        break;
      case 'error':
        process.stdout.write(`\n[error ${event.code}] ${event.message}\n\n`);
        break;
      default:
        break;
    }
  }
}

readline.close();
const records = await session.transcript();
console.log(`example: bye — transcript holds ${String(records.length)} records.`);
