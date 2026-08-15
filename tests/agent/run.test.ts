import { describe, expect, it } from 'vitest';

import {
  createAgent,
  memorySessionStore,
  SessionNotFoundError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('agent.run sugar', () => {
  it('with no sessionId creates a session and runs', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['hi'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });

    const { session, handle } = await agent.run('hello');
    expect(session.id).toMatch(UUID_RE);
    const result = await handle.result;
    expect(result.text).toBe('hi');
    expect(result.sessionId).toBe(session.id);
  });

  it('with sessionId resumes that session', async () => {
    const store = memorySessionStore();
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['one'] }, { text: ['two'] }) },
      defaultModel: 'main',
      store,
    });

    const first = await agent.run('first');
    await first.handle.result;

    const second = await agent.run('second', { sessionId: first.session.id });
    expect(second.session.id).toBe(first.session.id);
    await second.handle.result;

    const roles = (await second.session.transcript()).map((r) =>
      r.kind === 'message' ? r.role : r.kind,
    );
    expect(roles).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('with unknown sessionId rejects before streaming', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['x'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });

    await expect(
      agent.run('hello', { sessionId: 'missing' }),
    ).rejects.toBeInstanceOf(SessionNotFoundError);
  });

  it('create path accepts userId/config when sessionId is omitted', async () => {
    const store = memorySessionStore();
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['ok'] }) },
      defaultModel: 'main',
      store,
    });

    const { session, handle } = await agent.run('hi', { userId: 'u1' });
    await handle.result;
    expect((await store.getMeta(session.id))?.userId).toBe('u1');
  });

  it('caller-chosen id uses getOrCreate then run with sessionId', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['ok'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });

    const existing = await agent.getOrCreate('caller-id');
    const { session, handle } = await agent.run('hi', {
      sessionId: existing.id,
    });
    expect(session.id).toBe('caller-id');
    await handle.result;
  });
});

describe('agent.complete sugar', () => {
  it('returns session and result without a handle', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['done'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });

    const { session, result } = await agent.complete('hello');
    expect(session.id).toMatch(UUID_RE);
    expect(result.text).toBe('done');
  });

  it('resumes with sessionId', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['a'] }, { text: ['b'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });

    const first = await agent.complete('one');
    const second = await agent.complete('two', { sessionId: first.session.id });
    expect(second.session.id).toBe(first.session.id);
    expect(second.result.text).toBe('b');
  });
});
