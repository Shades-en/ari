import { describe, expect, it } from 'vitest';

import {
  createAgent,
  memorySessionStore,
  SessionNotFoundError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { AriEvent } from '../../src/index.js';

async function collect(events: AsyncIterable<AriEvent>): Promise<AriEvent[]> {
  const out: AriEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe('run: streaming a one-step turn', () => {
  it('resolves at turn-started with a handle whose first event matches', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['hi'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');

    expect(handle.turnId).toBeTruthy();
    const events = await collect(handle.events);
    expect(events[0]).toEqual({
      type: 'turn-started',
      sessionId: session.id,
      turnId: handle.turnId,
    });
  });

  it('rejects with SessionNotFoundError before any streaming', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['hi'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    await expect(agent.session('ghost').run('hello')).rejects.toBeInstanceOf(
      SessionNotFoundError,
    );
  });

  it('emits the frozen event order with reasoning and text deltas', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({
          reasoning: ['think1', 'think2'],
          text: ['Hello', ', world'],
          usage: { input: 7, output: 11 },
        }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('greet me');
    const events = await collect(handle.events);

    expect(events.map((event) => event.type)).toEqual([
      'turn-started',
      'reasoning-delta',
      'reasoning-delta',
      'text-delta',
      'text-delta',
      'step-finished',
      'turn-finished',
    ]);

    const reasoning = events.filter((event) => event.type === 'reasoning-delta');
    expect(reasoning.map((event) => event.delta)).toEqual(['think1', 'think2']);

    const text = events.filter((event) => event.type === 'text-delta');
    expect(text.map((event) => event.delta)).toEqual(['Hello', ', world']);

    const step = events.find((event) => event.type === 'step-finished');
    expect(step).toMatchObject({
      stepIndex: 0,
      usage: { inputTokens: 7, outputTokens: 11, totalTokens: 18 },
    });

    const finished = events.at(-1);
    expect(finished).toMatchObject({ type: 'turn-finished', outcome: 'completed' });
  });

  it('emits exactly one terminal event per turn', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['ok'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');
    const events = await collect(handle.events);

    const terminals = events.filter(
      (event) => event.type === 'turn-finished' || event.type === 'error',
    );
    expect(terminals).toHaveLength(1);
  });

  it('assembles result.text from the same deltas', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({
          text: ['one ', 'two ', 'three'],
          usage: { input: 2, output: 5 },
        }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('count');
    const result = await handle.result;

    expect(result).toEqual({
      sessionId: session.id,
      turnId: handle.turnId,
      outcome: 'completed',
      text: 'one two three',
      reasoning: '',
      usage: { inputTokens: 2, outputTokens: 5, totalTokens: 7 },
    });
  });

  it('assembles result.reasoning from reasoning deltas', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ reasoning: ['be', 'cause'], text: ['ok'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('why');
    const result = await handle.result;

    expect(result.reasoning).toBe('because');
    expect(result.text).toBe('ok');
  });
});
