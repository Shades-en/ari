import { describe, expect, it } from 'vitest';

import {
  CompactionError,
  createAgent,
  memorySessionStore,
  SessionBusyError,
  SessionNotFoundError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

describe('session.compact() — on-demand compaction', () => {
  it('compacts when idle even if agent has no compaction config (auto stays off)', async () => {
    const model = scriptedModel(
      { text: ['a1'], usage: { input: 10, output: 4 } },
      { text: ['a2'], usage: { input: 10, output: 4 } },
      { text: ['manual-summary'], usage: { input: 5, output: 3 } },
      { text: ['after'], usage: { input: 20, output: 4 } },
    );
    // No compaction: — automatic path must not fire on the seeded turns.
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    await session.complete('one');
    await session.complete('two');
    expect(
      (await session.transcript()).some((r) => r.kind === 'compaction'),
    ).toBe(false);

    const result = await session.compact({ verbatimTail: 1 });
    expect(result.compacted).toBe(true);
    expect(result.marker).toMatchObject({
      kind: 'compaction',
      summary: 'manual-summary',
    });

    const transcript = await session.transcript();
    expect(transcript.some((r) => r.kind === 'compaction')).toBe(true);

    await session.complete('three');
    const lastCall = model.doStreamCalls.at(-1);
    expect(lastCall).toBeDefined();
    const prompt = lastCall?.prompt as unknown[];
    const firstUser = prompt.find(
      (m) => (m as { role: string }).role === 'user',
    );
    expect(JSON.stringify(firstUser)).toContain('manual-summary');
  });

  it('returns compacted: false when the verbatim tail covers everything', async () => {
    const model = scriptedModel(
      { text: ['only'], usage: { input: 10, output: 4 } },
      { text: ['should-not-run'], usage: { input: 5, output: 3 } },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    await session.complete('hi');

    const result = await session.compact({ verbatimTail: 10 });
    expect(result).toEqual({ compacted: false });
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('returns compacted: false when a marker already covers the same cut', async () => {
    const model = scriptedModel(
      { text: ['a1'], usage: { input: 10, output: 4 } },
      { text: ['a2'], usage: { input: 10, output: 4 } },
      { text: ['first-summary'], usage: { input: 5, output: 3 } },
      { text: ['should-not-summarize-again'], usage: { input: 5, output: 3 } },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    await session.complete('one');
    await session.complete('two');

    const first = await session.compact({ verbatimTail: 1 });
    expect(first.compacted).toBe(true);

    const second = await session.compact({ verbatimTail: 1 });
    expect(second).toEqual({ compacted: false });
    expect(
      (await session.transcript()).filter((r) => r.kind === 'compaction'),
    ).toHaveLength(1);
    expect(model.doStreamCalls).toHaveLength(3);
  });

  it('rejects SessionBusyError while a turn is running', async () => {
    const model = scriptedModel({
      text: ['slow'],
      usage: { input: 10, output: 4 },
      initialDelayInMs: 50,
      chunkDelayInMs: 50,
    });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('go');

    await expect(session.compact()).rejects.toBeInstanceOf(SessionBusyError);
    await handle.result;
  });

  it('rejects SessionBusyError when a second compact runs concurrently', async () => {
    const model = scriptedModel(
      { text: ['a1'], usage: { input: 10, output: 4 } },
      { text: ['a2'], usage: { input: 10, output: 4 } },
      {
        text: ['slow-summary'],
        usage: { input: 5, output: 3 },
        initialDelayInMs: 80,
      },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    await session.complete('one');
    await session.complete('two');

    const first = session.compact({ verbatimTail: 1 });
    await expect(session.compact({ verbatimTail: 1 })).rejects.toBeInstanceOf(
      SessionBusyError,
    );
    await expect(session.run('three')).rejects.toBeInstanceOf(SessionBusyError);

    const result = await first;
    expect(result.compacted).toBe(true);
    expect(
      (await session.transcript()).filter((r) => r.kind === 'compaction'),
    ).toHaveLength(1);
  });

  it('rejects SessionNotFoundError for an unknown session', async () => {
    const agent = createAgent({
      models: { main: scriptedModel({ text: ['x'] }) },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    await expect(agent.session('missing').compact()).rejects.toBeInstanceOf(
      SessionNotFoundError,
    );
  });

  it('second compact summarizes prior summary plus later messages, not the original covered turns', async () => {
    const main = scriptedModel(
      { text: ['a1'], usage: { input: 10, output: 4 } },
      { text: ['a2'], usage: { input: 10, output: 4 } },
      { text: ['a3'], usage: { input: 10, output: 4 } },
      { text: ['a4'], usage: { input: 10, output: 4 } },
    );
    const cheap = scriptedModel(
      { text: ['ROLLING-PRIOR'], usage: { input: 5, output: 3 } },
      { text: ['ROLLING-NEXT'], usage: { input: 5, output: 3 } },
    );
    const agent = createAgent({
      models: { main, cheap },
      defaultModel: 'main',
      store: memorySessionStore(),
      compaction: { model: 'cheap', threshold: 999_999 },
    });
    const session = await agent.createSession();
    await session.complete('UNIQUE-ALPHA');
    await session.complete('UNIQUE-BETA');

    const first = await session.compact({ verbatimTail: 2 });
    expect(first.compacted).toBe(true);
    expect(first.marker?.summary).toBe('ROLLING-PRIOR');

    await session.complete('UNIQUE-GAMMA');
    await session.complete('UNIQUE-DELTA');
    const second = await session.compact({ verbatimTail: 2 });
    expect(second.compacted).toBe(true);
    expect(second.marker?.summary).toBe('ROLLING-NEXT');

    const firstPrompt = JSON.stringify(cheap.doStreamCalls[0]?.prompt);
    expect(firstPrompt).toContain('UNIQUE-ALPHA');
    expect(firstPrompt).not.toContain('ROLLING-PRIOR');

    const secondPrompt = JSON.stringify(cheap.doStreamCalls[1]?.prompt);
    expect(secondPrompt).toContain('ROLLING-PRIOR');
    expect(secondPrompt).toContain('UNIQUE-GAMMA');
    expect(secondPrompt).not.toContain('UNIQUE-ALPHA');
  });

  it('throws CompactionError when summarization fails on a manual compact', async () => {
    const model = scriptedModel(
      { text: ['a1'], usage: { input: 10, output: 4 } },
      { text: ['a2'], usage: { input: 10, output: 4 } },
      { reject: { message: 'summarizer down', isRetryable: false } },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      maxRetries: 0,
    });
    const session = await agent.createSession();
    await session.complete('one');
    await session.complete('two');

    await expect(session.compact({ verbatimTail: 1 })).rejects.toBeInstanceOf(
      CompactionError,
    );
    expect(
      (await session.transcript()).some((r) => r.kind === 'compaction'),
    ).toBe(false);
  });
});
