import { describe, expect, it } from 'vitest';

import { createAgent, memorySessionStore } from '../../src/index.js';
import { promptJson, readTool } from '../helpers/config-fixtures.js';
import { scriptedModel } from '../helpers/mock-model.js';

describe('instructions — string or agent callback', () => {
  it('uses a string agent default', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      instructions: 'agent-default',
    });
    await (await agent.createSession()).complete('hi');
    expect(promptJson(model)).toContain('agent-default');
  });

  it('resolves agent callback from session meta at turn start', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      instructions: (ctx) => {
        const tier =
          typeof ctx.metadata['tier'] === 'string' ? ctx.metadata['tier'] : 'none';
        return `tier=${tier}`;
      },
    });
    const session = await agent.createSession({ metadata: { tier: 'pro' } });
    await session.complete('hi');
    expect(promptJson(model)).toContain('tier=pro');
  });

  it('session string instructions override the agent callback', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      instructions: () => 'from-callback',
    });
    const session = await agent.createSession();
    await session.complete('hi', { instructions: 'from-session' });
    expect(promptJson(model)).toContain('from-session');
    expect(promptJson(model)).not.toContain('from-callback');
  });

  it('persists session instructions as a plain string (data)', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const store = memorySessionStore();
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store,
      instructions: () => 'callback-default',
    });
    const session = await agent.createSession();
    await session.update({ config: { instructions: 'be terse' } });
    await session.complete('hi');

    const meta = await store.getMeta(session.id);
    expect(meta?.config?.instructions).toBe('be terse');
    expect(promptJson(model)).toContain('be terse');
  });

  it('callback ctx exposes sessionId, userId, metadata, and config selections', async () => {
    const model = scriptedModel({ text: ['ok'] });
    let seen: {
      sessionId: string;
      userId: string;
      metadata: Record<string, unknown>;
      tools?: string[];
    } | undefined;
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { echo: readTool('echo') },
      instructions: (ctx) => {
        seen = {
          sessionId: ctx.sessionId,
          userId: ctx.userId,
          metadata: ctx.metadata,
          ...(ctx.config.tools !== undefined
            ? { tools: ctx.config.tools }
            : {}),
        };
        return 'ok';
      },
    });
    const session = await agent.createSession({
      userId: 'u-1',
      metadata: { plan: 'pro' },
      config: { tools: ['echo'] },
    });
    await session.complete('hi');

    expect(seen).toEqual({
      sessionId: session.id,
      userId: 'u-1',
      metadata: { plan: 'pro' },
      tools: ['echo'],
    });
  });
});
