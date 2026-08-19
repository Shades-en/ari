import { jsonSchema } from 'ai';
import { describe, expect, it } from 'vitest';

import {
  ConfigError,
  createAgent,
  defineTool,
  memorySessionStore,
  SessionBusyError,
  SessionNotFoundError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { SessionStore, TranscriptRecord } from '../../src/index.js';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makeAgent(store: SessionStore = memorySessionStore()) {
  return createAgent({
    models: { main: scriptedModel({ text: ['ok'] }) },
    defaultModel: 'main',
    store,
  });
}

function ids(records: TranscriptRecord[]): string[] {
  return records.map((record) => record.id);
}

describe('session.fork', () => {
  it('rejects SessionNotFoundError for an unknown session', async () => {
    const agent = makeAgent();
    const session = agent.session('never-created');
    await expect(session.fork()).rejects.toBeInstanceOf(SessionNotFoundError);
  });

  it('rejects SessionBusyError while a turn is running', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({
          text: ['slow'],
          initialDelayInMs: 50,
          chunkDelayInMs: 50,
        }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    const handle = await session.run('go');
    await expect(session.fork()).rejects.toBeInstanceOf(SessionBusyError);
    await handle.result;
    const forked = await session.fork();
    expect(forked.id).not.toBe(session.id);
  });

  it('copies full history to a new id; original transcript is unchanged', async () => {
    const agent = makeAgent();
    const session = await agent.createSession();
    await session.complete('hello');
    const before = await session.transcript();
    expect(before.length).toBeGreaterThan(0);

    const forked = await session.fork();
    expect(forked.id).toMatch(UUID_RE);
    expect(forked.id).not.toBe(session.id);
    expect(JSON.stringify(await session.transcript())).toBe(
      JSON.stringify(before),
    );
    expect(await forked.transcript()).toEqual(before);
  });

  it('lets both sessions run independently after a full fork', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({ text: ['first'] }, { text: ['later'] }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    await session.complete('start');
    const forked = await session.fork();

    await session.complete('on-original');
    await forked.complete('on-fork');

    const original = await session.transcript();
    const copy = await forked.transcript();
    expect(original.map((r) => (r.kind === 'message' ? r.role : r.kind))).toEqual(
      ['user', 'assistant', 'user', 'assistant'],
    );
    expect(copy.map((r) => (r.kind === 'message' ? r.role : r.kind))).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    const originalUser = original[2];
    const forkUser = copy[2];
    expect(originalUser?.kind === 'message' && originalUser.role === 'user').toBe(
      true,
    );
    expect(forkUser?.kind === 'message' && forkUser.role === 'user').toBe(true);
    if (originalUser?.kind === 'message' && originalUser.role === 'user') {
      expect(originalUser.parts[0]?.text).toBe('on-original');
    }
    if (forkUser?.kind === 'message' && forkUser.role === 'user') {
      expect(forkUser.parts[0]?.text).toBe('on-fork');
    }
    expect(ids(original.slice(0, 2))).toEqual(ids(copy.slice(0, 2)));
    expect(ids(original.slice(2))).not.toEqual(ids(copy.slice(2)));
  });

  it('carries userId, config, and metadata onto the fork', async () => {
    const store = memorySessionStore();
    const agent = makeAgent(store);
    const session = await agent.createSession({
      userId: 'user-1',
      metadata: { plan: 'pro' },
      config: { instructions: 'be terse' },
    });
    await session.complete('hi');
    const forked = await session.fork();

    const source = await store.getMeta(session.id);
    const dest = await store.getMeta(forked.id);
    expect(dest?.id).toBe(forked.id);
    expect(dest?.userId).toBe('user-1');
    expect(dest?.config).toEqual(source?.config);
    expect(dest?.metadata).toEqual({ plan: 'pro' });
    expect(dest?.forkedFrom).toBe(session.id);
    expect(dest?.forkRoot).toBe(session.id);
    expect(source?.forkedFrom).toBeUndefined();
    expect(source?.forkRoot).toBeUndefined();
    expect(dest?.metadata).not.toHaveProperty('forkedFrom');
  });

  it('stamps forkedFrom as the immediate parent and forkRoot as the tree root', async () => {
    const store = memorySessionStore();
    const agent = makeAgent(store);
    const root = await agent.createSession();
    await root.complete('hi');
    const child = await root.fork();
    const grand = await child.fork();

    const childMeta = await store.getMeta(child.id);
    const grandMeta = await store.getMeta(grand.id);
    const rootMeta = await store.getMeta(root.id);
    expect(rootMeta?.forkedFrom).toBeUndefined();
    expect(rootMeta?.forkRoot).toBeUndefined();
    expect(childMeta?.forkedFrom).toBe(root.id);
    expect(childMeta?.forkRoot).toBe(root.id);
    expect(grandMeta?.forkedFrom).toBe(child.id);
    expect(grandMeta?.forkRoot).toBe(root.id);
  });

  it('does not let session.update({ metadata }) change fork lineage', async () => {
    const store = memorySessionStore();
    const agent = makeAgent(store);
    const session = await agent.createSession();
    await session.complete('hi');
    const forked = await session.fork();
    await forked.update({ metadata: { plan: 'pro', forkedFrom: 'nope' } });

    const dest = await store.getMeta(forked.id);
    expect(dest?.forkedFrom).toBe(session.id);
    expect(dest?.forkRoot).toBe(session.id);
    expect(dest?.metadata).toEqual({ plan: 'pro', forkedFrom: 'nope' });
  });

  it('copies the prefix through atMessageId and leaves the original intact', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel({ text: ['one'] }, { text: ['two'] }),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    await session.complete('first');
    const afterFirst = await session.transcript();
    const cut = afterFirst.at(-1);
    expect(cut).toBeDefined();
    if (cut === undefined) return;
    await session.complete('second');
    const before = await session.transcript();

    const forked = await session.fork({ atMessageId: cut.id });
    expect(JSON.stringify(await session.transcript())).toBe(
      JSON.stringify(before),
    );
    expect(await forked.transcript()).toEqual(afterFirst);
    expect((await forked.transcript()).length).toBeLessThan(before.length);
  });

  it('rejects ConfigError when atMessageId is not in the transcript', async () => {
    const agent = makeAgent();
    const session = await agent.createSession();
    await session.complete('hi');
    await expect(
      session.fork({ atMessageId: 'no-such-record' }),
    ).rejects.toBeInstanceOf(ConfigError);
  });

  it('extends the cut so a tool-call is never copied without its result', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel(
          {
            toolCalls: [
              { toolCallId: 'c1', toolName: 'add', input: { a: 2, b: 3 } },
            ],
          },
          { text: ['sum is 5'] },
        ),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        add: defineTool({
          description: 'Add two numbers',
          input: jsonSchema<{ a: number; b: number }>({
            type: 'object',
            properties: { a: { type: 'number' }, b: { type: 'number' } },
            required: ['a', 'b'],
            additionalProperties: false,
          }),
          execute: ({ a, b }) => Promise.resolve({ sum: a + b }),
        }),
      },
    });
    const session = await agent.createSession();
    await session.complete('what is 2+3?');
    const records = await session.transcript();
    const toolCall = records.find(
      (r) =>
        r.kind === 'message' &&
        r.role === 'assistant' &&
        r.parts.some((p) => p.type === 'tool-call'),
    );
    expect(toolCall).toBeDefined();
    if (toolCall === undefined) return;

    const forked = await session.fork({ atMessageId: toolCall.id });
    const copy = await forked.transcript();
    expect(copy.map((r) => (r.kind === 'message' ? r.role : r.kind))).toEqual([
      'user',
      'assistant',
      'tool',
    ]);
    const tool = copy[2];
    expect(tool?.kind === 'message' && tool.role === 'tool').toBe(true);
  });

  it('supports the edit idiom: fork at the prior record, then run the edited message', async () => {
    const agent = createAgent({
      models: {
        main: scriptedModel(
          { text: ['Paris'] },
          { text: ['Berlin'] },
          { text: ['Madrid'] },
        ),
      },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    const session = await agent.createSession();
    await session.complete('capital of France?');
    const keepThrough = (await session.transcript()).at(-1);
    expect(keepThrough).toBeDefined();
    if (keepThrough === undefined) return;
    await session.complete('and Germany?');

    const forked = await session.fork({ atMessageId: keepThrough.id });
    const result = await (await forked.run('and Spain?')).result;
    expect(result.text).toBe('Madrid');

    const userTexts = (records: TranscriptRecord[]) =>
      records.flatMap((r) =>
        r.kind === 'message' && r.role === 'user'
          ? [r.parts[0]?.text ?? '']
          : [],
      );
    expect(userTexts(await session.transcript())).toEqual([
      'capital of France?',
      'and Germany?',
    ]);
    expect(userTexts(await forked.transcript())).toEqual([
      'capital of France?',
      'and Spain?',
    ]);
  });
});
