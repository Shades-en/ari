import { jsonSchema } from 'ai';
import { describe, expect, it } from 'vitest';

import {
  AgentClosedError,
  createAgent,
  defineTool,
  memorySessionStore,
  SessionBusyError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { AriEvent, AssistantMessage } from '../../src/index.js';

async function collect(events: AsyncIterable<AriEvent>): Promise<AriEvent[]> {
  const out: AriEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const emptyInput = jsonSchema<Record<string, never>>({
  type: 'object',
  properties: {},
  additionalProperties: false,
});

describe('halt (D3) and the one-turn invariant', () => {
  it('halting an idle session resolves { halted: false } with no error', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['hi'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();

    await expect(session.halt()).resolves.toEqual({ halted: false });
  });

  it('run() on a session with a running turn rejects with SessionBusyError', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({
          text: ['slow'],
          initialDelayInMs: 5,
          chunkDelayInMs: 50,
        }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('first');

    // Let the slow stream start, then attempt a second turn.
    await new Promise((r) => setTimeout(r, 20));
    await expect(session.run('second')).rejects.toBeInstanceOf(SessionBusyError);

    await handle.halt();
    await handle.result;
  });

  it('halts mid-stream: partial text persisted interrupted, outcome halted', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({
          text: ['Hello', ' world', '!!!'],
          initialDelayInMs: 10,
          chunkDelayInMs: 40,
        }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('go');

    // Wait until at least one text-delta has been emitted.
    const firstDelta = deferred<string>();
    void (async () => {
      for await (const event of handle.events) {
        if (event.type === 'text-delta') {
          firstDelta.resolve(event.delta);
          break;
        }
      }
    })();
    await firstDelta.promise;

    await expect(session.halt()).resolves.toEqual({ halted: true });
    const result = await handle.result;
    expect(result.outcome).toBe('halted');
    expect(result.text.length).toBeGreaterThan(0);
    expect(result.text).not.toBe('Hello world!!!');

    const assistant = (await session.transcript()).find(
      (r): r is AssistantMessage =>
        r.kind === 'message' && r.role === 'assistant',
    );
    expect(assistant).toMatchObject({
      interrupted: true,
      parts: [{ type: 'text', text: result.text }],
    });
  });

  it('emits turn-halted as the terminal event', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({
          text: ['a', 'b', 'c', 'd'],
          initialDelayInMs: 10,
          chunkDelayInMs: 30,
        }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('go');

    const eventsPromise = collect(handle.events);
    await new Promise((r) => setTimeout(r, 50));
    await handle.halt();
    const events = await eventsPromise;

    expect(events.at(-1)).toMatchObject({
      type: 'turn-halted',
      turnId: handle.turnId,
    });
    expect(events.some((e) => e.type === 'turn-finished')).toBe(false);
    await expect(handle.result).resolves.toMatchObject({ outcome: 'halted' });
  });

  it('handle.halt() behaves identically to session.halt()', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({
          text: ['x', 'y', 'z'],
          initialDelayInMs: 10,
          chunkDelayInMs: 40,
        }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('go');
    await new Promise((r) => setTimeout(r, 40));

    await expect(handle.halt()).resolves.toEqual({ halted: true });
    await expect(handle.result).resolves.toMatchObject({ outcome: 'halted' });
    // Second halt after Idle is idempotent idle.
    await expect(session.halt()).resolves.toEqual({ halted: false });
  });

  it('halts during a tool wave: abortSignal reaches execute; turn ends halted', async () => {
    const toolStarted = deferred<AbortSignal>();
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'slow', input: {} }],
      },
      { text: ['resumed ok'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        slow: defineTool({
          description: 'Slow tool',
          input: emptyInput,
          effect: 'read',
          async execute(_input, ctx) {
            toolStarted.resolve(ctx.abortSignal);
            await new Promise<never>((_, reject) => {
              ctx.abortSignal.addEventListener('abort', () => {
                reject(new Error('aborted', { cause: ctx.abortSignal.reason }));
              });
            });
          },
        }),
      },
    });

    const session = await agent.createSession();
    const handle = await session.run('go');
    const eventsPromise = collect(handle.events);

    const signal = await toolStarted.promise;
    expect(signal.aborted).toBe(false);

    await expect(session.halt()).resolves.toEqual({ halted: true });
    expect(signal.aborted).toBe(true);

    const result = await handle.result;
    expect(result.outcome).toBe('halted');

    const events = await eventsPromise;
    expect(events.at(-1)?.type).toBe('turn-halted');
    expect(events.some((e) => e.type === 'tool-wave-started')).toBe(true);

    const assistant = (await session.transcript()).find(
      (r): r is AssistantMessage =>
        r.kind === 'message' && r.role === 'assistant',
    );
    expect(assistant?.interrupted).toBe(true);
    expect(assistant?.parts.some((p) => p.type === 'tool-call')).toBe(true);

    // Resume must not send dangling tool-calls without results to the provider.
    const next = await session.complete('continue');
    expect(next.outcome).toBe('completed');
    expect(next.text).toBe('resumed ok');

    const resumePrompt = JSON.stringify(model.doStreamCalls[1]?.prompt);
    expect(resumePrompt).not.toContain('c1');
    expect(resumePrompt).not.toContain('"type":"tool-call"');
  });

  it('halt between steps ends the turn halted with the user record persisted', async () => {
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
      },
      {
        text: ['second-step'],
        initialDelayInMs: 80,
        chunkDelayInMs: 40,
      },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        ping: defineTool({
          description: 'Ping',
          input: emptyInput,
          effect: 'read',
          execute: () => ({ ok: true }),
        }),
      },
    });
    const session = await agent.createSession();
    const handle = await session.run('go');

    for await (const event of handle.events) {
      if (event.type === 'step-finished') {
        await session.halt();
        break;
      }
    }

    await expect(handle.result).resolves.toMatchObject({ outcome: 'halted' });
    const first = (await session.transcript())[0];
    expect(first?.kind === 'message' ? first.role : first?.kind).toBe('user');
  });

  it('agent.close() rejects new turns and halts running ones', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({
          text: ['a', 'b', 'c', 'd', 'e'],
          initialDelayInMs: 10,
          chunkDelayInMs: 40,
        }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('go');
    await new Promise((r) => setTimeout(r, 40));

    await agent.close();

    await expect(handle.result).resolves.toMatchObject({ outcome: 'halted' });
    await expect(session.run('again')).rejects.toBeInstanceOf(AgentClosedError);
    await expect(agent.run('nope')).rejects.toBeInstanceOf(AgentClosedError);
  });
});
