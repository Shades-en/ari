import { describe, expect, it } from 'vitest';

import {
  WaveScheduler,
  WaveValidator,
} from '../../src/runtime/wave-scheduler.js';

import type { ToolCallRequest } from '../../src/runtime/tool-invoker.js';

function call(id: string, name: string): ToolCallRequest {
  return { toolCallId: id, toolName: name, input: {} };
}

/**
 * Internal seam: invalid plans never come from WaveScheduler, so rejection
 * cases can't be reached through session.run. Happy-path scheduling lives in
 * tests/turn/waves.test.ts.
 */
describe('WaveValidator (D9)', () => {
  const scheduler = new WaveScheduler();
  const validator = new WaveValidator();

  it('rejects plans that drop calls or parallelize writes', () => {
    const calls = [
      call('a', 'read_a'),
      call('b', 'write_b'),
      call('c', 'read_c'),
    ];

    expect(() => {
      validator.assertValid(calls, [
        {
          calls: [
            {
              toolCallId: 'a',
              toolName: 'read_a',
              effect: 'read',
              input: {},
            },
            {
              toolCallId: 'c',
              toolName: 'read_c',
              effect: 'read',
              input: {},
            },
          ],
        },
      ]);
    }).toThrow(/exactly once/i);

    expect(() => {
      validator.assertValid(calls, [
        {
          calls: [
            {
              toolCallId: 'a',
              toolName: 'read_a',
              effect: 'read',
              input: {},
            },
            {
              toolCallId: 'b',
              toolName: 'write_b',
              effect: 'write',
              input: {},
            },
          ],
        },
        {
          calls: [
            {
              toolCallId: 'c',
              toolName: 'read_c',
              effect: 'read',
              input: {},
            },
          ],
        },
      ]);
    }).toThrow(/only-reads/i);

    const good = scheduler.schedule(calls, (name) =>
      name.startsWith('read') ? 'read' : 'write',
    );
    expect(() => {
      validator.assertValid(calls, good);
    }).not.toThrow();
  });
});
