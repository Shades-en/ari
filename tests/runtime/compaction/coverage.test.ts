import { describe, expect, it } from 'vitest';

import { coverageCutIndex } from '../../../src/runtime/compaction/coverage.js';

import type { TranscriptMessage } from '../../../src/index.js';

function msg(
  id: string,
  role: TranscriptMessage['role'] = 'user',
): TranscriptMessage {
  if (role === 'tool') {
    return {
      kind: 'message',
      id,
      turnId: 't',
      at: '2026-01-01T00:00:00.000Z',
      role: 'tool',
      parts: [
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'lookup',
          output: {},
          isError: false,
        },
      ],
    };
  }
  if (role === 'assistant') {
    return {
      kind: 'message',
      id,
      turnId: 't',
      at: '2026-01-01T00:00:00.000Z',
      role: 'assistant',
      parts: [{ type: 'text', text: id }],
    };
  }
  return {
    kind: 'message',
    id,
    turnId: 't',
    at: '2026-01-01T00:00:00.000Z',
    role: 'user',
    parts: [{ type: 'text', text: id }],
  };
}

describe('coverageCutIndex', () => {
  it('indexes the message list, so a marker in the transcript cannot shift the cut', () => {
    const messages = [msg('u1'), msg('a1', 'assistant'), msg('u2'), msg('a2', 'assistant')];
    // verbatimTail 2 → cover u1, a1 (indexes 0, 1). Same if a marker sat between a1 and u2.
    expect(coverageCutIndex(messages, 2)).toBe(1);
    expect(messages[1]?.id).toBe('a1');
  });

  it('walks the cut back so a tool result is never first in the tail', () => {
    const messages = [
      msg('u1'),
      msg('call', 'assistant'),
      msg('result', 'tool'),
    ];
    // Naive tail of 1 would start at result; pair alignment covers only u1.
    expect(coverageCutIndex(messages, 1)).toBe(0);
  });
});
