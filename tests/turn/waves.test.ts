import { jsonSchema } from 'ai';
import { describe, expect, it } from 'vitest';

import {
  createAgent,
  defineTool,
  memorySessionStore,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { AriEvent } from '../../src/index.js';

async function collect(events: AsyncIterable<AriEvent>): Promise<AriEvent[]> {
  const out: AriEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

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

describe('wave scheduling by effect (D9)', () => {
  it('runs [read, read, write, read] as wave(a∥b) → c → wave(d)', async () => {
    const started: string[] = [];
    const finished: string[] = [];
    const gates = {
      a: deferred(),
      b: deferred(),
      c: deferred(),
      d: deferred(),
    };
    const bothReadsStarted = deferred();
    let readStarts = 0;

    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'a', toolName: 'read_a', input: {} },
          { toolCallId: 'b', toolName: 'read_b', input: {} },
          { toolCallId: 'c', toolName: 'write_c', input: {} },
          { toolCallId: 'd', toolName: 'read_d', input: {} },
        ],
      },
      { text: ['done'] },
    );

    function makeRead(name: 'a' | 'b' | 'd') {
      return defineTool({
        description: name,
        input: emptyInput,
        effect: 'read',
        async execute() {
          started.push(name);
          readStarts += 1;
          if (readStarts === 2 && name !== 'd') bothReadsStarted.resolve();
          await gates[name].promise;
          finished.push(name);
          return { name };
        },
      });
    }

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        read_a: makeRead('a'),
        read_b: makeRead('b'),
        write_c: defineTool({
          description: 'write',
          input: emptyInput,
          effect: 'write',
          async execute() {
            started.push('c');
            await gates.c.promise;
            finished.push('c');
            return { name: 'c' };
          },
        }),
        read_d: makeRead('d'),
      },
    });

    const session = await agent.createSession();
    const handle = await session.run('go');

    await bothReadsStarted.promise;
    expect([...started].sort()).toEqual(['a', 'b']);
    expect(finished).toEqual([]);
    expect(started).not.toContain('c');

    gates.a.resolve();
    gates.b.resolve();
    await viWaitFor(() => started.includes('c'));
    expect([...finished].sort()).toEqual(['a', 'b']);
    expect(started).not.toContain('d');

    gates.c.resolve();
    await viWaitFor(() => started.includes('d'));
    expect(finished).toContain('c');

    gates.d.resolve();
    const events = await collect(handle.events);
    await handle.result;

    expect(finished.indexOf('c')).toBeGreaterThan(finished.indexOf('a'));
    expect(finished.indexOf('c')).toBeGreaterThan(finished.indexOf('b'));
    expect(finished.indexOf('d')).toBeGreaterThan(finished.indexOf('c'));
    expect(finished).toHaveLength(4);

    const waves = events.filter((event) => event.type === 'tool-wave-started');
    expect(waves).toEqual([
      {
        type: 'tool-wave-started',
        turnId: handle.turnId,
        calls: [
          { toolCallId: 'a', toolName: 'read_a', effect: 'read' },
          { toolCallId: 'b', toolName: 'read_b', effect: 'read' },
        ],
      },
      {
        type: 'tool-wave-started',
        turnId: handle.turnId,
        calls: [{ toolCallId: 'c', toolName: 'write_c', effect: 'write' }],
      },
      {
        type: 'tool-wave-started',
        turnId: handle.turnId,
        calls: [{ toolCallId: 'd', toolName: 'read_d', effect: 'read' }],
      },
    ]);

    expect(
      events
        .filter((event) => event.type === 'tool-result')
        .map((event) => event.toolCallId),
    ).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never parallelizes tools without effect (default write)', async () => {
    const started: string[] = [];
    const gate = deferred();
    let concurrent = 0;
    let maxConcurrent = 0;

    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'c1', toolName: 'plain', input: {} },
          { toolCallId: 'c2', toolName: 'plain', input: {} },
        ],
      },
      { text: ['done'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        plain: defineTool({
          description: 'no effect declared',
          input: emptyInput,
          async execute() {
            concurrent += 1;
            maxConcurrent = Math.max(maxConcurrent, concurrent);
            started.push('start');
            await gate.promise;
            concurrent -= 1;
            return { ok: true };
          },
        }),
      },
    });

    const session = await agent.createSession();
    const handle = await session.run('go');

    await viWaitFor(() => started.length === 1);
    expect(maxConcurrent).toBe(1);
    gate.resolve();
    const events = await collect(handle.events);
    await handle.result;

    expect(maxConcurrent).toBe(1);
    expect(
      events.filter((event) => event.type === 'tool-wave-started'),
    ).toHaveLength(2);
  });

  it('schedules destructive exactly like write (alone, in order)', async () => {
    const order: string[] = [];
    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'r1', toolName: 'peek', input: {} },
          { toolCallId: 'd1', toolName: 'blast', input: {} },
          { toolCallId: 'r2', toolName: 'peek', input: {} },
        ],
      },
      { text: ['done'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        peek: defineTool({
          description: 'read',
          input: emptyInput,
          effect: 'read',
          execute() {
            order.push('peek');
            return { ok: true };
          },
        }),
        blast: defineTool({
          description: 'destructive',
          input: emptyInput,
          effect: 'destructive',
          execute() {
            order.push('blast');
            return { ok: true };
          },
        }),
      },
    });

    const events = await collect(
      (await (await agent.createSession()).run('go')).events,
    );

    expect(order).toEqual(['peek', 'blast', 'peek']);
    expect(
      events
        .filter((event) => event.type === 'tool-wave-started')
        .map((event) => event.calls.map((c) => c.effect)),
    ).toEqual([['read'], ['destructive'], ['read']]);
  });
});

/** Tiny poll helper — avoids pulling a test-utils dependency for one wait. */
async function viWaitFor(predicate: () => boolean, ms = 1000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
