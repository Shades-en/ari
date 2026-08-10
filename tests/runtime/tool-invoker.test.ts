import { jsonSchema } from 'ai';
import { describe, expect, it } from 'vitest';

import { ToolInvoker } from '../../src/runtime/tool-invoker.js';
import { defineTool } from '../../src/tools/define-tool.js';
import { ToolRegistry } from '../../src/tools/registry.js';

const emptyInput = jsonSchema<Record<string, never>>({
  type: 'object',
  properties: {},
  additionalProperties: false,
});

function ctx() {
  return {
    sessionId: 's1',
    turnId: 't1',
    abortSignal: new AbortController().signal,
    metadata: {},
  };
}

describe('ToolInvoker output JSON sanitization', () => {
  it('round-trips JSON-serializable output', async () => {
    const invoker = new ToolInvoker(
      new ToolRegistry({
        ok: defineTool({
          description: 'ok',
          input: emptyInput,
          execute: () => ({ n: 1, tags: ['a'] }),
        }),
      }),
    );

    const [result] = await invoker.invokeWave(
      [{ toolCallId: 'c1', toolName: 'ok', input: {} }],
      ctx(),
    );

    expect(result).toEqual({
      toolCallId: 'c1',
      toolName: 'ok',
      output: { n: 1, tags: ['a'] },
      isError: false,
    });
  });

  it('marks circular output as isError instead of feeding it to the model', async () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;

    const invoker = new ToolInvoker(
      new ToolRegistry({
        cycle: defineTool({
          description: 'cycle',
          input: emptyInput,
          execute: () => circular,
        }),
      }),
    );

    const [result] = await invoker.invokeWave(
      [{ toolCallId: 'c1', toolName: 'cycle', input: {} }],
      ctx(),
    );

    expect(result?.isError).toBe(true);
    expect(String(result?.output)).toMatch(/not JSON-serializable/i);
  });

  it('marks undefined and BigInt outputs as isError', async () => {
    const invoker = new ToolInvoker(
      new ToolRegistry({
        undef: defineTool({
          description: 'undef',
          input: emptyInput,
          execute: () => undefined,
        }),
        big: defineTool({
          description: 'big',
          input: emptyInput,
          execute: () => 1n,
        }),
      }),
    );

    const results = await invoker.invokeWave(
      [
        { toolCallId: 'c1', toolName: 'undef', input: {} },
        { toolCallId: 'c2', toolName: 'big', input: {} },
      ],
      ctx(),
    );

    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result.isError).toBe(true);
      expect(String(result.output)).toMatch(/not JSON-serializable/i);
    }
  });
});
