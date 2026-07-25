import { describe, expect, it } from 'vitest';

import {
  createAgent,
  memorySessionStore,
  SessionAlreadyExistsError,
  SessionNotFoundError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { SessionStore } from '../../src/index.js';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makeAgent(store: SessionStore = memorySessionStore()) {
  return createAgent({
    models: { main: scriptedModel({ text: ['ok'] }) },
    defaultModel: 'main',
    store,
  });
}

describe('session lifecycle', () => {
  it('mints a UUID when no id is supplied; sessions are distinct', async () => {
    const agent = makeAgent();
    const a = await agent.createSession();
    const b = await agent.createSession();
    expect(a.id).toMatch(UUID_RE);
    expect(b.id).toMatch(UUID_RE);
    expect(a.id).not.toBe(b.id);
  });

  it('defaults userId to session id when omitted (guest)', async () => {
    const store = memorySessionStore();
    const agent = makeAgent(store);
    const session = await agent.createSession();
    const meta = await store.getMeta(session.id);
    expect(meta?.userId).toBe(session.id);
  });

  it('uses a caller-supplied id and stores meta as data', async () => {
    const store = memorySessionStore();
    const agent = makeAgent(store);
    const session = await agent.createSession({
      sessionId: 'given-id',
      userId: 'user-1',
      metadata: { plan: 'basic' },
      config: { instructions: 'be terse' },
    });
    expect(session.id).toBe('given-id');

    const meta = await store.getMeta('given-id');
    expect(meta).not.toBeNull();
    expect(meta?.userId).toBe('user-1');
    expect(meta?.metadata).toEqual({ plan: 'basic' });
    expect(meta?.config).toEqual({ instructions: 'be terse' });
  });

  it('rejects creating a session whose id already exists', async () => {
    const agent = makeAgent();
    await agent.createSession({ sessionId: 'dup' });
    await expect(
      agent.createSession({ sessionId: 'dup' }),
    ).rejects.toBeInstanceOf(SessionAlreadyExistsError);
  });

  it('session(id) binds without I/O — no error for an unknown id', () => {
    const agent = makeAgent();
    const session = agent.session('never-created');
    expect(session.id).toBe('never-created');
  });

  it('first operation on an unknown session rejects SessionNotFoundError', async () => {
    const agent = makeAgent();
    const session = agent.session('never-created');
    await expect(session.run('hi')).rejects.toBeInstanceOf(SessionNotFoundError);
    await expect(session.transcript()).rejects.toBeInstanceOf(
      SessionNotFoundError,
    );
  });
});

describe('agent.getOrCreate', () => {
  it('creates when the id is unknown', async () => {
    const store = memorySessionStore();
    const agent = makeAgent(store);
    const session = await agent.getOrCreate('new-id', { userId: 'u1' });
    expect(session.id).toBe('new-id');
    const meta = await store.getMeta('new-id');
    expect(meta?.userId).toBe('u1');
  });

  it('returns the existing session when the id is known', async () => {
    const store = memorySessionStore();
    const agent = makeAgent(store);
    await agent.createSession({ sessionId: 'existing', userId: 'original' });
    const session = await agent.getOrCreate('existing', { userId: 'ignored' });
    expect(session.id).toBe('existing');
    const meta = await store.getMeta('existing');
    expect(meta?.userId).toBe('original');
  });

  it('yields a session that can run', async () => {
    const agent = makeAgent();
    const session = await agent.getOrCreate('runnable');
    const result = await session.complete('hi');
    expect(result.text).toBe('ok');
  });
});
