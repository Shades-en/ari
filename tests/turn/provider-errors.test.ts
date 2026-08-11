import { jsonSchema } from 'ai';
import { describe, expect, it, vi } from 'vitest';

import {
  createAgent,
  defineTool,
  memorySessionStore,
  ProviderError,
  SessionBusyError,
  SessionStoreError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { AriEvent, SessionStore } from '../../src/index.js';

async function collect(events: AsyncIterable<AriEvent>): Promise<AriEvent[]> {
  const out: AriEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

const pingInput = jsonSchema<{ n: number }>({
  type: 'object',
  properties: { n: { type: 'number' } },
  required: ['n'],
  additionalProperties: false,
});

describe('provider failure policy (D16.2)', () => {
  it('retries a transient failure then completes (retry count honored)', async () => {
    const model = scriptedModel(
      { reject: { message: 'transient-503', isRetryable: true } },
      { text: ['recovered'] },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      maxRetries: 1,
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');

    await expect(handle.result).resolves.toMatchObject({
      outcome: 'completed',
      text: 'recovered',
    });
    // 1 failure + 1 success = maxRetries(1) + 1 attempt
    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('rejects with ProviderError (cause chained) and emits terminal error', async () => {
    const model = scriptedModel({
      reject: { message: 'still-down', isRetryable: true },
    });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      maxRetries: 1,
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');

    const events = await collect(handle.events);
    const last = events.at(-1);
    expect(last).toMatchObject({ type: 'error', code: 'provider-failure' });
    expect(
      events.filter((e) => e.type === 'turn-finished' || e.type === 'error'),
    ).toHaveLength(1);

    await expect(handle.result).rejects.toBeInstanceOf(ProviderError);
    const err = await handle.result.catch((error: unknown) => error);
    expect(err).toMatchObject({ code: 'provider-failure' });
    expect(err).toBeInstanceOf(Error);
    expect((err as ProviderError).cause).toBeInstanceOf(Error);
    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('keeps prior steps in transcript; session idle; follow-up run resumes', async () => {
    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'c1', toolName: 'ping', input: { n: 1 } },
        ],
      },
      { reject: { message: 'step-2-down', isRetryable: true } },
      { text: ['all good with context'] },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      maxRetries: 0,
      tools: {
        ping: defineTool({
          description: 'ping',
          input: pingInput,
          execute: ({ n }) => ({ n }),
        }),
      },
    });
    const session = await agent.createSession();
    const failed = await session.run('first');
    await expect(failed.result).rejects.toBeInstanceOf(ProviderError);

    const afterFail = await session.transcript();
    expect(
      afterFail.map((r) => (r.kind === 'message' ? r.role : r.kind)),
    ).toEqual(['user', 'assistant', 'tool']);

    // Idle: a second run must not throw SessionBusyError.
    const followUp = await session.run('retry please');
    await expect(followUp.result).resolves.toMatchObject({
      outcome: 'completed',
      text: 'all good with context',
    });

    const prompt = JSON.stringify(model.doStreamCalls.at(-1)?.prompt);
    expect(prompt).toContain('first');
    expect(prompt).toContain('retry please');
  });

  it('keeps the user record when the first step fails; no assistant for it', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['half'], error: 'boom' }) },
      defaultModel: 'main',
      store: memorySessionStore(),
      maxRetries: 0,
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');
    await handle.result.catch(() => undefined);

    const records = await session.transcript();
    expect(
      records.map((record) => (record.kind === 'message' ? record.role : record.kind)),
    ).toEqual(['user']);
  });
});

describe('store write failure (D16.3)', () => {
  it('fails fast with SessionStoreError — turn does not continue from memory', async () => {
    const inner = memorySessionStore();
    let appends = 0;
    const store: SessionStore = {
      createMeta: (meta) => inner.createMeta(meta),
      getMeta: (id) => inner.getMeta(id),
      patchMeta: (id, patch) => inner.patchMeta(id, patch),
      read: (id) => inner.read(id),
      copyPrefix: (from, to, through) => inner.copyPrefix(from, to, through),
      touch: (id) => inner.touch(id),
      async append(id, records) {
        appends += 1;
        // First append is the user record (concurrent); fail the step persist.
        if (appends >= 2) {
          throw new Error('disk full');
        }
        await inner.append(id, records);
      },
    };

    const agent = createAgent({
      models: { main: scriptedModel({ text: ['should not stick'] }) },
      defaultModel: 'main',
      store,
      maxRetries: 0,
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');

    await expect(handle.result).rejects.toBeInstanceOf(SessionStoreError);
    const err = await handle.result.catch((error: unknown) => error);
    expect(err).toMatchObject({ code: 'session-store' });
    expect((err as SessionStoreError).cause).toBeInstanceOf(Error);

    const records = await session.transcript();
    expect(
      records.map((r) => (r.kind === 'message' ? r.role : r.kind)),
    ).toEqual(['user']);
  });

  it('prefers SessionStoreError when user persist and provider both fail', async () => {
    const inner = memorySessionStore();
    const store: SessionStore = {
      createMeta: (meta) => inner.createMeta(meta),
      getMeta: (id) => inner.getMeta(id),
      patchMeta: (id, patch) => inner.patchMeta(id, patch),
      read: (id) => inner.read(id),
      copyPrefix: (from, to, through) => inner.copyPrefix(from, to, through),
      touch: (id) => inner.touch(id),
      append: () => Promise.reject(new Error('disk full')),
    };

    const agent = createAgent({
      models: {
        main: scriptedModel({
          reject: { message: 'also-down', isRetryable: true },
        }),
      },
      defaultModel: 'main',
      store,
      maxRetries: 0,
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');

    await expect(handle.result).rejects.toBeInstanceOf(SessionStoreError);
    await expect(handle.result).rejects.not.toBeInstanceOf(ProviderError);
    const events = await collect(handle.events);
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      code: 'session-store',
    });
  });
});

describe('non-errors remain outcomes (D16.5 regression)', () => {
  it('halt resolves halted; max-steps completes with stopReason', async () => {
    const haltModel = scriptedModel({
      text: ['aaa', 'bbb', 'ccc'],
      chunkDelayInMs: 30,
    });
    const haltAgent = createAgent({
      models: { main: haltModel },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const haltSession = await haltAgent.createSession();
    const haltHandle = await haltSession.run('go');
    await vi.waitFor(() => {
      expect(haltModel.doStreamCalls.length).toBeGreaterThan(0);
    });
    await haltSession.halt();
    await expect(haltHandle.result).resolves.toMatchObject({
      outcome: 'halted',
    });

    const capModel = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'c1', toolName: 'ping', input: { n: 1 } },
        ],
      },
      {
        toolCalls: [
          { toolCallId: 'c2', toolName: 'ping', input: { n: 2 } },
        ],
      },
    );
    const capAgent = createAgent({
      models: { main: capModel },
      defaultModel: 'main',
      store: memorySessionStore(),
      maxSteps: 1,
      tools: {
        ping: defineTool({
          description: 'ping',
          input: pingInput,
          execute: ({ n }) => ({ n }),
        }),
      },
    });
    const capSession = await capAgent.createSession();
    const capHandle = await capSession.run('loop');
    await expect(capHandle.result).resolves.toMatchObject({
      outcome: 'completed',
      stopReason: 'max-steps',
    });
    await expect(capHandle.result).resolves.not.toBeInstanceOf(SessionBusyError);
  });
});
