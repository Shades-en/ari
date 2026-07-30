/**
 * STREAMING + TOOLS example — interactive, multi-turn REPL.
 *
 * Same event loop as chat-streaming, plus wave-aware tool execution (D9 / #14):
 * consecutive `read` tools run in parallel; `write` / `destructive` are barriers.
 * Watch `[wave …]` lines to see the grouping. Schemas use Zod (D29).
 *
 *   OPENAI_API_KEY=… pnpm example examples/chat-tools.ts
 *
 * Try: "Multiply 17*4 and 9*3, note the products under 'math', then clear notes."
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
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';

const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini';
const openai = createOpenAI();

/** In-memory scratchpad — mutated by write / destructive tools below. */
const notes = new Map<string, string>();

const agent = createAgent({
  models: { main: openai(modelId) },
  defaultModel: 'main',
  store: memorySessionStore(),
  instructions:
    'You are a concise assistant. Use tools when they help. When several ' +
    'read-only lookups are independent, request them together in the same ' +
    'step (multiple tool calls at once) instead of one-at-a-time. Mutating ' +
    'tools run alone — call them after the reads they depend on, still in ' +
    'as few steps as the dependencies allow.',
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
    listNotes: defineTool({
      description: 'List all notes currently stored in the scratchpad.',
      input: z.object({}),
      effect: 'read',
      execute: () => ({
        notes: Object.fromEntries(notes.entries()),
      }),
    }),
    setNote: defineTool({
      description: 'Write or overwrite a note in the scratchpad by key.',
      input: z.object({
        key: z.string().describe('Note key'),
        value: z.string().describe('Note value'),
      }),
      effect: 'write',
      execute: ({ key, value }) => {
        notes.set(key, value);
        return { key, value, stored: true };
      },
    }),
    clearNotes: defineTool({
      description: 'Irreversibly delete every note in the scratchpad.',
      input: z.object({}),
      effect: 'destructive',
      execute: () => {
        const cleared = notes.size;
        notes.clear();
        return { cleared };
      },
    }),
  },
});

const session = await agent.createSession();
console.log(
  `example: session ${session.id}, model ${modelId}\n` +
    `tools: multiply/utcNow/listNotes (read), setNote (write), clearNotes (destructive)\n`,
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
      case 'tool-wave-started': {
        if (needNewline) {
          process.stdout.write('\n');
          needNewline = false;
        }
        const members = event.calls
          .map((call) => `${call.toolName}:${call.effect}`)
          .join(', ');
        process.stdout.write(`${YELLOW}[wave ${members}]${RESET}\n`);
        break;
      }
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
