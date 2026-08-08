import { describe, expect, it } from 'vitest';

import {
  ConfigError,
  createAgent,
  defineTool,
  memorySessionStore,
} from '../../src/index.js';
import { emptyInput, readTool } from '../helpers/config-fixtures.js';
import { scriptedModel } from '../helpers/mock-model.js';

describe('session config — model selection + update + resume (D14/D20/D26)', () => {
  it('run(msg, { model }) switches by name from this turn and persists to meta', async () => {
    const main = scriptedModel({ text: ['from-main'] });
    const fast = scriptedModel({ text: ['from-fast'] });
    const store = memorySessionStore();
    const agent = createAgent({
      models: { main, fast },
      defaultModel: 'main',
      store,
    });
    const session = await agent.createSession();

    const first = await session.complete('hi', { model: 'fast' });
    expect(first.text).toBe('from-fast');
    expect(fast.doStreamCalls).toHaveLength(1);
    expect(main.doStreamCalls).toHaveLength(0);

    const meta = await store.getMeta(session.id);
    expect(meta?.config?.model).toBe('fast');

    const second = await session.complete('again');
    expect(second.text).toBe('from-fast');
    expect(fast.doStreamCalls).toHaveLength(2);
  });

  it('unknown model name on run rejects ConfigError before streaming', async () => {
    const main = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();

    await expect(
      session.run('hi', { model: 'missing' }),
    ).rejects.toBeInstanceOf(ConfigError);
    expect(main.doStreamCalls).toHaveLength(0);
  });

  it('session.update() between turns applies to the next turn', async () => {
    const main = scriptedModel({ text: ['main'] });
    const fast = scriptedModel({ text: ['fast'] });
    const agent = createAgent({
      models: { main, fast },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    await session.complete('one');
    expect(main.doStreamCalls).toHaveLength(1);

    await session.update({ config: { model: 'fast' } });
    const result = await session.complete('two');
    expect(result.text).toBe('fast');
    expect(fast.doStreamCalls).toHaveLength(1);
  });

  it('session.update() during a running turn applies only at the next turn start', async () => {
    const main = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
      },
      { text: ['still-main'] },
      { text: ['now-fast'] },
    );
    const fast = scriptedModel({ text: ['fast-unused'] });
    let releaseTool!: () => void;
    const toolGate = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });

    const agent = createAgent({
      models: { main, fast },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        ping: defineTool({
          description: 'Ping',
          input: emptyInput,
          effect: 'read',
          execute: async () => {
            await toolGate;
            return { ok: true };
          },
        }),
      },
    });
    const session = await agent.createSession();
    const handle = await session.run('start');

    await session.update({ config: { model: 'fast' } });
    releaseTool();
    await handle.result;

    expect(main.doStreamCalls.length).toBeGreaterThanOrEqual(2);
    expect(fast.doStreamCalls).toHaveLength(0);

    await session.complete('next');
    expect(fast.doStreamCalls).toHaveLength(1);
  });

  it('queue(msg, config) carries config for the queued turn', async () => {
    const main = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
      },
      { text: ['turn-1'] },
      { text: ['turn-2-fast'] },
    );
    const fast = scriptedModel({ text: ['from-fast'] });
    let releaseTool!: () => void;
    const toolGate = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });

    const store = memorySessionStore();
    const agent = createAgent({
      models: { main, fast },
      defaultModel: 'main',
      store,
      tools: {
        ping: readTool('Ping', async () => {
          await toolGate;
          return { ok: true };
        }),
      },
    });
    const session = await agent.createSession();
    const handle = await session.run('start');
    await session.queue('follow-up', { model: 'fast' });
    releaseTool();
    const result = await handle.result;

    expect(result.text).toBe('from-fast');
    expect(fast.doStreamCalls.length).toBeGreaterThanOrEqual(1);
    const meta = await store.getMeta(session.id);
    expect(meta?.config?.model).toBe('fast');
  });

  it('fresh agent over the same store resumes configured model/prompt/tools', async () => {
    const store = memorySessionStore();
    const agent1 = createAgent({
      models: {
        main: scriptedModel({ text: ['a'] }),
        fast: scriptedModel({ text: ['b'] }),
      },
      defaultModel: 'main',
      store,
      tools: { a: readTool('A'), b: readTool('B') },
    });
    const session = await agent1.createSession({ sessionId: 'resume-me' });
    await session.complete('setup', {
      model: 'fast',
      instructions: 'Role:guide',
      tools: ['b'],
    });

    const main2 = scriptedModel({ text: ['resumed'] });
    const fast2 = scriptedModel({ text: ['resumed-fast'] });
    const agent2 = createAgent({
      models: { main: main2, fast: fast2 },
      defaultModel: 'main',
      store,
      tools: { a: readTool('A'), b: readTool('B') },
    });
    const result = await agent2.session('resume-me').complete('continue');
    expect(result.text).toBe('resumed-fast');
    expect(fast2.doStreamCalls).toHaveLength(1);
    expect(main2.doStreamCalls).toHaveLength(0);
    expect(JSON.stringify(fast2.doStreamCalls[0]?.prompt)).toContain(
      'Role:guide',
    );
    expect(fast2.doStreamCalls[0]?.tools?.map((t) => t.name)).toEqual(['b']);
  });
});
