import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineTool } from '../../src/index.js';

import type { ToolContext } from '../../src/index.js';

const ctx: ToolContext = {
  sessionId: 's',
  turnId: 't',
  abortSignal: new AbortController().signal,
  metadata: {},
};

describe('defineTool (D29)', () => {
  it('defaults effect to write', () => {
    const tool = defineTool({
      description: 'noop',
      input: z.object({}),
      execute: () => ({ ok: true }),
    });
    expect(tool.effect).toBe('write');
    expect(tool.description).toBe('noop');
  });

  it('normalizes a sync execute return to a Promise', async () => {
    const tool = defineTool({
      description: 'inc',
      input: z.object({ x: z.number() }),
      effect: 'read',
      execute: ({ x }) => ({ x: x + 1 }),
    });

    expect(tool.effect).toBe('read');
    await expect(tool.execute({ x: 1 }, ctx)).resolves.toEqual({ x: 2 });
  });
});
