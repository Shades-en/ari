/**
 * HALT example — scripted demo of issue #15 (D3 / ADR-0002).
 *
 * 1. Mid-stream halt — partial text persisted as interrupted, outcome `halted`
 * 2. SessionBusyError — second `run` while a turn is active
 * 3. Tool abort — long-running tool sees `ctx.abortSignal`
 * 4. agent.close() — rejects new turns after shutdown
 *
 *   OPENAI_API_KEY=… pnpm example examples/halt.ts
 *
 * Needs OPENAI_API_KEY (e.g. via examples/.env).
 */
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';

import {
  AgentClosedError,
  createAgent,
  defineTool,
  memorySessionStore,
  SessionBusyError,
} from 'ari';

import type { AssistantMessage } from 'ari';

const DIM = '\x1b[2m';
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';

const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini';
const openai = createOpenAI();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const agent = createAgent({
  models: { main: openai(modelId) },
  defaultModel: 'main',
  store: memorySessionStore(),
  instructions: 'You are a concise assistant.',
  tools: {
    // Cooperative cancel: halt aborts this sleep via abortSignal.
    wait: defineTool({
      description: 'Sleep for the given milliseconds (demo tool for halt).',
      input: z.object({
        ms: z.number().describe('How long to sleep'),
      }),
      effect: 'read',
      async execute({ ms }, { abortSignal }) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, ms);
          abortSignal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new Error('halted'));
            },
            { once: true },
          );
        });
        return { sleptMs: ms };
      },
    }),
  },
});

// ---------------------------------------------------------------------------
// 1. Mid-stream halt — stop button while tokens are flowing
// ---------------------------------------------------------------------------
console.log(`${YELLOW}1. Mid-stream halt${RESET}`);
{
  const session = await agent.createSession();
  const handle = await session.run(
    'Write a long travel essay about Kyoto, at least 400 words.',
  );

  process.stdout.write('stream> ');
  const firstText = deferred();
  const events = (async () => {
    for await (const event of handle.events) {
      if (event.type === 'text-delta') {
        process.stdout.write(event.delta);
        firstText.resolve();
      } else if (event.type === 'turn-halted') {
        process.stdout.write(`\n${DIM}[turn-halted]${RESET}\n`);
      }
    }
  })();

  // Let some tokens land, then press stop.
  await firstText.promise;
  await sleep(400);
  const { halted } = await handle.halt();
  console.log(`${DIM}halt() → { halted: ${String(halted)} }${RESET}`);

  const result = await handle.result;
  await events;
  console.log(
    `${DIM}result.outcome=${result.outcome} textChars=${String(result.text.length)}${RESET}`,
  );

  const assistant = (await session.transcript()).find(
    (r): r is AssistantMessage =>
      r.kind === 'message' && r.role === 'assistant',
  );
  console.log(
    `${DIM}transcript assistant interrupted=${String(assistant?.interrupted === true)}${RESET}\n`,
  );
}

// ---------------------------------------------------------------------------
// 2. One-turn invariant — second run while busy → SessionBusyError
// ---------------------------------------------------------------------------
console.log(`${YELLOW}2. SessionBusyError (two tabs, same session)${RESET}`);
{
  const session = await agent.createSession();
  const handle = await session.run(
    'Write another long essay about Tokyo, at least 400 words.',
  );

  await sleep(200);
  try {
    await session.run('And also write about Osaka.');
    console.log('unexpected: second run succeeded');
  } catch (error) {
    if (error instanceof SessionBusyError) {
      console.log(
        `${DIM}second run rejected: ${error.name} (${error.code})${RESET}`,
      );
    } else {
      throw error;
    }
  }

  await handle.halt();
  await handle.result;
  console.log(`${DIM}first turn halted; session idle again${RESET}\n`);
}

// ---------------------------------------------------------------------------
// 3. Halt during a tool wave — abortSignal reaches execute
// ---------------------------------------------------------------------------
console.log(`${YELLOW}3. Halt during tool execute${RESET}`);
{
  const session = await agent.createSession();
  const handle = await session.run(
    'Call the wait tool with ms=60000, then say done.',
  );

  // Wait until the tool wave has started, then halt.
  for await (const event of handle.events) {
    if (event.type === 'tool-wave-started') {
      console.log(
        `${DIM}tool-wave-started → halt()${RESET}`,
      );
      await session.halt();
      break;
    }
  }

  const result = await handle.result;
  console.log(
    `${DIM}result.outcome=${result.outcome}${RESET}\n`,
  );
}

// ---------------------------------------------------------------------------
// 4. agent.close() — no new turns after shutdown
// ---------------------------------------------------------------------------
console.log(`${YELLOW}4. agent.close()${RESET}`);
{
  await agent.close();
  try {
    await agent.run('Should not start.');
    console.log('unexpected: run after close succeeded');
  } catch (error) {
    if (error instanceof AgentClosedError) {
      console.log(
        `${DIM}run after close rejected: ${error.name} (${error.code})${RESET}`,
      );
    } else {
      throw error;
    }
  }
}

console.log('\nexample: done.');
