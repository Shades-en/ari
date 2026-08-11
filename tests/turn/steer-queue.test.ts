import { jsonSchema } from 'ai';
import { describe, expect, it } from 'vitest';

import {
  createAgent,
  defineTool,
  memorySessionStore,
  NoActiveTurnError,
  SessionNotFoundError,
  SessionStoreError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { AriEvent, SessionStore, UserMessage } from '../../src/index.js';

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

function pingTool(execute: () => unknown = () => ({ ok: true })) {
  return defineTool({
    description: 'Ping',
    input: emptyInput,
    effect: 'read',
    execute,
  });
}

describe('steer and queue — Inbox at checkpoints (D2/D4/D22)', () => {
  it('absorbs steered messages only between steps: after step-finished, in next model input + transcript', async () => {
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
      },
      { text: ['course corrected'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
    });
    const session = await agent.createSession();
    const handle = await session.run('start');

    // Submit during the step; absorption waits for the checkpoint (D2/D4).
    const steered = deferred<{ messageId: string }>();
    const eventsPromise = (async () => {
      const out: AriEvent[] = [];
      for await (const event of handle.events) {
        out.push(event);
        if (event.type === 'tool-result') {
          steered.resolve(await session.steer('actually do Y'));
        }
      }
      return out;
    })();

    const { messageId } = await steered.promise;
    const events = await eventsPromise;
    const result = await handle.result;

    expect(result.outcome).toBe('completed');
    expect(result.text).toBe('course corrected');

    const types = events.map((e) => e.type);
    const step0 = types.indexOf('step-finished');
    const steeredAt = types.indexOf('message-steered');
    expect(step0).toBeGreaterThanOrEqual(0);
    expect(steeredAt).toBeGreaterThan(step0);
    expect(events[steeredAt]).toMatchObject({
      type: 'message-steered',
      turnId: handle.turnId,
      messageId,
    });

    const step2Prompt = JSON.stringify(model.doStreamCalls[1]?.prompt);
    expect(step2Prompt).toContain('actually do Y');

    const transcript = await session.transcript();
    const steeredMsg = transcript.find(
      (r): r is UserMessage =>
        r.kind === 'message' &&
        r.role === 'user' &&
        r.parts[0]?.text === 'actually do Y',
    );
    expect(steeredMsg).toMatchObject({
      id: messageId,
      turnId: handle.turnId,
      parts: [{ type: 'text', text: 'actually do Y' }],
    });
  });

  it('converts a late steer (after the last checkpoint) into a queued turn', async () => {
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
      },
      {
        text: ['almost done'],
        initialDelayInMs: 40,
        chunkDelayInMs: 40,
      },
      { text: ['queued follow-up'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
    });
    const session = await agent.createSession();
    const handle = await session.run('start');

    const eventsPromise = (async () => {
      const out: AriEvent[] = [];
      for await (const event of handle.events) {
        out.push(event);
        if (event.type === 'text-delta' && event.delta === 'almost done') {
          // Final step has no further checkpoint — steer must not be lost (→ queue).
          await session.steer('late steer becomes queue');
        }
      }
      return out;
    })();

    const events = await eventsPromise;
    const result = await handle.result;

    expect(result.outcome).toBe('completed');
    expect(result.text).toBe('queued follow-up');

    const turnStarts = events.filter((e) => e.type === 'turn-started');
    expect(turnStarts).toHaveLength(2);
    expect(events.some((e) => e.type === 'message-steered')).toBe(false);

    const prompt = JSON.stringify(model.doStreamCalls[2]?.prompt);
    expect(prompt).toContain('late steer becomes queue');
  });

  it('queued message starts a new turn on the same handle; result resolves at Idle', async () => {
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
        initialDelayInMs: 20,
      },
      { text: ['first turn done'] },
      { text: ['second turn done'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
    });
    const session = await agent.createSession();
    const handle = await session.run('first');

    const queued = deferred<{ messageId: string }>();
    let resultSettledAtFirstFinish = true;
    const eventsPromise = (async () => {
      const out: AriEvent[] = [];
      for await (const event of handle.events) {
        out.push(event);
        if (event.type === 'tool-wave-started') {
          queued.resolve(await session.queue('do this next'));
        }
        if (event.type === 'turn-finished' && out.filter((e) => e.type === 'turn-finished').length === 1) {
          // result spans to Idle — must still be pending after the first turn ends.
          resultSettledAtFirstFinish = await Promise.race([
            handle.result.then(() => true),
            Promise.resolve(false),
          ]);
        }
      }
      return out;
    })();

    const { messageId } = await queued.promise;
    expect(messageId.length).toBeGreaterThan(0);

    const events = await eventsPromise;
    const result = await handle.result;
    expect(resultSettledAtFirstFinish).toBe(false);

    const turnStarts = events.filter((e) => e.type === 'turn-started');
    expect(turnStarts).toHaveLength(2);
    expect(turnStarts[0]).toMatchObject({
      sessionId: session.id,
      turnId: handle.turnId,
    });
    expect(turnStarts[1]?.turnId).not.toBe(handle.turnId);

    // Same stream: first turn finishes, then the queued turn starts (D22).
    const firstFinished = events.findIndex((e) => e.type === 'turn-finished');
    const secondStarted = events.findIndex(
      (e, i) => i > firstFinished && e.type === 'turn-started',
    );
    expect(firstFinished).toBeGreaterThanOrEqual(0);
    expect(secondStarted).toBeGreaterThan(firstFinished);

    expect(result.outcome).toBe('completed');
    expect(result.text).toBe('second turn done');
    expect(result.turnId).toBe(turnStarts[1]?.turnId);

    const transcript = await session.transcript();
    expect(
      transcript.some(
        (r) =>
          r.kind === 'message' &&
          r.role === 'user' &&
          r.parts[0]?.text === 'do this next',
      ),
    ).toBe(true);
  });

  it('halt discards pending inbox contents — stop means stop', async () => {
    const model = scriptedModel(
      {
        text: ['a', 'b', 'c', 'd'],
        initialDelayInMs: 10,
        chunkDelayInMs: 40,
      },
      { text: ['must not run'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('start');

    for await (const event of handle.events) {
      if (event.type === 'text-delta') {
        await session.queue('after halt this must die');
        await session.steer('also discarded');
        await session.halt();
        break;
      }
    }

    await expect(handle.result).resolves.toMatchObject({ outcome: 'halted' });
    // Discarded inbox never starts another turn / model call.
    expect(model.doStreamCalls.length).toBe(1);

    const transcript = await session.transcript();
    expect(
      transcript.some(
        (r) =>
          r.kind === 'message' &&
          r.role === 'user' &&
          (r.parts[0]?.text === 'after halt this must die' ||
            r.parts[0]?.text === 'also discarded'),
      ),
    ).toBe(false);
  });

  it('steer and queue on an idle session reject with NoActiveTurnError', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['hi'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();

    await expect(session.steer('x')).rejects.toBeInstanceOf(NoActiveTurnError);
    await expect(session.queue('y')).rejects.toBeInstanceOf(NoActiveTurnError);

    await session.complete('hi');
    await expect(session.steer('x')).rejects.toBeInstanceOf(NoActiveTurnError);
    await expect(session.queue('y')).rejects.toBeInstanceOf(NoActiveTurnError);
  });

  it('control is ID-addressed: steer/halt work from a sessionId-only bind (ADR-0005)', async () => {
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
      },
      { text: ['steered via id'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
    });
    const session = await agent.createSession();
    const handle = await session.run('start');

    // Separate bind — only the sessionId, as a non-SSE route would hold.
    const byId = agent.session(session.id);

    for await (const event of handle.events) {
      if (event.type === 'tool-result') {
        await byId.steer('from another bind');
      }
    }

    await expect(handle.result).resolves.toMatchObject({
      outcome: 'completed',
      text: 'steered via id',
    });
    expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain(
      'from another bind',
    );
  });

  it('rejects with SessionNotFoundError when meta vanishes before a queued turn', async () => {
    const inner = memorySessionStore();
    let dropMeta = false;
    const store: SessionStore = {
      createMeta: (meta) => inner.createMeta(meta),
      getMeta: async (id) => (dropMeta ? null : inner.getMeta(id)),
      patchMeta: (id, patch) => inner.patchMeta(id, patch),
      append: (id, records) => inner.append(id, records),
      read: (id) => inner.read(id),
      copyPrefix: (from, to, through) => inner.copyPrefix(from, to, through),
      touch: (id) => inner.touch(id),
    };

    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
        initialDelayInMs: 20,
      },
      { text: ['first turn done'] },
      { text: ['should not run'] },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store,
      tools: { ping: pingTool() },
    });
    const session = await agent.createSession();
    const handle = await session.run('first');

    const eventsPromise = (async () => {
      const out: AriEvent[] = [];
      for await (const event of handle.events) {
        out.push(event);
        if (event.type === 'tool-wave-started') {
          await session.queue('queued after expire');
          dropMeta = true;
        }
      }
      return out;
    })();

    await expect(handle.result).rejects.toBeInstanceOf(SessionNotFoundError);
    const events = await eventsPromise;
    expect(events.some((e) => e.type === 'turn-started')).toBe(true);
    expect(
      events.filter((e) => e.type === 'turn-started'),
    ).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      code: 'session-not-found',
    });
    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('rejects with SessionStoreError when getMeta throws during queue drain', async () => {
    const inner = memorySessionStore();
    let failGetMeta = false;
    const store: SessionStore = {
      createMeta: (meta) => inner.createMeta(meta),
      getMeta: async (id) => {
        if (failGetMeta) throw new Error('redis down');
        return inner.getMeta(id);
      },
      patchMeta: (id, patch) => inner.patchMeta(id, patch),
      append: (id, records) => inner.append(id, records),
      read: (id) => inner.read(id),
      copyPrefix: (from, to, through) => inner.copyPrefix(from, to, through),
      touch: (id) => inner.touch(id),
    };

    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
        initialDelayInMs: 20,
      },
      { text: ['first turn done'] },
      { text: ['should not run'] },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store,
      tools: { ping: pingTool() },
    });
    const session = await agent.createSession();
    const handle = await session.run('first');

    void (async () => {
      for await (const event of handle.events) {
        if (event.type === 'tool-wave-started') {
          await session.queue('queued');
          failGetMeta = true;
        }
      }
    })();

    await expect(handle.result).rejects.toBeInstanceOf(SessionStoreError);
    const err = await handle.result.catch((error: unknown) => error);
    expect(err).toMatchObject({ code: 'session-store' });
    expect((err as SessionStoreError).cause).toBeInstanceOf(Error);
  });
});
