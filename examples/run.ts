/**
 * Thin, non-interactive demo of the agent sugars (D25).
 *
 * 1. `agent.complete` — create a session and await the full result
 * 2. `agent.run` — resume that session and stream text-deltas
 *
 *   OPENAI_API_KEY=… pnpm example examples/run.ts
 */
import { createOpenAI } from '@ai-sdk/openai';

import { createAgent, memorySessionStore } from '../src/index.js';

const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini';
const openai = createOpenAI();

const agent = createAgent({
  models: { main: openai(modelId) },
  defaultModel: 'main',
  store: memorySessionStore(),
  instructions: 'You are a concise assistant. Reply in one short sentence.',
});

// --------------------------------------------------------------
// ------------------- complete: create + run + await result (no sessionId → mint a session). Non streaming example -------------------
// --------------------------------------------------------------
const { session, result } = await agent.complete(
  'Name one planet in the solar system.',
);
console.log(`session ${session.id}`);
console.log(`complete> ${result.text}\n`);

// --------------------------------------------------------------
// ------------------- run: resume + stream events (sessionId set → must exist). Streaming example -------------------
// --------------------------------------------------------------
const { handle } = await agent.run('Name a second, different planet.', {
  sessionId: session.id,
});
process.stdout.write('run> ');
for await (const event of handle.events) {
  if (event.type === 'text-delta') process.stdout.write(event.delta);
}
process.stdout.write('\n');


// transcript: the full append-only Transcript, every record in order.
const records = await session.transcript();
console.log(`done — transcript holds ${String(records.length)} records.`);
