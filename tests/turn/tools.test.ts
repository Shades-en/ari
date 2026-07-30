import { jsonSchema } from 'ai';
import { describe, expect, it, vi } from 'vitest';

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

const addInput = jsonSchema<{ a: number; b: number }>({
  type: 'object',
  properties: {
    a: { type: 'number' },
    b: { type: 'number' },
  },
  required: ['a', 'b'],
  additionalProperties: false,
});

describe('multi-step turns: sequential tool execution', () => {
  it('executes a tool, feeds the result to the next step, and finishes', async () => {
    const execute = vi.fn(({ a, b }: { a: number; b: number }) =>
      Promise.resolve({ sum: a + b }),
    );
    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'c1', toolName: 'add', input: { a: 2, b: 3 } },
        ],
        usage: { input: 5, output: 2 },
      },
      { text: ['sum is 5'], usage: { input: 8, output: 4 } },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        add: defineTool({
          description: 'Add two numbers',
          input: addInput,
          execute,
        }),
      },
    });
    const session = await agent.createSession();
    const handle = await session.run('what is 2+3?');
    const events = await collect(handle.events);
    const result = await handle.result;

    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[0]).toEqual({ a: 2, b: 3 });

    expect(events.map((event) => event.type)).toEqual([
      'turn-started',
      'tool-wave-started',
      'tool-result',
      'step-finished',
      'text-delta',
      'step-finished',
      'turn-finished',
    ]);

    const toolResult = events.find((event) => event.type === 'tool-result');
    expect(toolResult).toMatchObject({
      toolCallId: 'c1',
      toolName: 'add',
      output: { sum: 5 },
      isError: false,
    });

    expect(result).toMatchObject({
      outcome: 'completed',
      text: 'sum is 5',
      usage: { inputTokens: 13, outputTokens: 6, totalTokens: 19 },
    });
    expect(result).not.toHaveProperty('stopReason');

    const transcript = await session.transcript();
    expect(transcript).toMatchObject([
      { role: 'user', parts: [{ type: 'text', text: 'what is 2+3?' }] },
      {
        role: 'assistant',
        parts: [
          {
            type: 'tool-call',
            toolCallId: 'c1',
            toolName: 'add',
            input: { a: 2, b: 3 },
          },
        ],
      },
      {
        role: 'tool',
        parts: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'add',
            output: { sum: 5 },
            isError: false,
          },
        ],
      },
      {
        role: 'assistant',
        parts: [{ type: 'text', text: 'sum is 5' }],
      },
    ]);

    // Second step's model input includes the tool result.
    const step2Prompt = JSON.stringify(model.doStreamCalls[1]?.prompt);
    expect(step2Prompt).toContain('what is 2+3?');
    expect(step2Prompt).toContain('c1');
    expect(step2Prompt).toContain('"sum":5');
  });

  it('executes multiple tool calls in requested order within a step', async () => {
    const order: string[] = [];
    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'c1', toolName: 'echo', input: { v: 'a' } },
          { toolCallId: 'c2', toolName: 'echo', input: { v: 'b' } },
        ],
      },
      { text: ['done'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        echo: defineTool({
          description: 'Echo',
          input: jsonSchema<{ v: string }>({
            type: 'object',
            properties: { v: { type: 'string' } },
            required: ['v'],
            additionalProperties: false,
          }),
          execute({ v }) {
            order.push(v);
            return Promise.resolve({ v });
          },
        }),
      },
    });
    const session = await agent.createSession();
    const events = await collect((await session.run('go')).events);

    expect(order).toEqual(['a', 'b']);
    expect(
      events
        .filter((event) => event.type === 'tool-result')
        .map((event) => event.toolCallId),
    ).toEqual(['c1', 'c2']);
  });

  it('turns a thrown tool error into an isError result and continues the turn', async () => {
    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'c1', toolName: 'boom', input: { x: 1 } },
        ],
      },
      { text: ['recovered'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        boom: defineTool({
          description: 'Always fails',
          input: jsonSchema<{ x: number }>({
            type: 'object',
            properties: { x: { type: 'number' } },
            required: ['x'],
            additionalProperties: false,
          }),
          execute() {
            return Promise.reject(new Error('kaboom'));
          },
        }),
      },
    });
    const session = await agent.createSession();
    const handle = await session.run('try');
    const events = await collect(handle.events);
    const result = await handle.result;

    const toolResult = events.find((event) => event.type === 'tool-result');
    expect(toolResult).toMatchObject({
      toolCallId: 'c1',
      isError: true,
      output: 'kaboom',
    });
    expect(result).toMatchObject({ outcome: 'completed', text: 'recovered' });

    const step2Prompt = JSON.stringify(model.doStreamCalls[1]?.prompt);
    expect(step2Prompt).toContain('kaboom');
    expect(step2Prompt).toContain('error-text');
  });

  it('stops at the step cap with completed + stopReason max-steps', async () => {
    const model = scriptedModel({
      toolCalls: [
        { toolCallId: 'c1', toolName: 'tick', input: { n: 1 } },
      ],
      text: ['partial'],
    });

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      maxSteps: 2,
      tools: {
        tick: defineTool({
          description: 'Tick',
          input: jsonSchema<{ n: number }>({
            type: 'object',
            properties: { n: { type: 'number' } },
            required: ['n'],
            additionalProperties: false,
          }),
          execute({ n }) {
            return Promise.resolve({ n });
          },
        }),
      },
    });
    const session = await agent.createSession();
    const handle = await session.run('loop');
    const events = await collect(handle.events);
    const result = await handle.result;

    expect(model.doStreamCalls).toHaveLength(2);
    expect(events.filter((event) => event.type === 'step-finished')).toHaveLength(
      2,
    );
    expect(events.at(-1)).toMatchObject({
      type: 'turn-finished',
      outcome: 'completed',
      stopReason: 'max-steps',
    });
    expect(result).toMatchObject({
      outcome: 'completed',
      stopReason: 'max-steps',
      text: 'partial',
    });
  });

  it('passes sessionId, turnId, and abortSignal to tool execute', async () => {
    let seen: { sessionId: string; turnId: string; abortSignal: AbortSignal } | undefined;
    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'c1', toolName: 'ping', input: {} },
        ],
      },
      { text: ['pong'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        ping: defineTool({
          description: 'Ping',
          input: jsonSchema<Record<string, never>>({
            type: 'object',
            properties: {},
            additionalProperties: false,
          }),
          execute(_input, ctx) {
            seen = ctx;
            return Promise.resolve({ ok: true });
          },
        }),
      },
    });
    const session = await agent.createSession();
    const handle = await session.run('ping');
    await handle.result;

    expect(seen).toMatchObject({
      sessionId: session.id,
      turnId: handle.turnId,
    });
    expect(seen?.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it('accepts a sync execute return value', async () => {
    const model = scriptedModel(
      {
        toolCalls: [
          { toolCallId: 'c1', toolName: 'double', input: { n: 4 } },
        ],
      },
      { text: ['8'] },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: {
        double: defineTool({
          description: 'Double a number',
          input: jsonSchema<{ n: number }>({
            type: 'object',
            properties: { n: { type: 'number' } },
            required: ['n'],
            additionalProperties: false,
          }),
          effect: 'read',
          execute: ({ n }) => ({ n: n * 2 }),
        }),
      },
    });
    const session = await agent.createSession();
    const events = await collect((await session.run('double 4')).events);
    const toolResult = events.find((event) => event.type === 'tool-result');
    expect(toolResult).toMatchObject({
      toolName: 'double',
      output: { n: 8 },
      isError: false,
    });
  });
});
