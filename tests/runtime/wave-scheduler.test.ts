import { describe, expect, it } from 'vitest';

import {
  WaveScheduler,
  WaveValidator,
} from '../../src/runtime/wave-scheduler.js';

import type { ToolEffect } from '../../src/index.js';
import type { ToolCallRequest } from '../../src/runtime/tool-invoker.js';

function call(id: string, name: string): ToolCallRequest {
  return { toolCallId: id, toolName: name, input: {} };
}

describe('WaveScheduler (D9)', () => {
  const scheduler = new WaveScheduler();
  const validator = new WaveValidator();

  function schedule(
    calls: ToolCallRequest[],
    effects: Record<string, ToolEffect>,
  ) {
    return scheduler.schedule(calls, (name) => effects[name] ?? 'write');
  }

  it('batches consecutive reads into one parallel wave', () => {
    const waves = schedule(
      [call('a', 'read_a'), call('b', 'read_b')],
      { read_a: 'read', read_b: 'read' },
    );

    expect(waves).toEqual([
      {
        calls: [
          { toolCallId: 'a', toolName: 'read_a', effect: 'read', input: {} },
          { toolCallId: 'b', toolName: 'read_b', effect: 'read', input: {} },
        ],
      },
    ]);
    expect(() => {
      validator.assertValid(
        [call('a', 'read_a'), call('b', 'read_b')],
        waves,
      );
    }).not.toThrow();
  });

  it('treats write and destructive as single-call barriers', () => {
    const waves = schedule(
      [
        call('a', 'read_a'),
        call('b', 'read_b'),
        call('c', 'write_c'),
        call('d', 'read_d'),
        call('e', 'destroy_e'),
        call('f', 'read_f'),
      ],
      {
        read_a: 'read',
        read_b: 'read',
        write_c: 'write',
        read_d: 'read',
        destroy_e: 'destructive',
        read_f: 'read',
      },
    );

    expect(waves.map((wave) => wave.calls.map((c) => c.toolCallId))).toEqual([
      ['a', 'b'],
      ['c'],
      ['d'],
      ['e'],
      ['f'],
    ]);
    expect(waves[1]?.calls[0]?.effect).toBe('write');
    expect(waves[3]?.calls[0]?.effect).toBe('destructive');
  });

  it('defaults unknown / undeclared effects to write', () => {
    const waves = schedule(
      [call('a', 'mystery'), call('b', 'also')],
      {},
    );

    expect(waves).toHaveLength(2);
    expect(waves.every((wave) => wave.calls.length === 1)).toBe(true);
    expect(waves.map((wave) => wave.calls[0]?.effect)).toEqual([
      'write',
      'write',
    ]);
  });

  it('validator rejects plans that drop, duplicate, or parallelize writes', () => {
    const calls = [
      call('a', 'read_a'),
      call('b', 'write_b'),
      call('c', 'read_c'),
    ];
    const effects = (name: string): ToolEffect =>
      name.startsWith('read') ? 'read' : 'write';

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

    const good = schedule(calls, {
      read_a: effects('read_a'),
      write_b: effects('write_b'),
      read_c: effects('read_c'),
    });
    expect(() => {
      validator.assertValid(calls, good);
    }).not.toThrow();
  });
});
