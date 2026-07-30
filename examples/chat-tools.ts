/**
 * STREAMING + TOOLS example — interactive, multi-turn REPL.
 *
 * Same event loop as chat-streaming, plus `tool-result` lines when the model
 * calls registered tools. Tools run sequentially inside the turn (issue #13).
 * Schemas use Zod (recommended consumer path, D29) — not a hard ari dependency.
 *
 *   OPENAI_API_KEY=… pnpm example examples/chat-tools.ts
 *
 * Try: "What's 17 * 4, and what time is it in UTC?"
 * `exit` or Ctrl+D quits. Needs OPENAI_API_KEY (e.g. via examples/.env).
 */
import { createInterface } from 'node:readline/promises';

import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';

import {
  createAgent,
  defineTool,
  memorySessionStore,
} from 'ari';

const DIM = '\x1b[2m';
const CYAN = '\x1b[36m';
const RESET = '\x1b[0m';

const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini';
const openai = createOpenAI();

const agent = createAgent({
  models: { main: openai(modelId) },
  defaultModel: 'main',
  store: memorySessionStore(),
  instructions:
    'You are a concise assistant. Use tools when they help answer accurately.',
  tools: {
    multiply: defineTool({
      description: 'Multiply two numbers.',
      input: z.object({
        a: z.number().describe('First factor'),
        b: z.number().describe('Second factor'),
      }),
      effect: 'read',
      execute: ({ a, b }) => ({ product: a * b }),
    }),
    utcNow: defineTool({
      description: 'Return the current UTC date-time as an ISO string.',
      input: z.object({}),
      effect: 'read',
      execute: () => ({ iso: new Date().toISOString() }),
    }),
  },
});

const session = await agent.createSession();
console.log(
  `example: session ${session.id}, model ${modelId} — tools: multiply, utcNow\n`,
);

const readline = createInterface({
  input: process.stdin,
  output: process.stdout,
});

for (;;) {
  const line = (await readline.question('you> ')).trim();
  if (line === '' || line === 'exit') break;

  const handle = await session.run(line);
  let needNewline = false;

  for await (const event of handle.events) {
    switch (event.type) {
      case 'reasoning-delta':
        process.stdout.write(`${DIM}${event.delta}${RESET}`);
        needNewline = true;
        break;
      case 'text-delta':
        if (needNewline) {
          process.stdout.write('\n');
          needNewline = false;
        }
        process.stdout.write(event.delta);
        break;
      case 'tool-result': {
        if (needNewline) {
          process.stdout.write('\n');
          needNewline = false;
        }
        const tag = event.isError ? 'tool-error' : 'tool';
        const payload = JSON.stringify(event.output);
        process.stdout.write(
          `${CYAN}[${tag} ${event.toolName}]${RESET} ${payload}\n`,
        );
        break;
      }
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
