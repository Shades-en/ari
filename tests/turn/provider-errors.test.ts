import { describe, expect, it } from 'vitest';

import { AriError, createAgent, memorySessionStore } from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

describe('provider failure surfaces as a typed error', () => {
  it('rejects result with AriError(provider-failure) and emits a terminal error event', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['half'], error: 'model exploded' }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');

    const events = [];
    for await (const event of handle.events) events.push(event);

    const last = events.at(-1);
    expect(last).toMatchObject({ type: 'error', code: 'provider-failure' });
    expect(
      events.filter((e) => e.type === 'turn-finished' || e.type === 'error'),
    ).toHaveLength(1);

    await expect(handle.result).rejects.toBeInstanceOf(AriError);
    await expect(handle.result).rejects.toMatchObject({
      code: 'provider-failure',
    });
  });

  it('keeps the user record persisted; no assistant record for the failed step', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['half'], error: 'boom' }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');
    await handle.result.catch(() => undefined);

    const records = await session.transcript();
    expect(records.map((record) => record.role)).toEqual(['user']);
  });
});
