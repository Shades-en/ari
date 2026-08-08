/**
 * Provider failure policy (D16.2) — what a consuming service does when the
 * model call dies after AI SDK retries.
 *
 * Mental model:
 * - UI "send again" → `session.run` on the *same* session (pre-failure steps
 *   are already in `transcript()`; session is idle).
 * - Map `ProviderError` → 502/503 + retryable; `SessionStoreError` → 500 fail-fast.
 * - Halt / max-steps are outcomes on `result`, not rejections.
 *
 *   OPENAI_API_KEY=… pnpm example examples/provider-errors.ts
 */
import { createOpenAI } from '@ai-sdk/openai';

import {
  createAgent,
  memorySessionStore,
  ProviderError,
  SessionStoreError,
} from 'ari';

const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini';
const openai = createOpenAI();

const agent = createAgent({
  models: { main: openai(modelId) },
  defaultModel: 'main',
  store: memorySessionStore(),
  // AI SDK default is 2; set explicitly when the consumer wants a different budget.
  maxRetries: 2,
  instructions: 'Reply in one short sentence.',
});

const session = await agent.createSession();

try {
  const handle = await session.run('Name one ocean.');
  for await (const event of handle.events) {
    if (event.type === 'text-delta') process.stdout.write(event.delta);
    if (event.type === 'error') {
      console.log(`\n[error event] code=${event.code}: ${event.message}`);
    }
  }
  const result = await handle.result;
  console.log(`\noutcome=${result.outcome}`);
} catch (error) {
  if (error instanceof ProviderError) {
    // Retries exhausted — transcript still has every completed step.
    const records = await session.transcript();
    console.error(`ProviderError: ${error.message}`);
    console.error(`cause: ${String(error.cause)}`);
    console.error(`persisted records: ${String(records.length)}`);
    // Same session, full context — the natural "retry the turn" path.
    const retry = await session.run('Try again: name one ocean.');
    for await (const event of retry.events) {
      if (event.type === 'text-delta') process.stdout.write(event.delta);
    }
    console.log(`\nretry outcome=${(await retry.result).outcome}`);
  } else if (error instanceof SessionStoreError) {
    // Fail fast — do not keep generating as if persistence succeeded.
    console.error(`SessionStoreError: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}

await agent.close();
