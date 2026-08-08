import { describe, expect, it } from 'vitest';

import {
  ConfigError,
  createAgent,
  defineTool,
  memorySessionStore,
} from '../../src/index.js';
import {
  emptyInput,
  promptJson,
  readTool,
} from '../helpers/config-fixtures.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { ToolContext } from '../../src/index.js';

describe('session config — tools, modelParams, metadata', () => {
  it('session string instructions override agent defaults', async () => {
    const model = scriptedModel({ text: ['ok'] }, { text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      instructions: 'agent-default',
    });
    const session = await agent.createSession();

    await session.complete('a', { instructions: 'be terse' });
    expect(promptJson(model, 0)).toContain('be terse');
    expect(promptJson(model, 0)).not.toContain('agent-default');
  });

  it('tool narrowing exposes only listed tools; unknown names → ConfigError', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { a: readTool('A'), b: readTool('B') },
    });
    const session = await agent.createSession();

    await session.complete('hi', { tools: ['a'] });
    expect(model.doStreamCalls[0]?.tools?.map((t) => t.name)).toEqual(['a']);

    await expect(
      session.run('hi', { tools: ['missing'] }),
    ).rejects.toBeInstanceOf(ConfigError);
  });

  it('metadata is patchable via update() and readable in tool context', async () => {
    let seen: ToolContext | undefined;
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'peek', input: {} }],
      },
      { text: ['done'] },
    );
    const store = memorySessionStore();
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store,
      tools: {
        peek: defineTool({
          description: 'Peek metadata',
          input: emptyInput,
          effect: 'read',
          execute: (_input, ctx) => {
            seen = ctx;
            return { ok: true };
          },
        }),
      },
    });
    const session = await agent.createSession({
      userId: 'user-42',
      metadata: { plan: 'basic' },
    });
    await session.update({ metadata: { tier: 'pro' } });
    await session.complete('hi');

    expect(seen?.metadata).toEqual({ plan: 'basic', tier: 'pro' });
    const meta = await store.getMeta(session.id);
    expect(meta?.userId).toBe('user-42');
    expect(meta?.metadata).toEqual({ plan: 'basic', tier: 'pro' });
  });

  it('modelParams forwards temperature and opaque providerOptions', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      modelParams: {
        temperature: 0.2,
        providerOptions: { openai: { reasoningEffort: 'low' } },
      },
    });
    const session = await agent.createSession();
    await session.complete('hi', {
      modelParams: {
        temperature: 0.9,
        providerOptions: { openai: { reasoningSummary: 'detailed' } },
      },
    });

    const call = model.doStreamCalls[0];
    expect(call?.temperature).toBe(0.9);
    expect(call?.providerOptions).toEqual({
      openai: { reasoningEffort: 'low', reasoningSummary: 'detailed' },
    });
  });
});
