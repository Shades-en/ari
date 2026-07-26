/**
 * NON-STREAMING example — interactive, multi-turn REPL.
 *
 * Same interactive loop as the streaming example, but uses `session.complete`
 * (run + await result): after you send a message it pauses, then prints the
 * WHOLE answer at once — no live token stream. Same turn underneath (D10).
 * The session persists across turns.
 *
 *   OPENAI_API_KEY=… pnpm example examples/chat.ts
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
// setting) — ari stays provider-neutral. Non-streaming still captures it: it
// arrives on `result.reasoning` rather than as live events.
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
  instructions: 'You are a concise assistant.',
});

const session = await agent.createSession();
console.log(`example: session ${session.id}, model ${modelId} — "exit" to quit.\n`);

const readline = createInterface({ input: process.stdin, output: process.stdout });

for (;;) {
  const line = (await readline.question('you> ')).trim();
  if (line === '' || line === 'exit') break;

  // Non-streaming: complete() = run + result (D10 sugar).
  process.stdout.write('(thinking…)\n');
  const result = await session.complete(line);
  if (result.reasoning !== '') {
    process.stdout.write(`${DIM}${result.reasoning}${RESET}\n\n`);
  }
  process.stdout.write(`${result.text}\n\n`);
}

readline.close();
const records = await session.transcript();
console.log(`example: bye — transcript holds ${String(records.length)} records.`);
