import { describe, expect, it } from 'vitest';

import { AriError, createAgent, memorySessionStore } from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { Agent, AriEvent } from '../../src/index.js';

function makeAgent(): Agent {
  return createAgent({
    models: { main: scriptedModel({ reasoning: ['hm'], text: ['done'] }) },
    defaultModel: 'main',
    store: memorySessionStore(),
  });
}

describe('turn handle: events and result independence', () => {
  it('result resolves without events ever being consumed', async () => {
    const session = await makeAgent().createSession();
    const handle = await session.run('go');
    const result = await handle.result;
    expect(result.text).toBe('done');
  });

  it('session.complete is sugar over run + result', async () => {
    const session = await makeAgent().createSession();
    const result = await session.complete('go');
    expect(result.text).toBe('done');
    expect(result.reasoning).toBe('hm');
    expect(result.outcome).toBe('completed');
  });

  it('a late iterator replays every event from the start', async () => {
    const session = await makeAgent().createSession();
    const handle = await session.run('go');
    await handle.result; // turn fully finished before anyone looks at events

    const replayed: AriEvent[] = [];
    for await (const event of handle.events) replayed.push(event);

    expect(replayed.map((event) => event.type)).toEqual([
      'turn-started',
      'reasoning-delta',
      'text-delta',
      'step-finished',
      'turn-finished',
    ]);
  });

  it('a second iteration attempt throws', async () => {
    const session = await makeAgent().createSession();
    const handle = await session.run('go');
    for await (const event of handle.events) void event;

    expect(() => handle.events[Symbol.asyncIterator]()).toThrow(
      expect.objectContaining({ code: 'events-already-consumed' }) as Error,
    );
  });

  it('an ignored rejecting result never becomes an unhandled rejection', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);

    try {
      const agent = createAgent({
        models: { main: scriptedModel({ text: ['partial'], error: 'boom' }) },
        defaultModel: 'main',
        store: memorySessionStore(),
      });
      const session = await agent.createSession();
      const handle = await session.run('go');

      // Consume events only; deliberately never touch handle.result.
      for await (const event of handle.events) void event;

      await new Promise((resolve) => setImmediate(resolve));
      expect(rejections).toEqual([]);
      expect(handle.result).toBeInstanceOf(Promise);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('the second-iteration error is a typed AriError', async () => {
    const session = await makeAgent().createSession();
    const handle = await session.run('go');
    for await (const event of handle.events) void event;

    try {
      handle.events[Symbol.asyncIterator]();
      expect.unreachable('second iteration must throw');
    } catch (error) {
      expect(error).toBeInstanceOf(AriError);
    }
  });
});
