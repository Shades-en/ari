import { describe, expect, it } from 'vitest';

import { createAgent, memorySessionStore } from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { SessionStore, TranscriptRecord } from '../../src/index.js';

describe('per-step persistence and the transcript', () => {
  it('persists user then assistant records, in order, with reasoning parts', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({ reasoning: ['because'], text: ['hi ', 'there'] }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('hello');
    await handle.result;

    const records = await session.transcript();
    expect(records).toHaveLength(2);

    const [user, assistant] = records as [TranscriptRecord, TranscriptRecord];
    expect(user).toMatchObject({
      kind: 'message',
      role: 'user',
      turnId: handle.turnId,
      parts: [{ type: 'text', text: 'hello' }],
    });
    expect(assistant).toMatchObject({
      kind: 'message',
      role: 'assistant',
      turnId: handle.turnId,
      parts: [
        { type: 'reasoning', text: 'because' },
        { type: 'text', text: 'hi there' },
      ],
    });
  });

  it('starts the model call without waiting for the user-message persist', async () => {
    const log: string[] = [];
    const inner = memorySessionStore();
    // Wrap via explicit delegation — object-spread skips class prototype methods.
    const store: SessionStore = {
      createMeta: (meta) => inner.createMeta(meta),
      getMeta: (id) => inner.getMeta(id),
      patchMeta: (id, patch) => inner.patchMeta(id, patch),
      read: (id) => inner.read(id),
      copyPrefix: (from, to, through) => inner.copyPrefix(from, to, through),
      touch: (id) => inner.touch(id),
      async append(id, records) {
        log.push(
          `append-start:${records.map((r) => (r.kind === 'message' ? r.role : r.kind)).join(',')}`,
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
        await inner.append(id, records);
        log.push(
          `append-end:${records.map((r) => (r.kind === 'message' ? r.role : r.kind)).join(',')}`,
        );
      },
    };

    const model = scriptedModel({ text: ['ok'] });
    const wrapped = new Proxy(model, {
      get(target, prop, receiver) {
        if (prop === 'doStream') log.push('model-called');
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });

    const agent = createAgent({
      models: { main: wrapped },
      defaultModel: 'main',
      store,
    });
    const session = await agent.createSession();
    await (await session.run('hello')).result;

    const modelCalled = log.indexOf('model-called');
    const userPersisted = log.indexOf('append-end:user');
    expect(modelCalled).toBeGreaterThanOrEqual(0);
    expect(userPersisted).toBeGreaterThanOrEqual(0);
    // Concurrency: the model call must NOT wait for the user persist to land.
    expect(modelCalled).toBeLessThan(userPersisted);
  });

  it('a second agent over the same store resumes with full history as model context', async () => {
    const store = memorySessionStore();
    const firstModel = scriptedModel({ text: ['first answer'] });
    const agentA = createAgent({
      models: { main: firstModel },
      defaultModel: 'main',
      store,
    });
    const session = await agentA.createSession({ sessionId: 'shared' });
    await (await session.run('first question')).result;

    const secondModel = scriptedModel({ text: ['second answer'] });
    const agentB = createAgent({
      models: { main: secondModel },
      defaultModel: 'main',
      store,
    });
    const resumed = agentB.session('shared');
    await (await resumed.run('second question')).result;

    const records = await resumed.transcript();
    expect(
      records.map((record) =>
        record.kind === 'message' ? record.role : record.kind,
      ),
    ).toEqual(['user', 'assistant', 'user', 'assistant']);

    // The resumed turn's model call must include the first turn's exchange.
    const prompt = JSON.stringify(secondModel.doStreamCalls[0]?.prompt);
    expect(prompt).toContain('first question');
    expect(prompt).toContain('first answer');
    expect(prompt).toContain('second question');
  });
});
