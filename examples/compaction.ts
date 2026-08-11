/**
 * Compaction — markers and derived context (D7/D8, ADR-0003).
 *
 * When model-reported input tokens cross `compaction.threshold`, ari summarizes
 * everything older than the verbatim tail on the (optional) cheap model and
 * appends a compaction marker. A later compact rolls the previous summary
 * together with newly covered messages (not the original pre-marker turns).
 * The transcript keeps every original message; the next model call sees
 * `[system][latest summary as user][post-coverage messages]`.
 *
 * Mid-turn: compaction runs at a Checkpoint (after tools). End of turn: after
 * `turn-finished`, so the final response is never delayed.
 *
 *   OPENAI_API_KEY=… pnpm example examples/compaction.ts
 *
 * Watch for `[compacting…]` / `[compacted …→…]` and a `⋯ compacted ⋯` divider
 * in `/transcript`. Needs OPENAI_API_KEY (e.g. via examples/.env).
 */
import { createInterface } from 'node:readline/promises';

import { createOpenAI } from '@ai-sdk/openai';

import { createAgent, memorySessionStore } from 'ari';

import type { AriEvent, TranscriptRecord } from 'ari';

const DIM = '\x1b[2m';
const CYAN = '\x1b[36m';
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';

const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini';
const cheapId = process.env['ARI_EXAMPLE_COMPACTION_MODEL'] ?? modelId;
const openai = createOpenAI();

/** Low threshold so a few long turns trigger compaction in the demo. */
const THRESHOLD = Number(process.env['ARI_EXAMPLE_COMPACTION_THRESHOLD'] ?? 2_000);

const agent = createAgent({
  models: {
    main: openai(modelId),
    cheap: openai(cheapId),
  },
  defaultModel: 'main',
  store: memorySessionStore(),
  instructions:
    'You are a concise assistant. Prefer short answers so the demo can ' +
    'accumulate many turns. When asked to ramble, write a few dense paragraphs.',
  compaction: {
    threshold: THRESHOLD,
    verbatimTail: 4,
    model: 'cheap',
  },
});

const session = await agent.createSession();

console.log(
  `example: session ${session.id}\n` +
    `${DIM}model ${modelId} · compaction ${cheapId} @ threshold ${String(THRESHOLD)} tokens${RESET}\n` +
    `${DIM}chat; long prompts grow context. /compact forces a marker; /transcript shows it.${RESET}\n`,
);

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: 'you> ',
});
rl.prompt();

for await (const line of rl) {
  const text = line.trim();
  if (text === '' || text === 'exit') {
    if (text === 'exit') break;
    rl.prompt();
    continue;
  }
  if (text === '/transcript') {
    printTranscript(await session.transcript());
    rl.prompt();
    continue;
  }
  if (text === '/compact') {
    process.stdout.write(`${YELLOW}[compacting…]${RESET}\n`);
    const result = await session.compact({ verbatimTail: 4 });
    if (result.compacted && result.marker !== undefined) {
      process.stdout.write(
        `${YELLOW}[compacted ${String(result.marker.tokensBefore)}→${String(result.marker.tokensAfter)}]${RESET}\n`,
      );
    } else {
      process.stdout.write(`${DIM}[nothing to compact]${RESET}\n`);
    }
    rl.prompt();
    continue;
  }

  const handle = await session.run(text);
  for await (const event of handle.events) {
    printEvent(event);
  }
  await handle.result;
  console.log();
  rl.prompt();
}

rl.close();
await agent.close();

function printEvent(event: AriEvent): void {
  switch (event.type) {
    case 'text-delta':
      process.stdout.write(event.delta);
      break;
    case 'compaction-started':
      process.stdout.write(
        `\n${YELLOW}[compacting… ${String(event.tokensBefore)} tokens]${RESET}\n`,
      );
      break;
    case 'compaction-finished':
      process.stdout.write(
        `${YELLOW}[compacted ${String(event.tokensBefore)}→${String(event.tokensAfter)}]${RESET}\n`,
      );
      break;
    case 'error':
      if (event.code === 'compaction-failure') {
        process.stdout.write(
          `\n${YELLOW}[compaction soft-fail: ${event.message}]${RESET}\n`,
        );
      }
      break;
    default:
      break;
  }
}

function printTranscript(records: TranscriptRecord[]): void {
  console.log(`${DIM}── transcript ──${RESET}`);
  for (const record of records) {
    if (record.kind === 'compaction') {
      console.log(
        `${CYAN}⋯ compacted (${String(record.tokensBefore)}→${String(record.tokensAfter)}) ⋯${RESET}`,
      );
      console.log(`${DIM}${record.summary}${RESET}`);
      continue;
    }
    const preview = JSON.stringify(record.parts).slice(0, 120);
    console.log(`${record.role}: ${preview}`);
  }
  console.log(`${DIM}────────────────${RESET}`);
}
